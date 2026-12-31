/**
 * 日程统一投影：首页月历、首页摘要、团队排期的周/月/人员视图共用同一套映射，
 * 以「来源 + 稳定事项 ID」为唯一标识，不按标题去重，不按姓名包含关系匹配成员。
 */
import type { DeadlineRecord, StandaloneTodoRecord, TeamPerson, TeamTodoItem } from '@litigation/shared';
import {
  isConfirmedHearingScheduleItem,
  isHearingScheduleItem,
  isPreservationExpiryScheduleItem
} from './dashboardReview';
import { isTeamTodoCurrent } from './teamTodo';

/** 工作台业务时区：带时区的时刻按此归日（纯日期不受影响）。 */
export const WORKBENCH_BUSINESS_TIME_ZONE = 'Asia/Shanghai';

export type ScheduleSource = 'deadline' | 'team' | 'standalone';

export type ScheduleKind = 'hearing' | 'preservation' | 'deadline' | 'team_todo' | 'standalone_todo';

export type ScheduleOwnerState = 'matched' | 'unassigned' | 'ambiguous' | 'unmatched';

export interface ScheduleEntry {
  /** 来源 + 稳定事项 ID，跨视图唯一标识。 */
  id: string;
  source: ScheduleSource;
  rawId: string;
  kind: ScheduleKind;
  kindLabel: string;
  title: string;
  /** 业务日 YYYY-MM-DD；无日期为 null（日期待核实）。 */
  date: string | null;
  /** 业务时区 HH:mm；无时刻为 null（时间待定）。 */
  time: string | null;
  caseId?: string;
  caseName: string;
  owner: string;
  /** 稳定成员键：member:<稳定ID> / unassigned / needs_review。 */
  ownerKey: string;
  ownerState: ScheduleOwnerState;
  /** 日期或归属待核实标记。 */
  needsReview: boolean;
  overdue: boolean;
  /** 原始记录，仅用于打开原事项或执行操作。 */
  deadline?: DeadlineRecord;
  todo?: TeamTodoItem;
  standalone?: StandaloneTodoRecord;
}

export interface ScheduleSourceStatus {
  ok: boolean;
  error?: string;
  /** 最后成功读取时间（ISO）。 */
  updatedAt?: string;
}

export interface ScheduleProjection {
  entries: ScheduleEntry[];
  byDate: Map<string, ScheduleEntry[]>;
  /** 日期待核实：无日期的事项单独列出，不静默隐藏。 */
  undated: ScheduleEntry[];
  today: string;
  /** 来源缺口：某来源失败时说明缺哪一类与最后更新时间。 */
  sources: { deadlines: ScheduleSourceStatus; team: ScheduleSourceStatus; standalone: ScheduleSourceStatus };
  hasGap: boolean;
  gapNotices: string[];
}

export interface ScheduleProjectionInput {
  deadlines: DeadlineRecord[];
  teamTodos: TeamTodoItem[];
  standaloneTodos?: StandaloneTodoRecord[];
  members: TeamPerson[];
  caseMap: Map<string, string>;
  today: string;
  timeZone?: string;
  deadlineStatus?: ScheduleSourceStatus;
  teamStatus?: ScheduleSourceStatus;
  standaloneStatus?: ScheduleSourceStatus;
  /** 同一天同一时刻已有时刻的事项用于提示（不推断缺少结束时间的冲突）。 */
}

const KIND_LABEL: Record<ScheduleKind, string> = {
  hearing: '开庭',
  preservation: '保全到期',
  deadline: '待办',
  team_todo: '团队任务',
  standalone_todo: '未立项'
};

const KIND_RANK: Record<ScheduleKind, number> = {
  hearing: 0,
  preservation: 1,
  deadline: 2,
  team_todo: 3,
  standalone_todo: 4
};

function normalizeText(value: string): string {
  return value.normalize('NFC').trim();
}

/** 无时区 ISO 字符串按工作台业务时区（当前固定 Asia/Shanghai）解释，而非宿主本地时区。 */
function parseBusinessInstant(raw: string, timeZone: string): number {
  const naive = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(raw);
  if (naive) {
    if (timeZone === WORKBENCH_BUSINESS_TIME_ZONE) return Date.parse(`${raw.replace(' ', 'T')}+08:00`);
    return Date.parse(`${raw.replace(' ', 'T')}Z`);
  }
  return Date.parse(raw);
}

/** 纯日期按原业务日；带时区的时刻按工作台业务时区归日。 */
export function businessDateOf(value: string | undefined, timeZone = WORKBENCH_BUSINESS_TIME_ZONE): string | null {
  const raw = (value || '').trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const date = new Date(`${raw}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === raw ? raw : null;
  }
  const epoch = parseBusinessInstant(raw, timeZone);
  if (!Number.isFinite(epoch)) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date(epoch));
    const pick = (type: string) => parts.find((part) => part.type === type)?.value || '';
    const year = pick('year');
    const month = pick('month');
    const day = pick('day');
    return year && month && day ? `${year}-${month}-${day}` : null;
  } catch {
    return null;
  }
}

/** 业务时区下的 HH:mm；纯日期返回 null。 */
export function businessTimeOf(value: string | undefined, timeZone = WORKBENCH_BUSINESS_TIME_ZONE): string | null {
  const raw = (value || '').trim();
  if (!raw || /^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const epoch = parseBusinessInstant(raw, timeZone);
  if (!Number.isFinite(epoch)) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(new Date(epoch));
    const pick = (type: string) => parts.find((part) => part.type === type)?.value || '';
    const hour = pick('hour');
    const minute = pick('minute');
    return hour && minute ? `${hour === '24' ? '00' : hour}:${minute}` : null;
  } catch {
    return null;
  }
}

function validClock(value?: string | null): string | null {
  const raw = (value || '').trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(raw) ? raw : null;
}

/**
 * 解析成员的稳定身份与姓名索引。同一姓名/别名映射到多个成员时记为歧义，
 * 只有唯一精确命中才归到具体成员；不使用包含关系或模糊匹配。
 */
export function buildMemberIndex(members: TeamPerson[]): {
  byPersonKey: Map<string, { key: string; name: string }>;
  byId: Map<string, { keys: string[]; names: string[] }>;
  byName: Map<string, { keys: string[]; names: string[] }>;
} {
  const byPersonKey = new Map<string, { key: string; name: string }>();
  const byId = new Map<string, { keys: string[]; names: string[] }>();
  const byName = new Map<string, { keys: string[]; names: string[] }>();
  const addLookup = (map: Map<string, { keys: string[]; names: string[] }>, raw: string, key: string, name: string) => {
    const value = normalizeText(raw);
    if (!value) return;
    const entry = map.get(value) || { keys: [], names: [] };
    if (!entry.keys.includes(key)) {
      entry.keys.push(key);
      entry.names.push(name);
    }
    map.set(value, entry);
  };
  for (const member of members) {
    const key = member.memberUuid?.trim() || member.personKey;
    if (!key) continue;
    byPersonKey.set(member.personKey, { key, name: member.name });
    if (member.memberUuid) byPersonKey.set(member.memberUuid, { key, name: member.name });
    addLookup(byId, member.personKey, key, member.name);
    if (member.memberUuid) addLookup(byId, member.memberUuid, key, member.name);
    for (const alias of member.aliases || []) {
      addLookup(byName, alias, key, member.name);
    }
    addLookup(byName, member.name, key, member.name);
  }
  return { byPersonKey, byId, byName };
}

type MemberIndex = ReturnType<typeof buildMemberIndex>;

function resolveDeadlineOwner(
  owner: string | undefined,
  index: MemberIndex
): { key: string; name: string; state: ScheduleOwnerState } {
  const raw = normalizeText(owner || '');
  if (!raw) return { key: 'unassigned', name: '待分配', state: 'unassigned' };
  const hit = index.byName.get(raw);
  if (hit && hit.keys.length === 1) {
    return { key: `member:${hit.keys[0]}`, name: hit.names[0], state: 'matched' };
  }
  if (hit && hit.keys.length > 1) {
    return { key: 'needs_review', name: `${raw}（同名待核对）`, state: 'ambiguous' };
  }
  return { key: 'needs_review', name: `${raw}（待核对）`, state: 'unmatched' };
}

function resolveTodoAssignee(
  assignee: string | undefined,
  index: MemberIndex
): { key: string; name: string; state: ScheduleOwnerState } {
  const raw = normalizeText(assignee || '');
  if (!raw) return { key: 'unassigned', name: '待分配', state: 'unassigned' };
  // 稳定 ID（personKey/memberUuid）优先且必须唯一；旧别名/姓名共享时不得按首个成员归人。
  const idHit = index.byId.get(raw);
  if (idHit && idHit.keys.length === 1) return { key: `member:${idHit.keys[0]}`, name: idHit.names[0], state: 'matched' };
  if (idHit && idHit.keys.length > 1) return { key: 'needs_review', name: `${raw}（同名待核对）`, state: 'ambiguous' };
  const nameHit = index.byName.get(raw);
  if (nameHit && nameHit.keys.length === 1) return { key: `member:${nameHit.keys[0]}`, name: nameHit.names[0], state: 'matched' };
  if (nameHit && nameHit.keys.length > 1) return { key: 'needs_review', name: `${raw}（同名待核对）`, state: 'ambiguous' };
  return { key: 'needs_review', name: `${raw}（待核对）`, state: 'unmatched' };
}

function deadlineKind(item: DeadlineRecord): ScheduleKind {
  if (isConfirmedHearingScheduleItem(item)) return 'hearing';
  if (isPreservationExpiryScheduleItem(item)) return 'preservation';
  return 'deadline';
}

function compareEntries(a: ScheduleEntry, b: ScheduleEntry): number {
  const dateA = a.date || '9999-99-99';
  const dateB = b.date || '9999-99-99';
  if (dateA !== dateB) return dateA.localeCompare(dateB);
  // 无时刻排在同日有明确时刻之后（时间待定）。
  if (a.time !== b.time) {
    if (!a.time) return 1;
    if (!b.time) return -1;
    return a.time.localeCompare(b.time);
  }
  if (KIND_RANK[a.kind] !== KIND_RANK[b.kind]) return KIND_RANK[a.kind] - KIND_RANK[b.kind];
  return a.id.localeCompare(b.id);
}

/**
 * 构建统一筛选投影。deadlines 与 teamTodos 必须来自同一查询时点的快照；
 * 状态过滤统一为「待办/进行中」，排序为日期、时间、类型、稳定 ID。
 */
export function projectSchedule(input: ScheduleProjectionInput): ScheduleProjection {
  const timeZone = input.timeZone || WORKBENCH_BUSINESS_TIME_ZONE;
  const members = buildMemberIndex(input.members);
  const entries: ScheduleEntry[] = [];

  for (const item of input.deadlines) {
    if (item.status !== 'pending') continue;
    const date = businessDateOf(item.eventDate, timeZone);
    const time = validClock(item.eventTime) || businessTimeOf(item.eventDate, timeZone);
    const owner = resolveDeadlineOwner(item.owner, members);
    const kind = deadlineKind(item);
    entries.push({
      id: `deadline:${item.id}`,
      source: 'deadline',
      rawId: item.id,
      kind,
      kindLabel: KIND_LABEL[kind],
      title: item.title,
      date,
      time,
      caseId: item.caseId,
      caseName: input.caseMap.get(item.caseId) || item.caseId,
      owner: owner.name,
      ownerKey: owner.key,
      ownerState: owner.state,
      needsReview: owner.state === 'ambiguous' || owner.state === 'unmatched' || !date,
      overdue: Boolean(date && input.today && date < input.today),
      deadline: item
    });
  }

  for (const item of input.teamTodos) {
    if (!isTeamTodoCurrent(item)) continue;
    const date = businessDateOf(item.dueAt, timeZone);
    const time = businessTimeOf(item.dueAt, timeZone);
    const owner = resolveTodoAssignee(item.assignee, members);
    const caseName = (item.caseId && input.caseMap.get(item.caseId)) || item.caseNameSnapshot || '未关联案件';
    entries.push({
      id: `team:${item.todoId}`,
      source: 'team',
      rawId: item.todoId,
      kind: 'team_todo',
      kindLabel: KIND_LABEL.team_todo,
      title: item.content,
      date,
      time,
      caseId: item.caseId,
      caseName,
      owner: owner.name,
      ownerKey: owner.key,
      ownerState: owner.state,
      needsReview: owner.state === 'ambiguous' || owner.state === 'unmatched' || !date,
      overdue: Boolean(date && input.today && date < input.today),
      todo: item
    });
  }

  for (const item of input.standaloneTodos || []) {
    if (item.status !== 'pending') continue;
    const date = businessDateOf(item.eventDate, timeZone);
    entries.push({
      id: `standalone:${item.id}`,
      source: 'standalone', rawId: item.id, kind: 'standalone_todo', kindLabel: KIND_LABEL.standalone_todo,
      title: item.title, date, time: validClock(item.eventTime) || businessTimeOf(item.eventDate, timeZone),
      caseName: '未立项', owner: '待分配', ownerKey: 'unassigned', ownerState: 'unassigned',
      needsReview: !date, overdue: Boolean(date && input.today && date < input.today), standalone: item
    });
  }

  const uniqueEntries = Array.from(new Map(entries.map((entry) => [entry.id, entry])).values());
  uniqueEntries.sort(compareEntries);
  const byDate = new Map<string, ScheduleEntry[]>();
  const undated: ScheduleEntry[] = [];
  for (const entry of uniqueEntries) {
    if (!entry.date) {
      undated.push(entry);
      continue;
    }
    const list = byDate.get(entry.date) || [];
    list.push(entry);
    byDate.set(entry.date, list);
  }

  const deadlinesStatus = input.deadlineStatus || { ok: true };
  const teamStatus = input.teamStatus || { ok: true };
  const standaloneStatus = input.standaloneStatus || { ok: true };
  const gapNotices: string[] = [];
  if (!deadlinesStatus.ok) {
    gapNotices.push(
      `缺少「开庭、待办」来源${deadlinesStatus.error ? `（${deadlinesStatus.error}）` : ''}${deadlinesStatus.updatedAt ? `，最后更新 ${deadlinesStatus.updatedAt}` : '，暂无可用缓存'}`
    );
  }
  if (!teamStatus.ok) {
    gapNotices.push(
      `缺少「团队任务」来源${teamStatus.error ? `（${teamStatus.error}）` : ''}${teamStatus.updatedAt ? `，最后更新 ${teamStatus.updatedAt}` : '，暂无可用缓存'}`
    );
  }
  if (!standaloneStatus.ok) gapNotices.push(`缺少「未立项」来源${standaloneStatus.error ? `（${standaloneStatus.error}）` : ''}`);

  return {
    entries: uniqueEntries,
    byDate,
    undated,
    today: input.today,
    sources: { deadlines: deadlinesStatus, team: teamStatus, standalone: standaloneStatus },
    hasGap: gapNotices.length > 0,
    gapNotices
  };
}

/** 同日多场：同一天有多项开庭/保全到期，或同日事项总数超过 1。 */
export function getSameDayGroups(projection: ScheduleProjection): Array<{ date: string; entries: ScheduleEntry[] }> {
  return Array.from(projection.byDate.entries())
    .filter(([, entries]) => entries.length > 1)
    .map(([date, entries]) => ({ date, entries }));
}

/** 已知时间重叠：同一天有明确 HH:mm 且时刻相同的两项及以上；无结束时间不推断实际冲突。 */
export function getTimeOverlapGroups(projection: ScheduleProjection): Array<{ date: string; time: string; entries: ScheduleEntry[] }> {
  const result: Array<{ date: string; time: string; entries: ScheduleEntry[] }> = [];
  for (const [date, entries] of projection.byDate.entries()) {
    const byTime = new Map<string, ScheduleEntry[]>();
    for (const entry of entries) {
      if (!entry.time) continue;
      const list = byTime.get(entry.time) || [];
      list.push(entry);
      byTime.set(entry.time, list);
    }
    for (const [time, list] of byTime.entries()) {
      if (list.length > 1) result.push({ date, time, entries: list });
    }
  }
  return result.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
}

/** 月历格子只展示前两条，其余用「另有 N 项」明确提示。 */
export function splitCellEntries(entries: ScheduleEntry[], visible = 2): { visible: ScheduleEntry[]; remaining: number } {
  return { visible: entries.slice(0, visible), remaining: Math.max(0, entries.length - visible) };
}

export function scheduleKindOfDeadline(item: DeadlineRecord): ScheduleKind {
  return deadlineKind(item);
}

export function isHearingEntry(entry: ScheduleEntry): boolean {
  return entry.kind === 'hearing' || (entry.deadline ? isHearingScheduleItem(entry.deadline) : false);
}


/** 日程摘要的来源标签：未立项条目仅显示一次来源，避免「未立项 未立项」。 */
export function scheduleEntrySourceText(entry: ScheduleEntry): string {
  return entry.kind === 'standalone_todo' ? entry.caseName : `${entry.caseName} ${entry.kindLabel}`;
}
