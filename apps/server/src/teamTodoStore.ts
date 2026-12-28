import fs from 'node:fs';
import os from 'node:os';
import { assertSafeLocalSqliteRoot, canonicalPathForGuard, isIgnoredSyncNoiseFile, isNutstoreConflictFileName, localPath } from './nutstoreGuard.js';
import { getDb } from './db.js';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  TeamPerson,
  TeamTodoConfig,
  TeamTodoEvent,
  TeamTodoEventType,
  TeamTodoItem,
  TeamTodoIssue
} from '@litigation/shared';

export const TEAM_TODO_MAX_FILE_BYTES = 1024 * 1024;
const CONFIG_FILE_NAME = 'team-todos.json';
const TODO_ID_PATTERN = /^todo_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVENT_ID_PATTERN = /^event_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TODO_FILE_PATTERN = /^(todo_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i;
const EVENT_FILE_PATTERN = /^(event_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i;
const EVENT_TYPES = new Set<TeamTodoEventType>(['accepted', 'completed', 'reopened', 'comment', 'cancelled', 'reassigned']);

export interface TeamTodoRawRecord {
  item: TeamTodoItem;
  events: TeamTodoEvent[];
}

export interface TeamTodoStoreSnapshot {
  records: TeamTodoRawRecord[];
  issues: TeamTodoIssue[];
}

export function teamTodoError(message: string, statusCode = 400): Error {
  const error = new Error(message) as Error & { statusCode?: number };
  error.statusCode = statusCode;
  return error;
}

export function defaultTeamTodoConfig(): TeamTodoConfig {
  return {
    todoRoot: '',
    workLogRoot: '',
    excludedMemberFolders: [],
    currentOperatorPersonKey: null,
    wechatBindings: {},
    members: []
  };
}

const MAX_EXCLUDED_MEMBER_FOLDERS = 200;
const MAX_MEMBER_FOLDER_NAME_LENGTH = 200;

/** 排除列表只接受直接子文件夹 basename（不含任何路径分隔符或路径穿越），NFC 归一化并去重。 */
export function normalizeExcludedMemberFolderNames(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw teamTodoError('排除的成员文件夹必须是数组', 400);
  if (value.length > MAX_EXCLUDED_MEMBER_FOLDERS) {
    throw teamTodoError(`排除的成员文件夹最多 ${MAX_EXCLUDED_MEMBER_FOLDERS} 项`, 400);
  }
  const names: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== 'string') throw teamTodoError('排除的成员文件夹名称必须是字符串', 400);
    const name = raw.trim().normalize('NFC');
    if (!name) throw teamTodoError('排除的成员文件夹名称不能为空', 400);
    if (Array.from(name).length > MAX_MEMBER_FOLDER_NAME_LENGTH) {
      throw teamTodoError(`排除的成员文件夹名称不能超过 ${MAX_MEMBER_FOLDER_NAME_LENGTH} 字`, 400);
    }
    if (
      name === '.' || name === '..'
      || name.includes('/') || name.includes('\\') || name.includes('\0')
    ) {
      throw teamTodoError(`排除的成员文件夹名称非法（只填写文件夹名，不含路径）：${raw}`, 400);
    }
    if (seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

export function teamTodoPrivateRoot(): string {
  const isolated = process.env.TEAM_TODO_DATA_ROOT?.trim();
  return path.resolve(isolated || path.join(os.homedir(), '.litigation-harness'));
}

export function teamTodoConfigPath(): string {
  return path.join(teamTodoPrivateRoot(), CONFIG_FILE_NAME);
}

function isNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
}

function lstatIfExists(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

function assertDirectory(target: string, label: string, allowMissing = false): boolean {
  let stat: fs.Stats | null;
  try {
    stat = lstatIfExists(target);
  } catch (error) {
    throw teamTodoError(`${label}不可访问：${target}；${error instanceof Error ? error.message : String(error)}`, 503);
  }
  if (!stat) {
    if (allowMissing) return false;
    throw teamTodoError(`${label}不存在或目录未挂载：${target}`, 503);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw teamTodoError(`${label}必须是普通目录且不能是符号链接：${target}`, 400);
  }
  return true;
}

function ensurePrivateDirectory(target: string): void {
  const stat = lstatIfExists(target);
  if (stat) {
    assertDirectory(target, '团队待办私有配置目录');
    return;
  }
  try {
    fs.mkdirSync(target, { recursive: true, mode: 0o700 });
    assertDirectory(target, '团队待办私有配置目录');
  } catch (error) {
    if (error && typeof error === 'object' && 'statusCode' in error) throw error;
    throw teamTodoError(`无法创建团队待办私有配置目录：${target}`, 503);
  }
}

function assertSafeExistingFile(target: string, label: string): fs.Stats {
  const stat = lstatIfExists(target);
  if (!stat) throw teamTodoError(`${label}不存在：${target}`, 404);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw teamTodoError(`${label}必须是普通文件且不能是符号链接：${target}`, 400);
  }
  if (stat.size > TEAM_TODO_MAX_FILE_BYTES) {
    throw teamTodoError(`${label}超过 1 MiB，拒绝读取：${target}`, 400);
  }
  return stat;
}

function readJsonFile(target: string, label: string): unknown {
  const expected = assertSafeExistingFile(target, label);
  let fd: number | undefined;
  try {
    fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const actual = fs.fstatSync(fd);
    if (!actual.isFile() || actual.dev !== expected.dev || actual.ino !== expected.ino) {
      throw teamTodoError(`${label}在读取时发生变化，已拒绝：${target}`, 400);
    }
    if (actual.size > TEAM_TODO_MAX_FILE_BYTES) {
      throw teamTodoError(`${label}超过 1 MiB，拒绝读取：${target}`, 400);
    }
    const buffer = Buffer.alloc(TEAM_TODO_MAX_FILE_BYTES + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = fs.readSync(fd, buffer, offset, buffer.length - offset, offset);
      if (count === 0) break;
      offset += count;
    }
    if (offset > TEAM_TODO_MAX_FILE_BYTES) {
      throw teamTodoError(`${label}超过 1 MiB，拒绝读取：${target}`, 400);
    }
    return JSON.parse(buffer.subarray(0, offset).toString('utf8')) as unknown;
  } catch (error) {
    if (error && typeof error === 'object' && 'statusCode' in error) throw error;
    if (error instanceof SyntaxError) throw teamTodoError(`${label}不是有效 JSON：${target}`, 400);
    throw teamTodoError(`${label}读取失败：${target}；${error instanceof Error ? error.message : String(error)}`, 400);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function encodedRecord(value: unknown): Buffer {
  const buffer = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
  if (buffer.byteLength > TEAM_TODO_MAX_FILE_BYTES) {
    throw teamTodoError('团队待办记录超过 1 MiB，拒绝写入', 400);
  }
  return buffer;
}

function writeTemporaryFile(target: string, data: Buffer): string {
  const parent = path.dirname(target);
  assertDirectory(parent, '团队待办写入目录');
  const temporary = path.join(parent, `.${path.basename(target)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd: number | undefined;
  try {
    fd = fs.openSync(
      temporary,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
      0o600
    );
    let offset = 0;
    while (offset < data.length) offset += fs.writeSync(fd, data, offset, data.length - offset);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    return temporary;
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* preserve original failure */ }
    }
    try { fs.unlinkSync(temporary); } catch { /* temporary may not have been created */ }
    throw error;
  }
}

function fsyncDirectory(target: string): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(target, fs.constants.O_RDONLY);
    fs.fsyncSync(fd);
  } catch (error) {
    // Windows 没有目录 fsync 语义（对目录句柄 fsync 会 EPERM）；文件内容在 rename/link 前
    // 已经 fsync，目录项已由同一个原子 replace/link 落盘。仅对该平台限制降级，POSIX 仍严格抛错。
    if (process.platform === 'win32' && isUnsupportedDirectoryFsync(error)) return;
    throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function isUnsupportedDirectoryFsync(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error
    ? String((error as { code: unknown }).code)
    : '';
  return code === 'EPERM' || code === 'EISDIR' || code === 'EINVAL' || code === 'EBADF' || code === 'ENOTSUP';
}

function atomicReplace(target: string, data: Buffer): void {
  const existing = lstatIfExists(target);
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
    throw teamTodoError(`配置文件必须是普通文件且不能是符号链接：${target}`, 400);
  }
  const temporary = writeTemporaryFile(target, data);
  try {
    fs.renameSync(temporary, target);
    fsyncDirectory(path.dirname(target));
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch { /* already renamed */ }
    throw error;
  }
}

/** 原子发布且绝不覆盖：rename 没有 NOREPLACE 语义，因此不可变记录使用排他硬链接发布。 */
function atomicPublishNew(target: string, data: Buffer): void {
  if (lstatIfExists(target)) throw teamTodoError(`团队待办记录已存在，拒绝覆盖：${target}`, 409);
  const temporary = writeTemporaryFile(target, data);
  try {
    fs.linkSync(temporary, target);
    fs.unlinkSync(temporary);
    fsyncDirectory(path.dirname(target));
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch { /* already published or cleaned */ }
    if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') {
      throw teamTodoError(`团队待办记录已存在，拒绝覆盖：${target}`, 409);
    }
    throw error;
  }
}

function requiredString(value: unknown, label: string, maxLength = 4000): string {
  if (typeof value !== 'string' || !value.trim()) throw teamTodoError(`${label}不能为空`, 400);
  const text = value.trim();
  if (Array.from(text).length > maxLength) throw teamTodoError(`${label}超过 ${maxLength} 字`, 400);
  return text;
}

function optionalString(value: unknown, label: string, maxLength: number): string | undefined {
  if (value === undefined) return undefined;
  return requiredString(value, label, maxLength);
}

function validCreatedAt(value: unknown): string {
  const text = requiredString(value, 'createdAt', 64);
  if (!Number.isFinite(Date.parse(text))) throw teamTodoError('createdAt 不是有效时间', 400);
  return text;
}

function isRealCalendarDate(year: number, month: number, day: number): boolean {
  const probe = new Date(0);
  probe.setUTCHours(0, 0, 0, 0);
  probe.setUTCFullYear(year, month - 1, day);
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

/** 日期与日期时间都必须对应真实日历；Date.parse 单独使用会把 2 月 30 日静默归一化。 */
export function validateTeamTodoDueAt(value: unknown): string | undefined {
  const dueAt = optionalString(value, 'dueAt', 64);
  if (!dueAt) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(dueAt)) {
    const [year, month, day] = dueAt.split('-').map(Number);
    if (!isRealCalendarDate(year, month, day)) throw teamTodoError('dueAt 不是真实存在的日历日期', 400);
    return dueAt;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/.exec(dueAt);
  if (!match) throw teamTodoError('dueAt 必须是明确的 YYYY-MM-DD 或 ISO 8601 日期时间，不按正文猜测日期', 400);
  const [, y, m, d, hour, minute, second = '0', , offset] = match;
  const validTime = Number(hour) <= 23 && Number(minute) <= 59 && Number(second) <= 59;
  const validOffset = offset === 'Z' || (Number(offset.slice(1, 3)) <= 23 && Number(offset.slice(4, 6)) <= 59);
  if (!isRealCalendarDate(Number(y), Number(m), Number(d)) || !validTime || !validOffset || !Number.isFinite(Date.parse(dueAt))) {
    throw teamTodoError('dueAt 不是真实存在的日历日期时间', 400);
  }
  return dueAt;
}

function parsePerson(value: unknown): TeamPerson {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw teamTodoError('成员快照格式无效', 400);
  const raw = value as Record<string, unknown>;
  if (typeof raw.available !== 'boolean') throw teamTodoError('成员 available 必须为布尔值', 400);
  const lawyerId = optionalString(raw.lawyerId, 'lawyerId', 200);
  return {
    personKey: requiredString(raw.personKey, 'personKey', 200),
    name: requiredString(raw.name, '成员姓名', 200),
    workLogFolder: requiredString(raw.workLogFolder, '工作日志目录', 4000),
    ...(lawyerId ? { lawyerId } : {}),
    ...(typeof raw.memberUuid === 'string' ? {
      memberUuid: raw.memberUuid, identityConfirmed: raw.identityConfirmed === true,
      aliases: Array.isArray(raw.aliases) ? raw.aliases.filter(k => typeof k === 'string') : []
    } : {}),
    available: raw.available,
    ...(raw.excluded === true ? { excluded: true } : {})
  };
}

function normalizeBindings(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw teamTodoError('wechatBindings 格式无效', 400);
  const entries = Object.entries(value as Record<string, unknown>).map(([fromUserId, personKey]) => [
    requiredString(fromUserId, '微信 fromUserId', 256),
    requiredString(personKey, '微信绑定 personKey', 200)
  ] as const);
  return Object.fromEntries(entries);
}

function foldPathForMixCheck(value: string): string {
  const folded = canonicalPathForGuard(value);
  return process.platform === 'darwin' || process.platform === 'win32' ? folded.toLowerCase() : folded;
}

/**
 * 旧全局目录（todoRoot/workLogRoot/memberFolders）不得指向任何已登记案件的文件夹协作协议目录。
 * 双向隔离：旧接口保存和读取配置时拒绝，避免旧待办/成员发现写入或读取 B/tasks、B/authors。
 */
export function assertNoFolderCollabProtocolMix(
  config: Pick<TeamTodoConfig, 'todoRoot' | 'workLogRoot' | 'memberFolders'>
): void {
  const candidates: string[] = [];
  if (config.todoRoot) candidates.push(config.todoRoot);
  if (config.workLogRoot) candidates.push(config.workLogRoot);
  for (const folder of config.memberFolders || []) {
    if (folder) candidates.push(folder);
  }
  if (candidates.length === 0) return;
  let protocolBases: string[] = [];
  try {
    const rows = getDb().prepare('SELECT root_path FROM cases').all() as Array<{ root_path?: unknown }>;
    protocolBases = rows
      .map((row) => String(row.root_path || '').trim())
      .filter(Boolean)
      .map((rootPath) => foldPathForMixCheck(path.join(rootPath, '协作记录', '工作台', 'v1', 'data')));
  } catch {
    // 台账尚未初始化或 cases 表不可用时保持旧行为，不阻断旧流程。
    return;
  }
  if (protocolBases.length === 0) return;
  for (const candidate of candidates) {
    const foldedCandidate = foldPathForMixCheck(candidate);
    for (const base of protocolBases) {
      if (foldedCandidate === base || foldedCandidate.startsWith(`${base}${path.sep}`)) {
        throw teamTodoError('旧团队目录不能指向案件文件夹协作协议目录，请选择独立的共享目录', 400);
      }
    }
  }
}

export function readTeamTodoConfig(options: { allowProtocolConflict?: boolean } = {}): TeamTodoConfig {
  const target = teamTodoConfigPath();
  if (!lstatIfExists(target)) return defaultTeamTodoConfig();
  const raw = readJsonFile(target, '团队待办私有配置');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw teamTodoError('团队待办私有配置格式无效', 400);
  const record = raw as Record<string, unknown>;
  if (record.schemaVersion !== 1) throw teamTodoError('团队待办私有配置版本不受支持', 400);
  const members = record.members === undefined
    ? []
    : Array.isArray(record.members)
      ? record.members.map(parsePerson)
      : (() => { throw teamTodoError('成员快照必须是数组', 400); })();
  const currentOperatorPersonKey = record.currentOperatorPersonKey === null || record.currentOperatorPersonKey === undefined
    ? null
    : requiredString(record.currentOperatorPersonKey, 'currentOperatorPersonKey', 200);
  const config: TeamTodoConfig = {
    todoRoot: record.todoRoot ? requiredString(record.todoRoot, 'todoRoot', 4000) : '',
    workLogRoot: record.workLogRoot ? requiredString(record.workLogRoot, 'workLogRoot', 4000) : '',
    ...(Array.isArray(record.memberFolders) ? { memberFolders: record.memberFolders.map(p => requiredString(p, '成员目录', 4000)) } : {}),
    excludedMemberFolders: normalizeExcludedMemberFolderNames(record.excludedMemberFolders),
    currentOperatorPersonKey,
    wechatBindings: normalizeBindings(record.wechatBindings),
    members
  };
  if (!options.allowProtocolConflict) assertNoFolderCollabProtocolMix(config);
  return config;
}

export function writeTeamTodoConfig(config: TeamTodoConfig): void {
  assertSafeLocalSqliteRoot(teamTodoPrivateRoot());
  ensurePrivateDirectory(teamTodoPrivateRoot());
  const target = teamTodoConfigPath();
  // 显式列出持久化字段，运行时的 discoveryWarning / memberFolderCandidates 绝不落盘。
  const payload = encodedRecord({
    schemaVersion: 1,
    todoRoot: config.todoRoot,
    workLogRoot: config.workLogRoot,
    ...(config.memberFolders !== undefined ? { memberFolders: config.memberFolders } : {}),
    excludedMemberFolders: normalizeExcludedMemberFolderNames(config.excludedMemberFolders),
    currentOperatorPersonKey: config.currentOperatorPersonKey,
    wechatBindings: config.wechatBindings,
    members: config.members
  });
  atomicReplace(target, payload);
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw teamTodoError('团队待办私有配置必须是普通文件且不能是符号链接', 500);
  }
  // Windows 没有 POSIX 0600 权限位语义；仅 POSIX 强制校验权限，Windows 由私有目录隔离 + 非链接校验兜底。
  if (process.platform !== 'win32') {
    const mode = stat.mode & 0o777;
    if (mode !== 0o600) throw teamTodoError('团队待办私有配置权限必须为 0600', 500);
  }
}

function issue(code: string, message: string, target?: string, todoId?: string, eventId?: string): TeamTodoIssue {
  return { code, message, ...(target ? { path: target } : {}), ...(todoId ? { todoId } : {}), ...(eventId ? { eventId } : {}) };
}

function parseItem(raw: unknown, expectedTodoId: string): TeamTodoItem {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw teamTodoError('待办记录必须是对象', 400);
  const value = raw as Record<string, unknown>;
  if (value.schemaVersion !== 1) throw teamTodoError('待办记录版本不受支持', 400);
  if (value.todoId !== expectedTodoId) throw teamTodoError('待办 ID 与文件名不一致', 400);
  if (value.status !== 'pending' || value.active !== true) throw teamTodoError('待办创建记录必须保持初始 pending/active 状态', 400);
  if (!Array.isArray(value.events) || value.events.length !== 0) throw teamTodoError('待办创建记录不能内嵌事件', 400);
  if (value.source !== 'workbench' && value.source !== 'wechat') throw teamTodoError('待办来源无效', 400);
  const caseId = optionalString(value.caseId, 'caseId', 256);
  const caseNameSnapshot = optionalString(value.caseNameSnapshot, 'caseNameSnapshot', 512);
  const dueAt = validateTeamTodoDueAt(value.dueAt);
  if (Object.values(value).some(field => typeof field === 'string' && localPath.test(field))) {
    throw teamTodoError('共享待办包含本机路径，请改用相对路径');
  }
  return {
    todoId: expectedTodoId,
    content: requiredString(value.content, '待办正文', 4000),
    recordedBy: requiredString(value.recordedBy, 'recordedBy', 200),
    assignee: requiredString(value.assignee, 'assignee', 200),
    status: 'pending',
    active: true,
    createdAt: validCreatedAt(value.createdAt),
    events: [],
    ...(value.portableCaseId ? { portableCaseId: requiredString(value.portableCaseId, 'portableCaseId', 256) } : caseId ? { caseId } : {}),
    ...(caseNameSnapshot ? { caseNameSnapshot } : {}),
    ...(dueAt ? { dueAt } : {}),
    source: value.source,
    operationId: requiredString(value.operationId, 'operationId', 200)
  };
}

function parseEvent(raw: unknown, expectedEventId: string): TeamTodoEvent {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw teamTodoError('事件记录必须是对象', 400);
  const value = raw as Record<string, unknown>;
  if (value.schemaVersion !== 1) throw teamTodoError('事件记录版本不受支持', 400);
  if (value.eventId !== expectedEventId) throw teamTodoError('事件 ID 与文件名不一致', 400);
  if (typeof value.type !== 'string' || !EVENT_TYPES.has(value.type as TeamTodoEventType)) throw teamTodoError('事件类型无效', 400);
  const type = value.type as TeamTodoEventType;
  const content = optionalString(value.content, '事件内容', 4000);
  const baseStatusEventId = optionalString(value.baseStatusEventId, 'baseStatusEventId', 200);
  const assigneePersonKey = optionalString(value.assigneePersonKey, 'assigneePersonKey', 200);
  if (type === 'reassigned' && !assigneePersonKey) throw teamTodoError('改派事件缺少新负责人', 400);
  if (type === 'comment' && !content) throw teamTodoError('评论不能为空', 400);
  if (type === 'comment' && (baseStatusEventId || assigneePersonKey)) throw teamTodoError('评论不能携带状态或负责人变更', 400);
  if (Object.values(value).some(field => typeof field === 'string' && localPath.test(field))) {
    throw teamTodoError('共享待办事件包含本机路径，请改用相对路径');
  }
  return {
    eventId: expectedEventId,
    type,
    operator: requiredString(value.operator, 'operator', 200),
    ...(content ? { content } : {}),
    createdAt: validCreatedAt(value.createdAt),
    operationId: requiredString(value.operationId, 'operationId', 200),
    ...(baseStatusEventId ? { baseStatusEventId } : {}),
    ...(assigneePersonKey ? { assigneePersonKey } : {})
  };
}

function temporaryName(name: string, issues: TeamTodoIssue[]): boolean {
  if (isNutstoreConflictFileName(name)) issues.push(issue('sync_copy', '保留冲突副本，请核对原件：' + name));
  return isIgnoredSyncNoiseFile(name);
}

function safeChild(parent: string, name: string): string {
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('\0')) {
    throw teamTodoError(`非法团队待办路径分量：${name}`, 400);
  }
  const resolvedParent = path.resolve(parent);
  const target = path.resolve(resolvedParent, name);
  if (path.dirname(target) !== resolvedParent) throw teamTodoError('团队待办路径越界，已拒绝', 400);
  return target;
}

function readItemFiles(itemsDir: string, issues: TeamTodoIssue[]): Map<string, TeamTodoRawRecord> {
  const records = new Map<string, TeamTodoRawRecord>();
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(itemsDir, { withFileTypes: true });
  } catch (error) {
    issues.push(issue('items_unavailable', `待办 items 目录不可访问：${error instanceof Error ? error.message : String(error)}`, itemsDir));
    return records;
  }
  for (const entry of entries) {
    if (temporaryName(entry.name, issues)) continue;
    const match = TODO_FILE_PATTERN.exec(entry.name);
    const target = safeChild(itemsDir, entry.name);
    if (!match) {
      if (entry.name.toLowerCase().endsWith('.json')) issues.push(issue('invalid_item_filename', '忽略文件名非法的待办记录', target));
      continue;
    }
    const todoId = match[1];
    try {
      const item = parseItem(readJsonFile(target, '待办记录'), todoId);
      records.set(todoId, { item, events: [] });
    } catch (error) {
      issues.push(issue('invalid_item', error instanceof Error ? error.message : String(error), target, todoId));
    }
  }
  return records;
}

function readEventFiles(eventsRoot: string, records: Map<string, TeamTodoRawRecord>, issues: TeamTodoIssue[]): void {
  if (!lstatIfExists(eventsRoot)) return;
  try {
    assertDirectory(eventsRoot, '团队待办 events 目录');
  } catch (error) {
    issues.push(issue('events_unavailable', error instanceof Error ? error.message : String(error), eventsRoot));
    return;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(eventsRoot, { withFileTypes: true });
  } catch (error) {
    issues.push(issue('events_unavailable', `待办 events 目录不可访问：${error instanceof Error ? error.message : String(error)}`, eventsRoot));
    return;
  }
  for (const entry of entries) {
    if (temporaryName(entry.name, issues)) continue;
    if (entry.name === 'workbench-events.json') continue;
    const todoId = entry.name;
    const eventDir = safeChild(eventsRoot, todoId);
    if (!TODO_ID_PATTERN.test(todoId)) {
      issues.push(issue('invalid_event_directory', '忽略非法的待办事件目录', eventDir));
      continue;
    }
    const record = records.get(todoId);
    if (!record) {
      issues.push(issue('orphan_events', '事件目录没有对应的有效待办创建记录', eventDir, todoId));
      continue;
    }
    try {
      assertDirectory(eventDir, '待办事件目录');
    } catch (error) {
      issues.push(issue('invalid_event_directory', error instanceof Error ? error.message : String(error), eventDir, todoId));
      continue;
    }
    let eventEntries: fs.Dirent[];
    try {
      eventEntries = fs.readdirSync(eventDir, { withFileTypes: true });
    } catch (error) {
      issues.push(issue('events_unavailable', `待办事件目录不可访问：${error instanceof Error ? error.message : String(error)}`, eventDir, todoId));
      continue;
    }
    for (const eventEntry of eventEntries) {
      if (temporaryName(eventEntry.name, issues)) continue;
      const target = safeChild(eventDir, eventEntry.name);
      const match = EVENT_FILE_PATTERN.exec(eventEntry.name);
      if (!match) {
        if (eventEntry.name.toLowerCase().endsWith('.json')) issues.push(issue('invalid_event_filename', '忽略文件名非法的事件记录', target, todoId));
        continue;
      }
      const eventId = match[1];
      try {
        record.events.push(parseEvent(readJsonFile(target, '待办事件'), eventId));
      } catch (error) {
        issues.push(issue('invalid_event', error instanceof Error ? error.message : String(error), target, todoId, eventId));
      }
    }
  }
}

export function readDiskSnapshot(todoRoot: string): TeamTodoStoreSnapshot {
  const issues: TeamTodoIssue[] = [];
  const records = new Map<string, TeamTodoRawRecord>();
  if (!todoRoot) return { records: [], issues };
  const root = path.resolve(todoRoot);
  try {
    assertDirectory(root, '团队待办共享目录');
  } catch (error) {
    issues.push(issue('todo_root_unavailable', error instanceof Error ? error.message : String(error), root));
    return { records: [], issues };
  }
  const itemsDir = path.join(root, 'items');
  const eventsRoot = path.join(root, 'events');
  if (lstatIfExists(itemsDir)) {
    try {
      assertDirectory(itemsDir, '团队待办 items 目录');
      const loaded = readItemFiles(itemsDir, issues);
      for (const [todoId, record] of loaded) records.set(todoId, record);
    } catch (error) {
      issues.push(issue('items_unavailable', error instanceof Error ? error.message : String(error), itemsDir));
    }
  }
  readEventFiles(eventsRoot, records, issues);
  return {
    records: [...records.values()].sort((a, b) => a.item.createdAt.localeCompare(b.item.createdAt) || a.item.todoId.localeCompare(b.item.todoId)),
    issues
  };
}

function validateTeamTodoEventsMarker(marker: string): void {
  const stat = lstatIfExists(marker);
  if (!stat) throw teamTodoError('团队待办事件目录标记不存在，拒绝写入', 400);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw teamTodoError('团队待办事件目录标记必须是普通文件且不能是符号链接', 400);
  }
  if (stat.size <= 0 || stat.size > TEAM_TODO_MAX_FILE_BYTES) {
    throw teamTodoError('团队待办事件目录标记大小异常', 400);
  }
  const parsed = readJsonFile(marker, '团队待办事件目录标记');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    || (parsed as { schemaVersion?: unknown }).schemaVersion !== 1) {
    throw teamTodoError('团队待办事件目录标记版本不受支持或已损坏', 400);
  }
}

export function ensureTeamTodoStoreWritable(todoRoot: string): { itemsDir: string; eventsRoot: string } {
  if (!todoRoot) throw teamTodoError('尚未配置团队待办共享目录', 400);
  const root = path.resolve(todoRoot);
  assertDirectory(root, '团队待办共享目录');
  const itemsDir = path.join(root, 'items');
  const eventsRoot = path.join(root, 'events');
  for (const target of [itemsDir, eventsRoot]) {
    if (!lstatIfExists(target)) {
      try { fs.mkdirSync(target, { mode: 0o700 }); } catch (error) {
        if (!isNotFound(error) && !(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error;
      }
    }
    assertDirectory(target, '团队待办存储目录');
  }
  // 使尚无办结记录的 events 目录也能随首条待办到达另一端。
  const marker = path.join(eventsRoot, 'workbench-events.json');
  if (!lstatIfExists(marker)) {
    try { atomicPublishNew(marker, encodedRecord({ schemaVersion: 1 })); }
    catch (error) { if ((error as { statusCode?: number }).statusCode !== 409) throw error; }
  }
  // 首次写入前（含并发创建后）核验事件目录标记；损坏文件或符号链接一律拒绝。
  validateTeamTodoEventsMarker(marker);
  return { itemsDir, eventsRoot };
}

export function createTeamTodoItemRecord(todoRoot: string, item: TeamTodoItem): void {
  if (Object.values(item).some(s => typeof s === 'string' && localPath.test(s))) throw teamTodoError('待办包含本机路径，请改用相对路径');
  const { itemsDir } = ensureTeamTodoStoreWritable(todoRoot);
  if (!TODO_ID_PATTERN.test(item.todoId)) throw teamTodoError('todoId 非法', 400);
  const target = safeChild(itemsDir, `${item.todoId}.json`);
  atomicPublishNew(target, encodedRecord({ schemaVersion: 1, ...item, events: [] }));
}

export function appendTeamTodoEventRecord(todoRoot: string, todoId: string, event: TeamTodoEvent): void {
  if (Object.values(event).some(s => typeof s === 'string' && localPath.test(s))) throw teamTodoError('待办事件包含本机路径，请改用相对路径');
  const { eventsRoot } = ensureTeamTodoStoreWritable(todoRoot);
  if (!TODO_ID_PATTERN.test(todoId) || !EVENT_ID_PATTERN.test(event.eventId)) throw teamTodoError('待办或事件 ID 非法', 400);
  const eventDir = safeChild(eventsRoot, todoId);
  if (!lstatIfExists(eventDir)) {
    try { fs.mkdirSync(eventDir, { mode: 0o700 }); } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error;
    }
  }
  assertDirectory(eventDir, '待办事件目录');
  const target = safeChild(eventDir, `${event.eventId}.json`);
  atomicPublishNew(target, encodedRecord({ schemaVersion: 1, ...event }));
}

// 只追加目录中，已经读过的事件不应消失。保留最近完整快照，避免重新显示已办结事项。
export function readTeamTodoStore(todoRoot: string): TeamTodoStoreSnapshot {
  if (!todoRoot) return { records: [], issues: [] };
  const key = crypto.createHash('sha256').update(path.resolve(todoRoot).normalize('NFC')).digest('hex');
  const file = path.join(teamTodoPrivateRoot(), 'todo-cache-' + key + '.json');
  const disk = readDiskSnapshot(todoRoot);
  const hasPrevious = lstatIfExists(file)?.isFile() === true;
  const previous: TeamTodoRawRecord[] = hasPrevious
    ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  const byId = new Map(disk.records.map(r => [r.item.todoId, r]));
  let changed = false;
  const lost = previous.some(old => {
    const now = byId.get(old.item.todoId);
    if (!now) return true;
    if (JSON.stringify(now.item) !== JSON.stringify(old.item)) changed = true;
    const events = new Map(now.events.map(e => [e.eventId, JSON.stringify(e)]));
    return old.events.some(e => events.get(e.eventId) !== JSON.stringify(e));
  });
  const invalidEvent = disk.issues.some(item => item.code === 'invalid_event');
  if (invalidEvent) {
    disk.issues.push(issue('events_unavailable', '待办事件存在损坏记录，保留最近权威快照并暂停写入'));
    if (hasPrevious) disk.records = previous;
  } else if (lost || (disk.records.length && !lstatIfExists(path.join(todoRoot, 'events')))) {
    disk.issues.push(issue('events_unavailable', '待办或事件尚未同步完整，保留上次状态并暂停写入'));
    if (hasPrevious) disk.records = previous;
  } else if (changed) {
    disk.issues.push(issue('items_unavailable', '原始待办文件已被改写，请核对冲突后再操作'));
  } else if (disk.records.length && JSON.stringify(previous) !== JSON.stringify(disk.records)) {
    assertSafeLocalSqliteRoot(teamTodoPrivateRoot());
    ensurePrivateDirectory(teamTodoPrivateRoot());
    atomicReplace(file, Buffer.from(JSON.stringify(disk.records)));
  }
  return disk;
}
