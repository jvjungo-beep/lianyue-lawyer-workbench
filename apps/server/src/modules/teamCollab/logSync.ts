import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { CaseLogEntry, TeamLogStatus, TeamLogAction, TeamPerson, TeamTodoConfig } from '@litigation/shared';
import { getDb } from '../../db.js';
import { readTeamTodoConfig, teamTodoError, readTeamTodoStore } from '../../teamTodoStore.js';
import { getTeamTodoConfig } from '../../teamTodoService.js';
import { confirmMember } from './member.js';
import { localCase, portableCase, linkCase } from './cases.js';
import { checkChange, latestChanges, publishChange, scanMember, type LogChange } from './logFiles.js';
import { ensureTeamLogLifecycleSchema } from './teamLogLifecycle.js';
import { collabMode } from './remoteConfig.js';

function init(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS team_log_settings (
      scope TEXT, case_id TEXT, enabled INTEGER NOT NULL, PRIMARY KEY(scope,case_id)
    );
    CREATE TABLE IF NOT EXISTS team_log_outbox (
      op TEXT PRIMARY KEY, scope TEXT NOT NULL, case_id TEXT NOT NULL, log_id TEXT NOT NULL,
      payload TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_team_log_pending ON team_log_outbox(scope,case_id,log_id);
    CREATE TABLE IF NOT EXISTS team_log_cache (
      scope TEXT NOT NULL, op TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(scope,op)
    );
  `);
  ensureTeamLogLifecycleSchema(db);
}
const digest = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
function context(config: TeamTodoConfig) {
  const member = config.members.find(m => m.personKey === config.currentOperatorPersonKey);
  const memberFolders = [...new Set((config.memberFolders || [])
    .map(folder => path.resolve(folder).normalize('NFC')))].sort();
  const identity = [config.workLogRoot.normalize('NFC'), config.currentOperatorPersonKey, member?.workLogFolder];
  // 无独立目录时保留既有 scope，避免升级后丢掉原缓存和发送队列。
  const scope = digest(memberFolders.length ? [...identity, memberFolders] : identity);
  return { scope, member };
}

function enabled(db: DatabaseSync, scope: string, caseId: string) {
  return !!db.prepare('SELECT enabled FROM team_log_settings WHERE scope=? AND case_id=?').get(scope, caseId)?.enabled;
}
interface Row {
  id: string; case_id: string; case_name: string; case_number: string;
  log_date: string; content: string; author_name: string | null; author_id: string | null; created_at: string;
}
const selectRows = 'SELECT l.*, c.case_number FROM case_logs l JOIN cases c ON c.id=l.case_id ';
function own(row: Row, member: TeamPerson) {
  if (row.author_id) return Boolean(member.lawyerId) && row.author_id === member.lawyerId;
  return !!row.author_name && row.author_name.trim().normalize('NFC') === member.name;
}

// 与单案、每日归口、待办转换和批量编辑共用调用方事务。事务内绝不发布文件。
export function queueChange(db: DatabaseSync, id: string, kind: LogChange['kind'], migrate = false) {
  if (collabMode() === 'remote') throw teamTodoError('中央协作模式禁止写入坚果云日志队列', 409);
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='team_log_settings'").get()) return;
  const row = db.prepare(selectRows + 'WHERE l.id=?').get(id) as unknown as Row | undefined;
  if (!row) return;
  const { scope, member } = context(readTeamTodoConfig());
  const parent = db.prepare('SELECT op,scope FROM team_log_outbox WHERE log_id=? ORDER BY rowid DESC LIMIT 1').get(id);
  if (kind !== 'create' && !parent) return;
  if (parent && (parent.scope !== scope || !member || !enabled(db, scope, row.case_id)))
    throw teamTodoError('该日志已共享，请恢复原记录人和本案同步后再操作', 409);
  if (!member || !enabled(db, scope, row.case_id)) return;
  if (!parent && !own(row, member) && !migrate) return;
  if (kind === 'create' && parent) return;
  const change: LogChange = {
    version: 1, operationId: randomUUID(), logId: id, memberUuid: member.memberUuid!,
    portableCaseId: portableCase(row.case_id), caseName: row.case_name, caseNumber: row.case_number,
    author: row.author_name || member.name, date: row.log_date, createdAt: row.created_at,
    kind, parent: parent ? String(parent.op) : null, content: kind === 'withdraw' ? '' : row.content
  };
  checkChange(change, member);
  db.prepare('INSERT INTO team_log_outbox(op,scope,case_id,log_id,payload) VALUES(?,?,?,?,?)')
    .run(change.operationId, scope, row.case_id, id, JSON.stringify(change));
}

function preview(db: DatabaseSync, caseId: string, scope: string, member: TeamPerson) {
  const rows = db.prepare(selectRows + `WHERE l.case_id=? AND NOT EXISTS
    (SELECT 1 FROM team_log_outbox o WHERE o.log_id=l.id) ORDER BY l.log_date DESC`).all(caseId) as unknown as Row[];
  return rows.filter(r => own(r, member) || !r.author_id && !r.author_name).map(r => ({
    id: r.id, date: r.log_date, content: r.content, token: digest([scope, r])
  }));
}

function mergeFiles(db: DatabaseSync, config: TeamTodoConfig, scope: string, issues: string[]) {
  const rows = db.prepare('SELECT op,payload FROM team_log_cache WHERE scope=?').all(scope);
  const all = new Map(rows.map(r => [String(r.op), JSON.parse(String(r.payload)) as LogChange]));
  const unseen = new Set(all.keys());
  const save = db.prepare('INSERT INTO team_log_cache(scope,op,payload) VALUES(?,?,?)');
  const root = fs.lstatSync(config.workLogRoot, { throwIfNoEntry: false });
  if (!root?.isDirectory()) issues.push('工作日志目录离线，显示上次读取的记录');
  else for (const member of config.members) {
    try {
      scanMember(member, c => {
        const known = all.get(c.operationId);
        if (known && digest(known) !== digest(c)) throw new Error('同一操作存在不同内容，保留之前的版本');
        if (!known) {
          save.run(scope, c.operationId, JSON.stringify(c));
          all.set(c.operationId, c);
        }
        unseen.delete(c.operationId);
      }, issues);
    } catch (error) { issues.push(member.name + '：' + (error as Error).message); }
  }
  if (unseen.size) issues.push('有 ' + unseen.size + ' 个已读取文件暂时缺失，使用本机缓存');
  return latestChanges([...all.values()], issues);
}

interface ParentResolution {
  ancestor?: { op: string };
  skipped: Array<{ op: string; sent: number }>;
  unknown?: string;
}

function cachedPublication(db: DatabaseSync, scope: string, operationId: string, expected: LogChange): 'confirmed' | 'missing' | 'unknown' {
  const row = db.prepare('SELECT payload FROM team_log_cache WHERE scope=? AND op=?').get(scope, operationId);
  if (!row) return 'missing';
  try {
    const cached = JSON.parse(String(row.payload)) as LogChange;
    return digest(cached) === digest(expected) ? 'confirmed' : 'unknown';
  } catch {
    return 'unknown';
  }
}

function resolvePublishedParent(db: DatabaseSync, scope: string, logId: string, change: LogChange): ParentResolution {
  const skipped: ParentResolution['skipped'] = [];
  const visited = new Set<string>([change.operationId]);
  let parent = change.parent;
  while (parent) {
    if (visited.has(parent)) return { skipped, unknown: '父链形成循环' };
    visited.add(parent);
    const row = db.prepare('SELECT scope,log_id,payload,sent FROM team_log_outbox WHERE op=?').get(parent);
    if (!row || row.scope !== scope || row.log_id !== logId) return { skipped, unknown: '父链记录缺失或不属于同一日志' };
    const sent = Number(row.sent);
    if (sent === 1) return { ancestor: { op: parent }, skipped };
    if (sent !== 0 && sent !== 2) return { skipped, unknown: `父链状态 ${String(row.sent)} 无法识别` };
    let ancestor: LogChange;
    try {
      ancestor = JSON.parse(String(row.payload)) as LogChange;
      if (ancestor.operationId !== parent) return { skipped, unknown: '父链操作标识不一致' };
    } catch {
      return { skipped, unknown: '父链记录损坏' };
    }
    const published = cachedPublication(db, scope, parent, ancestor);
    if (published === 'unknown') return { skipped, unknown: '共享缓存中的父链内容不一致或损坏' };
    if (published === 'confirmed') {
      const blockedAt = new Date().toISOString();
      db.prepare(`UPDATE team_log_outbox SET sent=1,
        blocked_reason=COALESCE(blocked_reason, ?), blocked_at=COALESCE(blocked_at, ?) WHERE op=?`)
        .run('共享缓存已确认文件落盘，修复发送状态', blockedAt, parent);
      return { ancestor: { op: parent }, skipped };
    }
    skipped.push({ op: parent, sent });
    parent = ancestor.parent;
  }
  return { skipped };
}

function cancelJobs(db: DatabaseSync, operations: string[], reason: string, blockedAt: string) {
  const cancel = db.prepare('UPDATE team_log_outbox SET sent=2, blocked_reason=?, blocked_at=? WHERE op=? AND sent=0');
  for (const operation of operations) cancel.run(reason, blockedAt, operation);
}

function flush(db: DatabaseSync, scope: string, member: TeamPerson, issues: string[]) {
  const pending = db.prepare('SELECT * FROM team_log_outbox WHERE scope=? AND sent=0 ORDER BY rowid').all(scope);
  for (const job of pending) {
    let c: LogChange;
    try {
      c = JSON.parse(String(job.payload)) as LogChange;
      if (c.kind !== 'withdraw' && !enabled(db, scope, String(job.case_id))) continue;
      checkChange(c, member);
      if (c.kind !== 'withdraw') {
        const registered = db.prepare('SELECT 1 FROM cases WHERE id=?').get(job.case_id);
        const binding = db.prepare('SELECT portable_id FROM case_identity_bindings WHERE local_case_id=?').get(job.case_id);
        if (!registered) throw new Error('案件已不存在，取消尚未发布的日志');
        if (binding?.portable_id !== c.portableCaseId) throw new Error('案件绑定不存在或已变化，取消尚未发布的日志');
      }
    } catch (error) {
      // 数据或绑定无效是永久错误：逐条隔离并保留下一条案件任务，不能拖死整个 scope。
      db.prepare('UPDATE team_log_outbox SET sent=2, blocked_reason=?, blocked_at=? WHERE op=? AND sent=0')
        .run(error instanceof Error ? error.message : String(error), new Date().toISOString(), job.op);
      continue;
    }

    let candidate = c;
    let resolution: ParentResolution | undefined;
    if (c.kind !== 'create') {
      resolution = resolvePublishedParent(db, scope, String(job.log_id), c);
      if (resolution.unknown) {
        issues.push(`日志 ${String(job.log_id)} 父链无法确定，保持待发送：${resolution.unknown}`);
        continue;
      }
      if (!resolution.ancestor) {
        if (c.kind === 'withdraw') {
          const reason = '没有已发布祖先，撤回按 no-op 隔离，未发布祖先一并取消';
          const blockedAt = new Date().toISOString();
          db.exec('BEGIN IMMEDIATE');
          try {
            cancelJobs(db, resolution.skipped.filter(row => row.sent === 0).map(row => row.op), reason, blockedAt);
            cancelJobs(db, [c.operationId], reason, blockedAt);
            db.exec('COMMIT');
          } catch (error) { db.exec('ROLLBACK'); throw error; }
        } else if (resolution.skipped.some(row => row.sent === 0)) {
          issues.push(`日志 ${String(job.log_id)} 父链尚无已发布原文，保持待发送`);
        } else {
          cancelJobs(db, [c.operationId], '没有已发布原文，孤立修订已隔离', new Date().toISOString());
        }
        continue;
      }
      if (resolution.ancestor.op !== c.parent) {
        candidate = { ...c, parent: resolution.ancestor.op };
      }
    }

    // 目录离线、身份文件暂不可用或原子发布冲突仍按瞬时故障上抛，保留 sent=0 等待重试。
    publishChange(candidate, member);
    const rebased = candidate.parent !== c.parent;
    const reason = rebased && resolution
      ? `父链重接到最近已发布祖先 ${candidate.parent}，跳过 ${resolution.skipped.map(row => `${row.op}(sent=${row.sent})`).join(',')}`
      : null;
    const blockedAt = rebased ? new Date().toISOString() : null;
    db.exec('BEGIN IMMEDIATE');
    try {
      if (rebased && resolution) {
        cancelJobs(db, resolution.skipped.filter(row => row.sent === 0).map(row => row.op),
          '后续操作已重接到已发布祖先，取消被跨越的未发布任务', blockedAt!);
      }
      db.prepare(`UPDATE team_log_outbox SET sent=1, payload=?,
        blocked_reason=COALESCE(?, blocked_reason), blocked_at=COALESCE(?, blocked_at) WHERE op=?`)
        .run(JSON.stringify(candidate), reason, blockedAt, c.operationId);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
}

function gather(db: DatabaseSync, config: TeamTodoConfig) {
  const { scope, member } = context(config);
  const issues: string[] = [];
  if (config.discoveryWarning) issues.push(config.discoveryWarning);
  if (!member?.available) issues.push('当前记录人不可用，请在团队待办设置中核对');
  let changes = mergeFiles(db, config, scope, issues);
  if (!issues.length && member?.available && db.prepare('SELECT 1 FROM team_log_outbox WHERE scope=? AND sent=0').get(scope)) {
    try {
      flush(db, scope, member, issues);
      changes = mergeFiles(db, config, scope, issues);
    } catch (error) { issues.push('暂停发布：' + (error as Error).message); }
  }
  return { changes, issues };
}

export async function teamLogs(caseId: string, action?: TeamLogAction) {
  if (collabMode() === 'remote') {
    const { remoteTeamLogs } = await import('./remoteTeamLogService.js');
    return remoteTeamLogs(caseId, action);
  }
  const db = getDb();
  const initial = readTeamTodoConfig();
  const config = action || initial.currentOperatorPersonKey ? await getTeamTodoConfig() : initial;
  if (db !== getDb()) throw teamTodoError('台账已切换', 409);
  const { scope, member } = context(config);
  init(db);
  if (action && !['enable', 'pause', 'preview', 'migrate', 'link', 'sync'].includes(action.action))
    throw teamTodoError('未知团队日志操作');
  if (action && (action.scope !== scope || !member || !db.prepare('SELECT id FROM cases WHERE id=?').get(caseId)))
    throw teamTodoError('记录人、共享目录或案件已变化，请刷新', 409);
  if (action?.action === 'enable' && member) {
    if (config.discoveryWarning) throw teamTodoError(config.discoveryWarning, 503);
    if (!member.available || !config.workLogRoot || !fs.lstatSync(config.workLogRoot).isDirectory())
      throw teamTodoError('工作日志目录不可用', 503);
    confirmMember(member);
    // 身份文件已成功发布，立即持久化本机快照后才可发送日志。
    const next = await getTeamTodoConfig();
    if (db !== getDb() || context(next).scope !== scope || !context(next).member?.identityConfirmed)
      throw teamTodoError('记录人已变化，请刷新', 409);
    db.prepare('INSERT OR REPLACE INTO team_log_settings VALUES(?,?,1)').run(scope, caseId);
  }
  if (action?.action === 'pause') db.prepare('UPDATE team_log_settings SET enabled=0 WHERE scope=? AND case_id=?').run(scope, caseId);
  const active = enabled(db, scope, caseId);
  const status: TeamLogStatus = {
    scope, member: member?.name, root: member?.workLogFolder || config.workLogRoot, enabled: active,
    pending: 0, published: 0, degraded: false, issues: [], unmapped: []
  };
  const logs: CaseLogEntry[] = [];
  const shared = new Set<string>();
  const readOutboxStatus = () => {
    shared.clear();
    status.pending = 0;
    status.published = 0;
    const jobs = db.prepare('SELECT log_id,sent FROM team_log_outbox WHERE scope=? AND case_id=?').all(scope, caseId);
    for (const job of jobs) {
      shared.add(String(job.log_id));
      if (Number(job.sent) === 0) status.pending++;
      else if (Number(job.sent) === 1) status.published++;
    }
  };
  readOutboxStatus();
  if (!active || !member) return { logs, status, shared };
  if (action?.action === 'preview' || action?.action === 'migrate') {
    const list = preview(db, caseId, scope, member);
    if (action.action === 'preview') status.preview = list;
    else {
      if (!Array.isArray(action.tokens)) throw teamTodoError('请先选择要共享的记录');
      const tokens = new Set(action.tokens);
      const chosen = list.filter(row => tokens.has(row.token));
      if (!chosen.length || chosen.length !== tokens.size) throw teamTodoError('日志内容已变化，请重新预览', 409);
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const row of chosen) queueChange(db, row.id, 'create', true);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
  }
  const { changes, issues } = gather(db, config);
  const unknown = new Map<string, TeamLogStatus['unmapped'][number]>();
  const mapped = new Map<string, string | undefined>();
  const resolve = (p: string) => {
    if (!mapped.has(p)) mapped.set(p, localCase(p));
    return mapped.get(p);
  };
  for (const c of changes) if (!resolve(c.portableCaseId))
    unknown.set(c.portableCaseId, { portableCaseId: c.portableCaseId, name: c.caseName, number: c.caseNumber });
  if (config.todoRoot) for (const { item } of readTeamTodoStore(config.todoRoot).records) {
    const p = item.portableCaseId;
    if (p && !resolve(p) && !unknown.has(p)) unknown.set(p, { portableCaseId: p, name: item.caseNameSnapshot || p, number: '' });
  }
  if (action?.action === 'link') {
    const p = action.portableCaseId;
    if (!p || !unknown.has(p)) throw teamTodoError('该案件已处理或不在待核对列表', 409);
    linkCase(p, caseId);
    mapped.set(p, caseId);
    unknown.delete(p);
  }
  status.unmapped = [...unknown.values()];
  status.issues = issues;
  status.degraded = issues.length > 0;
  readOutboxStatus();
  const localIds = new Set(db.prepare('SELECT id FROM case_logs WHERE case_id=?').all(caseId).map(r => r.id));
  for (const c of changes) {
    if (resolve(c.portableCaseId) !== caseId || localIds.has(c.logId) ||
        (c.memberUuid === member.memberUuid && shared.has(c.logId))) continue;
    logs.push({
      id: 'team-' + c.memberUuid + '-' + c.logId, caseId, caseName: c.caseName, date: c.date,
      authorId: null, authorName: c.author, content: c.content, createdAt: c.createdAt, source: 'manual', teamReadOnly: true
    });
  }
  return { logs, status, shared };
}

export async function refreshTeamLogs() {
  if (collabMode() === 'remote') return false;
  const db = getDb();
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='team_log_settings'").get()) return;
  init(db);
  const scope = context(readTeamTodoConfig()).scope;
  const hasEnabled = db.prepare('SELECT 1 FROM team_log_settings WHERE scope=? AND enabled=1').get(scope);
  const pending = db.prepare('SELECT payload FROM team_log_outbox WHERE scope=? AND sent=0').all(scope);
  const hasPendingWithdraw = pending.some(job => {
    try { return JSON.parse(String(job.payload)).kind === 'withdraw'; } catch { return false; }
  });
  if (!hasEnabled && !hasPendingWithdraw) return;
  const config = await getTeamTodoConfig();
  if (getDb() === db && context(config).scope === scope) {
    gather(db, config);
    return true;
  }
}
