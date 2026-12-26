import crypto from 'node:crypto';
import { isIgnoredSyncNoiseFile, isNutstoreConflictFileName } from './nutstoreGuard.js';
import { memberIdentity, canonicalKey, confirmMember, migrateMembers } from './modules/teamCollab/member.js';
import { localCase, portableCase } from './modules/teamCollab/cases.js';
import { collabMode } from './modules/teamCollab/remoteConfig.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WECHAT_UNBOUND_PERSON_KEY } from '@litigation/shared';
import type {
  AddTeamTodoEventInput,
  CreateTeamTodoInput,
  TeamPerson,
  TeamTodoConfig,
  TeamTodoConfigPatch,
  TeamTodoEvent,
  TeamTodoEventType,
  TeamTodoItem,
  TeamTodoIssue,
  TeamTodoOverview
} from '@litigation/shared';
import {
  appendTeamTodoEventRecord,
  createTeamTodoItemRecord,
  readTeamTodoConfig,
  readTeamTodoStore,
  teamTodoConfigPath,
  teamTodoError,
  validateTeamTodoDueAt,
  writeTeamTodoConfig,
  type TeamTodoRawRecord,
  type TeamTodoStoreSnapshot
} from './teamTodoStore.js';

const EVENT_TYPES = new Set<TeamTodoEventType>(['accepted', 'completed', 'reopened', 'comment', 'cancelled', 'reassigned']);
const ROOT_STATUS = '__team_todo_initial_status__';
const locks = new Map<string, Promise<void>>();

async function withLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) || Promise.resolve();
  const run = previous.catch(() => undefined).then(operation);
  const tail = run.then(() => undefined, () => undefined);
  locks.set(key, tail);
  try {
    return await run;
  } finally {
    if (locks.get(key) === tail) locks.delete(key);
  }
}

function configLockKey(): string {
  return `config:${teamTodoConfigPath()}`;
}

function storeLockKey(todoRoot: string): string {
  return `store:${path.resolve(todoRoot || '__unconfigured__')}`;
}

function cloneConfig(config: TeamTodoConfig): TeamTodoConfig {
  return {
    ...config,
    wechatBindings: { ...config.wechatBindings },
    members: config.members.map((member) => ({ ...member }))
  };
}

function requiredText(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim()) throw teamTodoError(`${label}不能为空`, 400);
  const text = value.trim();
  if (Array.from(text).length > maxLength) throw teamTodoError(`${label}不能超过 ${maxLength} 字`, 400);
  return text;
}

function optionalText(value: unknown, label: string, maxLength: number): string | undefined {
  if (value === undefined) return undefined;
  return requiredText(value, label, maxLength);
}

function normalizeDirectory(value: unknown, label: string): string {
  if (value === '') return '';
  let text = requiredText(value, label, 4000);
  if (text.includes('\0')) throw teamTodoError(`${label}包含非法空字符`, 400);
  if (text === '~') text = os.homedir();
  else if (text.startsWith('~/')) text = path.join(os.homedir(), text.slice(2));
  return path.resolve(text);
}

function normalizedPersonName(name: string): string {
  return name.trim().normalize('NFC');
}

function normalizedPersonPath(folder: string): string {
  // 实际文件系统 I/O 保留真实路径；Linux 不会替我们把 NFC 路径映射到 NFD 目录。
  // 成员姓名与身份语义另在 normalizedPersonName/memberUuid 中统一。
  return path.resolve(path.normalize(folder));
}

function ignoredWorkLogDirectory(name: string): boolean {
  const lower = name.toLowerCase();
  if (!name || name.startsWith('.') || name.startsWith('~') || name.startsWith('~$')) return true;
  if (/(?:^|[_\-\s])(?:tmp|temp)(?:$|[_\-\s])/.test(lower)) return true;
  if (/临时|暂存|缓存|成果/.test(name)) return true;
  return new Set([
    '$recycle.bin', 'system volume information', '__macosx', '@eadir', 'node_modules',
    'output', 'outputs', 'deliverables', 'deliverable', 'temp', 'tmp', 'items', 'events'
  ]).has(lower);
}

interface DiscoveryResult {
  members: TeamPerson[];
  issue?: TeamTodoIssue;
}

async function rosterNameMatches(): Promise<Map<string, string | undefined> | null> {
  const result = new Map<string, string | undefined>();
  try {
    const { listLawyers } = await import('./lawyerService.js');
    for (const lawyer of listLawyers()) {
      const name = normalizedPersonName(lawyer.name);
      if (result.has(name)) result.set(name, undefined);
      else result.set(name, lawyer.id);
    }
    return result;
  } catch {
    // 名册不是团队待办的必需依赖；不可用时仅保留既有 lawyerId，不新增关联。
    return null;
  }
}

function sameMembers(left: TeamPerson[], right: TeamPerson[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

async function discoverMembersForConfig(config: TeamTodoConfig): Promise<DiscoveryResult> {
  if (!config.workLogRoot) return { members: config.members.map((member) => ({ ...member, available: false })) };
  const root = path.resolve(config.workLogRoot);
  let entries: fs.Dirent[];
  try {
    const stat = fs.lstatSync(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('工作日志根目录必须是普通目录且不能是符号链接');
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (error) {
    return {
      members: config.members.map((member) => ({ ...member, available: false })),
      issue: {
        code: 'worklog_root_unavailable',
        path: root,
        message: `工作日志目录不可用，保留历史成员但不允许新操作：${error instanceof Error ? error.message : String(error)}`
      }
    };
  }

  const previous = new Map(config.members.map((member) => [member.personKey, member]));
  const roster = await rosterNameMatches();
  const discovered: TeamPerson[] = [];
  let issue: TeamTodoIssue | undefined;
  const folders = new Set<string>();
  for (const entry of entries) {
    if (isNutstoreConflictFileName(entry.name)) issue = { code: 'worklog_root_unavailable', message: '成员目录存在冲突副本，请先核对' };
    if (isIgnoredSyncNoiseFile(entry.name) || ignoredWorkLogDirectory(entry.name) || entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) folders.add(normalizedPersonPath(path.join(root, entry.name)));
  }
  for (const extra of config.memberFolders || []) folders.add(normalizedPersonPath(extra));
  for (const folder of folders) {
    const folderName = path.basename(folder);
    if (isIgnoredSyncNoiseFile(folderName) || ignoredWorkLogDirectory(folderName)) continue;
    try {
      const stat = fs.lstatSync(folder);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error();
    } catch {
      issue = { code: 'worklog_root_unavailable', message: '成员目录不可用：' + folderName };
      continue;
    }
    const workLogFolder = normalizedPersonPath(folder);
    const name = normalizedPersonName(folderName);
    let identity: ReturnType<typeof memberIdentity>;
    try {
      identity = memberIdentity(workLogFolder, name, config.members);
      const duplicate = discovered.find(m => m.personKey === identity.personKey || m.name === name);
      if (duplicate) {
        duplicate.available = false;
        throw new Error('有重复的身份或姓名');
      }
    } catch (error) {
      issue = { code: 'worklog_root_unavailable', message: name + '：' + (error as Error).message };
      continue;
    }
    const { personKey } = identity;
    const lawyerId = roster ? roster.get(name) : previous.get(personKey)?.lawyerId;
    discovered.push({
      ...identity,
      name,
      workLogFolder,
      ...(lawyerId ? { lawyerId } : {}),
      available: true
    });
  }
  const currentKeys = new Set(discovered.map((member) => member.personKey));
  const members = [
    ...discovered,
    ...config.members.filter((member) => !currentKeys.has(member.personKey) && !discovered.some(m => m.aliases?.includes(member.personKey))).map((member) => ({ ...member, available: false }))
  ].sort((a, b) => Number(b.available) - Number(a.available) || a.name.localeCompare(b.name, 'zh-Hans-CN') || a.workLogFolder.localeCompare(b.workLogFolder));
  return { members, issue };
}

async function discoverMembersInternal(): Promise<DiscoveryResult> {
  return withLock(configLockKey(), async () => {
    const config = readTeamTodoConfig();
    const discovery = await discoverMembersForConfig(config);
    if (!sameMembers(discovery.members, config.members)) {
      migrateMembers(config, discovery.members);
      writeTeamTodoConfig(config);
    }
    return discovery;
  });
}

export async function discoverTeamMembers(): Promise<TeamPerson[]> {
  return (await discoverMembersInternal()).members;
}

export async function getTeamTodoConfig(): Promise<TeamTodoConfig> {
  // 读取配置即完成一次成员发现：设置页「刷新」只调本接口，若不重新发现，
  // 工作日志目录里新建的成员文件夹要等下次保存或打开待办面板才可见。
  const discovery = await discoverMembersInternal();
  const config = cloneConfig(readTeamTodoConfig());
  if (discovery.issue) config.discoveryWarning = discovery.issue.message;
  return config;
}

function normalizeBindingRecord(value: unknown, members: TeamPerson[]): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw teamTodoError('wechatBindings 必须是对象', 400);
  const available = new Map(members.filter((member) => member.available).map((member) => [member.personKey, member]));
  const entries = Object.entries(value as Record<string, unknown>).map(([rawFromUserId, rawPersonKey]) => {
    const fromUserId = requiredText(rawFromUserId, '微信 fromUserId', 256);
    const personKey = requiredText(rawPersonKey, '绑定 personKey', 200);
    if (!available.has(personKey)) throw teamTodoError(`微信绑定目标不是当前已发现成员：${personKey}`, 400);
    return [fromUserId, personKey] as const;
  });
  return Object.fromEntries(entries);
}

export async function updateTeamTodoConfig(patch: TeamTodoConfigPatch): Promise<TeamTodoConfig> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw teamTodoError('配置补丁必须是对象', 400);
  return withLock(configLockKey(), async () => {
    const current = readTeamTodoConfig();
    const next: TeamTodoConfig = {
      ...current,
      todoRoot: patch.todoRoot === undefined ? current.todoRoot : normalizeDirectory(patch.todoRoot, 'todoRoot'),
      workLogRoot: patch.workLogRoot === undefined ? current.workLogRoot : normalizeDirectory(patch.workLogRoot, 'workLogRoot')
    };
    if (patch.memberFolders !== undefined) {
      if (!Array.isArray(patch.memberFolders) || patch.memberFolders.length > 100) throw teamTodoError('请核对独立成员目录');
      next.memberFolders = [...new Set(patch.memberFolders.map(dir => {
        if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw teamTodoError('请选择完整的本机成员目录');
        return normalizedPersonPath(dir);
      }))];
    } else if (next.workLogRoot !== current.workLogRoot) next.memberFolders = [];
    const workLogRootChanged = next.workLogRoot !== current.workLogRoot;
    if (workLogRootChanged) next.currentOperatorPersonKey = null;

    // 保存目录的同一次调用就完成成员发现，调用方无需再点一次“同步”才能选择记录人。
    const discovery = await discoverMembersForConfig(next);
    migrateMembers(next, discovery.members);
    if (next.currentOperatorPersonKey && !next.members.some((member) => member.personKey === next.currentOperatorPersonKey && member.available)) {
      next.currentOperatorPersonKey = null;
    }
    if (patch.currentOperatorPersonKey !== undefined && !workLogRootChanged) {
      if (patch.currentOperatorPersonKey === null) next.currentOperatorPersonKey = null;
      else {
        const personKey = requiredText(patch.currentOperatorPersonKey, 'currentOperatorPersonKey', 200);
        if (!next.members.some((member) => member.personKey === personKey && member.available)) {
          throw teamTodoError('当前操作人必须来自已发现且可用的团队成员', 400);
        }
        if (discovery.issue) throw teamTodoError(discovery.issue.message, 503);
        next.currentOperatorPersonKey = personKey;
        confirmMember(next.members.find(m => m.personKey === personKey)!);
      }
    }
    if (patch.wechatBindings !== undefined) next.wechatBindings = normalizeBindingRecord(patch.wechatBindings, next.members);
    writeTeamTodoConfig(next);
    return cloneConfig(next);
  });
}

export async function bindWechatUser(fromUserId: string, personKey: string): Promise<TeamTodoConfig> {
  const normalizedFromUserId = requiredText(fromUserId, '微信 fromUserId', 256);
  const normalizedPersonKey = requiredText(personKey, 'personKey', 200);
  const discovery = await discoverMembersInternal();
  const person = discovery.members.find((member) => member.personKey === normalizedPersonKey && member.available);
  if (!person) throw teamTodoError('微信绑定目标不是当前已发现且可用的团队成员', 400);
  return withLock(configLockKey(), async () => {
    const config = readTeamTodoConfig();
    const entries = Object.entries(config.wechatBindings).filter(([key]) => key !== normalizedFromUserId);
    entries.push([normalizedFromUserId, normalizedPersonKey]);
    writeTeamTodoConfig({ ...config, wechatBindings: Object.fromEntries(entries) });
    return cloneConfig(readTeamTodoConfig());
  });
}

export async function resolveWechatUser(fromUserId: string): Promise<TeamPerson | null> {
  const normalizedFromUserId = requiredText(fromUserId, '微信 fromUserId', 256);
  const binding = readTeamTodoConfig().wechatBindings[normalizedFromUserId];
  if (!binding) return null;
  const discovery = await discoverMembersInternal();
  const person = discovery.members.find((member) => member.personKey === binding);
  return person ? { ...person } : null;
}

function validateDueAt(value: unknown): string | undefined {
  return validateTeamTodoDueAt(value);
}

interface NormalizedCreateInput {
  content: string;
  recordedByPersonKey: string;
  assigneePersonKey: string;
  operationId: string;
  source: 'workbench' | 'wechat';
  dueAt?: string;
  caseId?: string;
  caseNameSnapshot?: string;
}

function normalizeCreateInput(input: CreateTeamTodoInput | object): NormalizedCreateInput {
  if (!input || typeof input !== 'object') throw teamTodoError('创建参数不能为空', 400);
  const value = input as Partial<CreateTeamTodoInput>;
  const source = value.source;
  if (source !== 'workbench' && source !== 'wechat') throw teamTodoError('source 只能是 workbench 或 wechat', 400);
  const recordedByPersonKey = requiredText(value.recordedByPersonKey, 'recordedByPersonKey', 200);
  const caseId = optionalText(value.caseId, 'caseId', 256);
  const caseNameSnapshot = optionalText(value.caseNameSnapshot, 'caseNameSnapshot', 512);
  const dueAt = validateDueAt(value.dueAt);
  return {
    content: requiredText(value.content, '待办正文', 4000),
    recordedByPersonKey,
    assigneePersonKey: value.assigneePersonKey === undefined
      ? recordedByPersonKey
      : requiredText(value.assigneePersonKey, 'assigneePersonKey', 200),
    operationId: requiredText(value.operationId, 'operationId', 200),
    source,
    ...(dueAt ? { dueAt } : {}),
    ...(caseId ? { caseId } : {}),
    ...(caseNameSnapshot ? { caseNameSnapshot } : {})
  };
}

function createFingerprint(input: NormalizedCreateInput | TeamTodoItem): string {
  const recordedBy = 'recordedByPersonKey' in input ? input.recordedByPersonKey : input.recordedBy;
  const assignee = 'assigneePersonKey' in input ? input.assigneePersonKey : input.assignee;
  return JSON.stringify({
    content: input.content,
    recordedBy,
    assignee,
    source: input.source,
    dueAt: input.dueAt || null,
    caseId: ('portableCaseId' in input && input.portableCaseId) || (input.caseId && portableCase(input.caseId)) || null,
    caseNameSnapshot: input.caseNameSnapshot || null
  });
}

function eventFingerprint(event: TeamTodoEvent): string {
  return JSON.stringify({
    type: event.type,
    operator: event.operator,
    content: event.content || null,
    baseStatusEventId: event.baseStatusEventId || null,
    assigneePersonKey: event.assigneePersonKey || null
  });
}

interface MaterializedRecord {
  item: TeamTodoItem;
  statusEventId?: string;
  /** 同一创建 operationId 的重复 item 文件名均映射到 canonical 事项。 */
  aliases: string[];
}

interface MaterializedStore {
  items: TeamTodoItem[];
  records: Map<string, MaterializedRecord>;
  issues: TeamTodoIssue[];
}

interface DerivedState {
  status: TeamTodoItem['status'];
  active: boolean;
  assignee: string;
}

function applyStatusEvent(parent: DerivedState, event: TeamTodoEvent): DerivedState {
  if (event.type === 'reassigned') return { ...parent, assignee: event.assigneePersonKey! };
  if (event.type === 'completed') return { ...parent, status: 'completed', active: false };
  if (event.type === 'cancelled') return { ...parent, status: 'cancelled', active: false };
  if (event.type === 'reopened') return { ...parent, status: 'pending', active: true };
  return { ...parent };
}

function stateFingerprint(state: DerivedState): string {
  return `${state.status}|${state.active ? 1 : 0}|${state.assignee}`;
}

function compareInstants(left: string, right: string): number {
  const leftEpoch = Date.parse(left);
  const rightEpoch = Date.parse(right);
  if (Number.isFinite(leftEpoch) && Number.isFinite(rightEpoch) && leftEpoch !== rightEpoch) return leftEpoch - rightEpoch;
  return left.localeCompare(right);
}

function reduceRecord(record: TeamTodoRawRecord, events: TeamTodoEvent[], forcedConflict = false): { result: Omit<MaterializedRecord, 'aliases'>; issues: TeamTodoIssue[] } {
  const issues: TeamTodoIssue[] = [];
  const sortedEvents = [...events].sort((a, b) => compareInstants(a.createdAt, b.createdAt) || a.eventId.localeCompare(b.eventId));
  const statusEvents = sortedEvents.filter((event) => event.type !== 'comment');
  const byId = new Map<string, TeamTodoEvent>();
  let conflict = forcedConflict;
  for (const event of statusEvents) {
    if (byId.has(event.eventId)) {
      conflict = true;
      issues.push({ code: 'duplicate_event_id', todoId: record.item.todoId, eventId: event.eventId, message: '同一事件 ID 出现不同记录，状态待核对' });
    } else byId.set(event.eventId, event);
  }
  const initial: DerivedState = { status: 'pending', active: true, assignee: record.item.assignee };
  const states = new Map<string, DerivedState>();
  const depths = new Map<string, number>();
  const logicalClasses = new Map<string, string>();
  const logicalClassIds = new Map<string, string>();
  const visiting = new Set<string>();
  const invalid = new Set<string>();

  function compute(event: TeamTodoEvent): DerivedState {
    const cached = states.get(event.eventId);
    if (cached) return cached;
    if (visiting.has(event.eventId)) {
      conflict = true;
      invalid.add(event.eventId);
      issues.push({ code: 'invalid_event_base', todoId: record.item.todoId, eventId: event.eventId, message: '状态事件形成循环引用，状态待核对' });
      return initial;
    }
    visiting.add(event.eventId);
    let parent = initial;
    let depth = 0;
    let parentLogicalClass = ROOT_STATUS;
    if (event.baseStatusEventId) {
      const base = byId.get(event.baseStatusEventId);
      if (!base) {
        conflict = true;
        invalid.add(event.eventId);
        issues.push({ code: 'invalid_event_base', todoId: record.item.todoId, eventId: event.eventId, message: `找不到 baseStatusEventId=${event.baseStatusEventId}，状态待核对` });
      } else {
        parent = compute(base);
        parentLogicalClass = logicalClasses.get(base.eventId) || ROOT_STATUS;
        depth = (depths.get(base.eventId) || 0) + 1;
        if (invalid.has(base.eventId)) invalid.add(event.eventId);
      }
    }
    const state = applyStatusEvent(parent, event);
    states.set(event.eventId, state);
    depths.set(event.eventId, depth);
    const logicalFingerprint = `${parentLogicalClass}>${stateFingerprint(state)}`;
    let logicalClass = logicalClassIds.get(logicalFingerprint);
    if (!logicalClass) {
      logicalClass = `state_${logicalClassIds.size + 1}`;
      logicalClassIds.set(logicalFingerprint, logicalClass);
    }
    logicalClasses.set(event.eventId, logicalClass);
    visiting.delete(event.eventId);
    return state;
  }

  const groups = new Map<string, TeamTodoEvent[]>();
  for (const event of statusEvents) {
    compute(event);
    if (event.baseStatusEventId && !byId.has(event.baseStatusEventId)) continue;
    // 同 parent、同效果的重复事件属于同一逻辑分支；它们各自的后续事件仍需一起比较。
    const key = event.baseStatusEventId
      ? logicalClasses.get(event.baseStatusEventId) || ROOT_STATUS
      : ROOT_STATUS;
    const group = groups.get(key) || [];
    group.push(event);
    groups.set(key, group);
  }
  for (const [parent, group] of groups) {
    const effects = new Map<string, TeamTodoEvent[]>();
    for (const event of group) {
      const state = compute(event);
      const fingerprint = stateFingerprint(state);
      effects.set(fingerprint, [...(effects.get(fingerprint) || []), event]);
    }
    if (effects.size > 1) {
      conflict = true;
      issues.push({
        code: 'state_conflict',
        todoId: record.item.todoId,
        message: `同一 ${parent === ROOT_STATUS ? '初始状态' : '逻辑父状态（含同效果重复事件）'} 下出现不同状态或负责人，状态待核对`
      });
    }
  }

  let latest: TeamTodoEvent | undefined;
  for (const event of statusEvents) {
    if (invalid.has(event.eventId)) continue;
    compute(event);
    if (!latest) latest = event;
    else {
      const depth = depths.get(event.eventId) || 0;
      const latestDepth = depths.get(latest.eventId) || 0;
      if (depth > latestDepth || (depth === latestDepth && (compareInstants(event.createdAt, latest.createdAt) || event.eventId.localeCompare(latest.eventId)) > 0)) latest = event;
    }
  }
  const current = latest ? states.get(latest.eventId)! : initial;
  const publicEvents = latest
    ? [...sortedEvents.filter((event) => event.eventId !== latest!.eventId), latest]
    : sortedEvents;
  const item: TeamTodoItem = {
    ...record.item,
    assignee: current.assignee,
    status: conflict ? 'conflict' : current.status,
    active: conflict ? false : current.active,
    events: publicEvents
  };
  return { result: { item, ...(latest ? { statusEventId: latest.eventId } : {}) }, issues };
}

function materializeStore(snapshot: TeamTodoStoreSnapshot): MaterializedStore {
  const issues: TeamTodoIssue[] = [];
  const creationGroups = new Map<string, TeamTodoRawRecord[]>();
  for (const record of snapshot.records) {
    const group = creationGroups.get(record.item.operationId) || [];
    group.push(record);
    creationGroups.set(record.item.operationId, group);
  }
  const candidates: Array<{ record: TeamTodoRawRecord; events: TeamTodoEvent[]; forcedConflict: boolean; aliases: string[] }> = [];
  for (const group of creationGroups.values()) {
    const sorted = [...group].sort((a, b) => compareInstants(a.item.createdAt, b.item.createdAt) || a.item.todoId.localeCompare(b.item.todoId));
    const fingerprints = new Set(group.map((record) => createFingerprint(record.item)));
    if (fingerprints.size > 1) {
      for (const record of sorted) {
        candidates.push({ record, events: [...record.events], forcedConflict: true, aliases: [record.item.todoId] });
        issues.push({ code: 'operation_conflict', todoId: record.item.todoId, message: `创建 operationId=${record.item.operationId} 对应不同内容，状态待核对` });
      }
    } else {
      const canonical = sorted[0].item;
      candidates.push({
        record: { item: canonical, events: [] },
        events: sorted.flatMap((record) => record.events),
        forcedConflict: false,
        aliases: sorted.map((record) => record.item.todoId)
      });
    }
  }

  for (const candidate of candidates) {
    const byOperation = new Map<string, TeamTodoEvent[]>();
    for (const event of candidate.events) byOperation.set(event.operationId, [...(byOperation.get(event.operationId) || []), event]);
    const deduplicated: TeamTodoEvent[] = [];
    for (const group of byOperation.values()) {
      const sorted = [...group].sort((a, b) => compareInstants(a.createdAt, b.createdAt) || a.eventId.localeCompare(b.eventId));
      if (new Set(group.map(eventFingerprint)).size > 1) {
        candidate.forcedConflict = true;
        issues.push({ code: 'operation_conflict', todoId: candidate.record.item.todoId, message: `事件 operationId=${group[0].operationId} 对应不同内容，状态待核对` });
        deduplicated.push(...sorted);
      } else deduplicated.push(sorted[0]);
    }
    candidate.events = deduplicated;
  }

  const globalEventOperations = new Map<string, number[]>();
  candidates.forEach((candidate, index) => {
    for (const event of candidate.events) globalEventOperations.set(event.operationId, [...(globalEventOperations.get(event.operationId) || []), index]);
  });
  for (const [operationId, indexes] of globalEventOperations) {
    if (new Set(indexes).size > 1) {
      for (const index of new Set(indexes)) {
        candidates[index].forcedConflict = true;
        issues.push({ code: 'operation_conflict', todoId: candidates[index].record.item.todoId, message: `事件 operationId=${operationId} 被多个待办使用，状态待核对` });
      }
    }
  }

  const records = new Map<string, MaterializedRecord>();
  for (const candidate of candidates) {
    const reduced = reduceRecord(candidate.record, candidate.events, candidate.forcedConflict);
    issues.push(...reduced.issues);
    const materialized = { ...reduced.result, aliases: candidate.aliases };
    for (const alias of candidate.aliases) records.set(alias, materialized);
  }
  const canonicalRecords = new Map<string, MaterializedRecord>();
  for (const record of records.values()) canonicalRecords.set(record.item.todoId, record);
  return { items: [...canonicalRecords.values()].map((record) => record.item), records, issues };
}

function itemFromSnapshot(snapshot: TeamTodoStoreSnapshot, todoId: string): TeamTodoItem {
  const materialized = materializeStore(snapshot);
  const item = materialized.records.get(todoId)?.item || materialized.items.find((candidate) => candidate.todoId === todoId);
  if (!item) throw teamTodoError(`待办不存在或创建记录损坏：${todoId}`, 404);
  return localItem(item, readTeamTodoConfig().members);
}

function localItem(item: TeamTodoItem, members: TeamPerson[]): TeamTodoItem {
  const key = (id: string) => canonicalKey(members, id);
  return {
    ...item, recordedBy: key(item.recordedBy), assignee: key(item.assignee),
    ...(item.portableCaseId ? { caseId: localCase(item.portableCaseId) } : {}),
    events: item.events.map(event => ({
      ...event, operator: key(event.operator),
      ...(event.assigneePersonKey ? { assigneePersonKey: key(event.assigneePersonKey) } : {})
    }))
  };
}

function existingCreateOperation(snapshot: TeamTodoStoreSnapshot, input: NormalizedCreateInput): string | null {
  const matches = snapshot.records.filter((record) => record.item.operationId === input.operationId);
  if (!matches.length) return null;
  if (matches.some((record) => createFingerprint(record.item) !== createFingerprint(input))) {
    throw teamTodoError(`operationId=${input.operationId} 已用于不同待办内容，不能覆盖或复用`, 409);
  }
  return matches.map((record) => record.item).sort((a, b) => compareInstants(a.createdAt, b.createdAt) || a.todoId.localeCompare(b.todoId))[0].todoId;
}

function requireAvailablePerson(members: TeamPerson[], personKey: string, label: string): TeamPerson {
  const person = members.find((member) => member.personKey === personKey && member.available);
  if (!person) throw teamTodoError(`${label}必须来自已发现且可用的团队成员：${personKey}`, 400);
  return person;
}

function assertTeamTodoStoreWritable(todoRoot: string, snapshot: TeamTodoStoreSnapshot): void {
  if (!todoRoot) throw teamTodoError('尚未配置团队待办共享目录', 400);
  const unavailable = snapshot.issues.find((issue) => ['todo_root_unavailable', 'items_unavailable', 'events_unavailable'].includes(issue.code));
  if (unavailable) throw teamTodoError(`团队待办目录不可用，禁止写入：${unavailable.message}`, unavailable.message.includes('符号链接') ? 400 : 503);
}

export async function createTeamTodo(input: CreateTeamTodoInput | object): Promise<TeamTodoItem> {
  const normalized = normalizeCreateInput(input);
  if (collabMode() === 'remote') {
    const { createRemoteTeamTodo } = await import('./modules/teamCollab/remoteTodoService.js');
    return createRemoteTeamTodo(input as CreateTeamTodoInput);
  }
  const initialConfig = readTeamTodoConfig();
  return withLock(storeLockKey(initialConfig.todoRoot), async () => {
    const config = readTeamTodoConfig();
    const before = readTeamTodoStore(config.todoRoot);
    assertTeamTodoStoreWritable(config.todoRoot, before);
    const existing = existingCreateOperation(before, normalized);
    if (existing) return itemFromSnapshot(readTeamTodoStore(config.todoRoot), existing);
    const unboundRecorder = normalized.source === 'wechat' && normalized.recordedByPersonKey === WECHAT_UNBOUND_PERSON_KEY;
    const unboundAssignee = normalized.source === 'wechat' && normalized.assigneePersonKey === WECHAT_UNBOUND_PERSON_KEY;
    // 微信未绑定身份只作为独立的“微信发送人”记录，不伪造目录成员，也不影响工作台校验。
    if (!unboundRecorder || !unboundAssignee) {
      const discovery = await discoverMembersInternal();
      if (discovery.issue) throw teamTodoError(discovery.issue.message, 503);
      if (!unboundRecorder) requireAvailablePerson(discovery.members, normalized.recordedByPersonKey, '记录人');
      if (!unboundAssignee) requireAvailablePerson(discovery.members, normalized.assigneePersonKey, '负责人');
    }
    const now = new Date().toISOString();
    const item: TeamTodoItem = {
      todoId: `todo_${crypto.randomUUID()}`,
      content: normalized.content,
      recordedBy: normalized.recordedByPersonKey,
      assignee: normalized.assigneePersonKey,
      status: 'pending',
      active: true,
      createdAt: now,
      events: [],
      ...(normalized.caseId ? { portableCaseId: portableCase(normalized.caseId) } : {}),
      ...(normalized.caseNameSnapshot ? { caseNameSnapshot: normalized.caseNameSnapshot } : {}),
      ...(normalized.dueAt ? { dueAt: normalized.dueAt } : {}),
      source: normalized.source,
      operationId: normalized.operationId
    };
    createTeamTodoItemRecord(config.todoRoot, item);
    const created = itemFromSnapshot(readTeamTodoStore(config.todoRoot), item.todoId);
    return normalized.caseId ? { ...created, caseId: normalized.caseId } : created;
  });
}

interface NormalizedEventInput {
  type: TeamTodoEventType;
  operatorPersonKey: string;
  operationId: string;
  content?: string;
  assigneePersonKey?: string;
  baseStatusEventId?: string | null;
  baseProvided: boolean;
}

function normalizeEventInput(input: AddTeamTodoEventInput | object): NormalizedEventInput {
  if (!input || typeof input !== 'object') throw teamTodoError('事件参数不能为空', 400);
  const value = input as Partial<AddTeamTodoEventInput>;
  const type = value.type;
  if (!type || !EVENT_TYPES.has(type)) throw teamTodoError('事件类型无效', 400);
  const content = optionalText(value.content, '事件内容', 4000);
  if (type === 'comment' && !content) throw teamTodoError('评论内容不能为空', 400);
  if (type === 'reassigned' && value.assigneePersonKey === undefined) throw teamTodoError('改派必须明确 assigneePersonKey', 400);
  if (type !== 'reassigned' && value.assigneePersonKey !== undefined) throw teamTodoError('只有改派事件可以修改负责人', 400);
  if (type === 'comment' && value.baseStatusEventId !== undefined) throw teamTodoError('评论不能携带 baseStatusEventId', 400);
  if (type !== 'comment' && value.requireCurrentBase !== true) {
    throw teamTodoError('客户端版本过旧：状态操作必须要求当前 base，请刷新后重试', 426);
  }
  if (type !== 'comment' && value.baseStatusEventId === undefined) {
    throw teamTodoError('状态事件必须显式携带 baseStatusEventId（初始状态为 null）', 409);
  }
  const assigneePersonKey = value.assigneePersonKey === undefined ? undefined : requiredText(value.assigneePersonKey, 'assigneePersonKey', 200);
  const baseStatusEventId = value.baseStatusEventId === undefined || value.baseStatusEventId === null
    ? value.baseStatusEventId === null ? null : undefined
    : requiredText(value.baseStatusEventId, 'baseStatusEventId', 200);
  return {
    type,
    operatorPersonKey: requiredText(value.operatorPersonKey, 'operatorPersonKey', 200),
    operationId: requiredText(value.operationId, 'operationId', 200),
    ...(content ? { content } : {}),
    ...(assigneePersonKey ? { assigneePersonKey } : {}),
    ...(baseStatusEventId !== undefined ? { baseStatusEventId } : {}),
    baseProvided: value.baseStatusEventId !== undefined
  };
}

function eventMatchesInput(todoId: string, event: TeamTodoEvent, input: NormalizedEventInput): boolean {
  return event.type === input.type
    && event.operator === input.operatorPersonKey
    && (event.content || undefined) === input.content
    && (event.assigneePersonKey || undefined) === input.assigneePersonKey
    && (!input.baseProvided || (event.baseStatusEventId ?? null) === (input.baseStatusEventId ?? null))
    && Boolean(todoId);
}

function existingEventOperation(
  snapshot: TeamTodoStoreSnapshot,
  requestedTodoId: string,
  input: NormalizedEventInput,
  materialized: MaterializedStore
): string | null {
  const canonicalTodoId = materialized.records.get(requestedTodoId)?.item.todoId || requestedTodoId;
  const matches: Array<{ todoId: string; event: TeamTodoEvent }> = [];
  for (const record of snapshot.records) {
    for (const event of record.events) {
      if (event.operationId !== input.operationId) continue;
      const ownerCanonicalId = materialized.records.get(record.item.todoId)?.item.todoId || record.item.todoId;
      if (ownerCanonicalId !== canonicalTodoId || !eventMatchesInput(record.item.todoId, event, input)) {
        throw teamTodoError(`operationId=${input.operationId} 已用于不同事件内容，不能覆盖或复用`, 409);
      }
      matches.push({ todoId: canonicalTodoId, event });
    }
  }
  if (!matches.length) return null;
  matches.sort((a, b) => compareInstants(a.event.createdAt, b.event.createdAt) || a.event.eventId.localeCompare(b.event.eventId));
  return matches[0].todoId;
}

export async function addTeamTodoEvent(todoId: string, input: AddTeamTodoEventInput | object): Promise<TeamTodoItem> {
  const normalizedTodoId = requiredText(todoId, 'todoId', 200);
  const normalized = normalizeEventInput(input);
  if (collabMode() === 'remote') {
    const { addRemoteTeamTodoEvent } = await import('./modules/teamCollab/remoteTodoService.js');
    return addRemoteTeamTodoEvent(normalizedTodoId, input as AddTeamTodoEventInput);
  }
  const initialConfig = readTeamTodoConfig();
  return withLock(storeLockKey(initialConfig.todoRoot), async () => {
    const config = readTeamTodoConfig();
    const before = readTeamTodoStore(config.todoRoot);
    assertTeamTodoStoreWritable(config.todoRoot, before);
    const materialized = materializeStore(before);
    const currentMaterialized = materialized.records.get(normalizedTodoId);
    const existing = existingEventOperation(before, normalizedTodoId, normalized, materialized);
    if (existing) return itemFromSnapshot(readTeamTodoStore(config.todoRoot), existing);
    if (!currentMaterialized) throw teamTodoError(`待办不存在或无法归并：${normalizedTodoId}`, 404);
    const canonicalTodoId = currentMaterialized.item.todoId;
    if (normalized.type !== 'comment' && normalized.baseStatusEventId !== (currentMaterialized.statusEventId ?? null)) {
      throw teamTodoError('负责人或状态已变化，请刷新后再确认操作', 409);
    }
    if (normalized.type === 'accepted') {
      if (currentMaterialized.item.assignee !== normalized.operatorPersonKey) {
        throw teamTodoError('只有当前受派人可以确认接手', 403);
      }
      if (currentMaterialized.item.status !== 'pending') {
        throw teamTodoError('待办已办结或取消，不能再确认接手', 409);
      }
    }
    if (currentMaterialized.item.status === 'conflict' && normalized.type !== 'comment') {
      throw teamTodoError('该待办存在并发状态冲突，状态待核对；只允许追加评论说明', 409);
    }
    const discovery = await discoverMembersInternal();
    if (discovery.issue) throw teamTodoError(discovery.issue.message, 503);
    requireAvailablePerson(discovery.members, normalized.operatorPersonKey, '操作人');
    if (normalized.assigneePersonKey) requireAvailablePerson(discovery.members, normalized.assigneePersonKey, '新负责人');
    if (normalized.baseProvided && normalized.baseStatusEventId) {
      // canonical 归并后，base 可以来自任一重复 item 的事件目录，而不是只查本次请求别名目录。
      const base = currentMaterialized.item.events.find((event) => event.eventId === normalized.baseStatusEventId && event.type !== 'comment');
      if (!base) throw teamTodoError(`baseStatusEventId 不是该待办的已有状态事件：${normalized.baseStatusEventId}`, 400);
    }
    const event: TeamTodoEvent = {
      eventId: `event_${crypto.randomUUID()}`,
      type: normalized.type,
      operator: normalized.operatorPersonKey,
      ...(normalized.content ? { content: normalized.content } : {}),
      createdAt: new Date().toISOString(),
      operationId: normalized.operationId,
      ...(normalized.type !== 'comment' && normalized.baseStatusEventId
        ? { baseStatusEventId: normalized.baseStatusEventId }
        : {}),
      ...(normalized.assigneePersonKey ? { assigneePersonKey: normalized.assigneePersonKey } : {})
    };
    appendTeamTodoEventRecord(config.todoRoot, canonicalTodoId, event);
    return itemFromSnapshot(readTeamTodoStore(config.todoRoot), canonicalTodoId);
  });
}

function sortActiveItems(items: TeamTodoItem[]): TeamTodoItem[] {
  return [...items].sort((a, b) => {
    if (a.dueAt && b.dueAt && a.dueAt !== b.dueAt) {
      const dueOrder = compareInstants(a.dueAt, b.dueAt);
      if (dueOrder) return dueOrder;
    }
    if (a.dueAt && !b.dueAt) return -1;
    if (!a.dueAt && b.dueAt) return 1;
    return compareInstants(a.createdAt, b.createdAt) || a.todoId.localeCompare(b.todoId);
  });
}

export async function getTeamTodoOverview(): Promise<TeamTodoOverview> {
  if (collabMode() === 'remote') {
    const { getRemoteTeamTodoOverview } = await import('./modules/teamCollab/remoteTodoService.js');
    return getRemoteTeamTodoOverview();
  }
  const discovery = await discoverMembersInternal();
  const config = readTeamTodoConfig();
  const snapshot = config.todoRoot ? readTeamTodoStore(config.todoRoot) : { records: [], issues: [] };
  const materialized = materializeStore(snapshot);
  const issues = [...snapshot.issues, ...materialized.issues, ...(discovery.issue ? [discovery.issue] : [])];
  materialized.items = materialized.items.map(item => localItem(item, discovery.members));
  for (const item of materialized.items) {
    if (item.portableCaseId && !item.caseId) issues.push({ code: 'case_unbound', todoId: item.todoId, message: '待办关联案件尚未映射，请在对应案件的日志面板核对' });
    if (item.assignee !== WECHAT_UNBOUND_PERSON_KEY && !discovery.members.some(m => m.personKey === item.assignee && m.available))
      issues.push({ code: 'unknown_member', todoId: item.todoId, message: '旧待办负责人无法识别，请核对后改派' });
  }
  const currentOperator = config.currentOperatorPersonKey
    ? discovery.members.find((member) => member.personKey === config.currentOperatorPersonKey && member.available)
    : undefined;
  return {
    configured: Boolean(config.todoRoot && config.workLogRoot),
    members: discovery.members,
    activeItems: sortActiveItems(materialized.items.filter((item) => item.active && item.status === 'pending')),
    historyItems: [...materialized.items.filter((item) => !item.active)]
      .sort((a, b) => compareInstants(b.createdAt, a.createdAt) || a.todoId.localeCompare(b.todoId)),
    issues,
    todoRoot: config.todoRoot,
    workLogRoot: config.workLogRoot,
    ...(currentOperator ? { currentOperator: { ...currentOperator } } : {})
  };
}

export async function syncTeamTodos(): Promise<TeamTodoOverview> {
  if (collabMode() === 'remote') {
    const { syncRemoteTeamTodos } = await import('./modules/teamCollab/remoteTodoService.js');
    return syncRemoteTeamTodos();
  }
  return getTeamTodoOverview();
}
