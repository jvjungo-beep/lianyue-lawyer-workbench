import type { DatabaseSync } from 'node:sqlite';
import type { CollabEventEnvelope, CollabEventPage, CollabSnapshotPage } from '@litigation/shared';
import { digestCollabContent } from '@litigation/shared';
import { ensureCollabLocalSchema, writeCollabLocalTransaction } from './localStore.js';
import { readRemoteCollabConfig, remoteInstanceKey } from './remoteConfig.js';

interface StateRow {
  workspace_id: string;
  member_uuid: string;
  epoch: number;
  authz_version: number;
  cursor: string | null;
}

function authorizedConfig() {
  const config = readRemoteCollabConfig();
  if (!config) throw new Error('尚未配置中央协作身份');
  if (config.tokenExpiresAt && Date.parse(config.tokenExpiresAt) <= Date.now()) throw new Error('中央协作 Token 已过期');
  return config;
}

function requireState(db: DatabaseSync, instanceKey: string): StateRow {
  const row = db.prepare('SELECT * FROM remote_sync_state WHERE instance_key=?').get(instanceKey) as StateRow | undefined;
  if (!row) throw new Error('本机尚无已核验的中央快照，请先初始化同步');
  return row;
}

interface VisibleEventMetadata {
  /** 新中央协议：本事务对当前成员可见的子序列，不等同于全局 transactionCount。 */
  visibleTransactionIndex?: number;
  visibleTransactionCount?: number;
  visibleTransactionFirstSeq?: number;
  visibleTransactionLastSeq?: number;
  visibleTransactionComplete?: boolean;
  /** 兼容显式不可见占位：只允许推进边界，绝不应用或持久化其 payload。 */
  visible?: boolean;
}

function assertCompleteTransactions(events: CollabEventEnvelope[]): void {
  const groups = new Map<string, CollabEventEnvelope[]>();
  const closedTransactions = new Set<string>();
  let previousSeq = 0;
  for (const [position, event] of events.entries()) {
    const metadata = event as CollabEventEnvelope & VisibleEventMetadata;
    if (!Number.isSafeInteger(event.seq) || event.seq <= previousSeq) throw new Error('事件乱序或游标倒退');
    if (!Number.isSafeInteger(event.transactionCount) || event.transactionCount < 1
      || !Number.isSafeInteger(event.transactionIndex) || event.transactionIndex < 1
      || event.transactionIndex > event.transactionCount) throw new Error('中央事务序号无效，游标停止推进');
    if (metadata.visible !== undefined && typeof metadata.visible !== 'boolean') throw new Error('中央可见边界无效');
    if (metadata.visibleTransactionCount !== undefined
      && (!Number.isSafeInteger(metadata.visibleTransactionCount) || metadata.visibleTransactionCount < 0
        || metadata.visibleTransactionCount > event.transactionCount)) throw new Error('中央可见事务计数无效');
    for (const value of [metadata.visibleTransactionIndex, metadata.visibleTransactionFirstSeq, metadata.visibleTransactionLastSeq]) {
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) throw new Error('中央可见事务边界无效');
    }
    if (metadata.visibleTransactionComplete !== undefined && typeof metadata.visibleTransactionComplete !== 'boolean') {
      throw new Error('中央可见事务完整性标记无效');
    }
    previousSeq = event.seq;
    if (!groups.has(event.transactionId)) {
      if (closedTransactions.has(event.transactionId)) throw new Error('同一中央事务的事件不连续，游标停止推进');
      groups.set(event.transactionId, []);
    }
    groups.get(event.transactionId)!.push(event);
    const next = events[position + 1];
    if (!next || next.transactionId !== event.transactionId) closedTransactions.add(event.transactionId);
  }
  for (const group of groups.values()) {
    const globalCount = group[0].transactionCount;
    const indexes = new Set(group.map(event => event.transactionIndex));
    if (group.some(event => event.transactionCount !== globalCount) || indexes.size !== group.length) {
      throw new Error('同一中央事务的全局序号不一致，游标停止推进');
    }
    const visible = group.filter(event => (event as CollabEventEnvelope & VisibleEventMetadata).visible !== false);
    const declared = visible.map(event => (event as CollabEventEnvelope & VisibleEventMetadata).visibleTransactionCount);
    if (declared.some(count => count !== undefined)) {
      // 新协议必须给本笔每个可见事件相同的可见总数；只校验可见子集，绝不要求凑齐全局事务。
      if (declared.some(count => count === undefined || count !== declared[0]) || visible.length !== declared[0]) {
        throw new Error('同一中央事务的可见事件不完整，游标停止推进');
      }
    }
    const metadata = visible.map(event => event as CollabEventEnvelope & VisibleEventMetadata);
    const hasBoundary = metadata.some(event => event.visibleTransactionIndex !== undefined
      || event.visibleTransactionFirstSeq !== undefined || event.visibleTransactionLastSeq !== undefined
      || event.visibleTransactionComplete !== undefined);
    if (hasBoundary) {
      const complete = metadata.every((event, index) => event.visibleTransactionComplete === true
        && event.visibleTransactionIndex === index + 1
        && event.visibleTransactionFirstSeq === visible[0].seq
        && event.visibleTransactionLastSeq === visible.at(-1)!.seq);
      if (!complete || (declared[0] !== undefined && metadata.at(-1)!.visibleTransactionIndex !== declared[0])) {
        throw new Error('中央可见事务边界不完整，游标停止推进');
      }
    }
    // 旧协议没有 visibleTransactionCount：中央已保证一笔事务的可见子集不跨页；
    // 此处仍校验全局 index 合法且唯一，但兼容部分可见的混合事务。
  }
}

export function applyRemoteEventPage(db: DatabaseSync, page: CollabEventPage): { applied: number; nextCursor: string } {
  const config = authorizedConfig();
  if (page.workspaceId !== config.workspaceId) throw new Error('增量页面不属于当前工作区');
  return writeCollabLocalTransaction(db, () => {
    const state = requireState(db, remoteInstanceKey(config));
    if (state.epoch !== page.epoch || state.authz_version !== page.authzVersion) {
      throw new Error('中央代次或授权版本已变化，必须重建快照');
    }
    if ((state.cursor || '') !== page.fromCursor) throw new Error('增量页面与本机游标不匹配');
    const sorted = [...page.events].sort((a, b) => a.seq - b.seq);
    assertCompleteTransactions(sorted);
    const visibleEvents = sorted.filter(event => (event as CollabEventEnvelope & VisibleEventMetadata).visible !== false);
    let previousSeq = 0;
    for (const event of visibleEvents) {
      if (event.workspaceId !== config.workspaceId || event.seq <= previousSeq) throw new Error('事件乱序或游标倒退');
      const digest = digestCollabContent(event);
      const existing = db.prepare('SELECT * FROM remote_sync_events WHERE workspace_id=? AND event_id=?')
        .get(config.workspaceId, event.eventId) as { digest: string } | undefined;
      if (existing) {
        if (existing.digest !== digest) throw new Error('同一事件 ID 的内容不同，停止同步');
        continue;
      }
      db.prepare(`INSERT INTO remote_sync_events
        (workspace_id,event_id,seq,transaction_id,transaction_index,transaction_count,payload_json,digest)
        VALUES (?,?,?,?,?,?,?,?)`)
        .run(config.workspaceId, event.eventId, event.seq, event.transactionId, event.transactionIndex,
          event.transactionCount, JSON.stringify(event), digest);
      if (event.objectType === 'log') applyLogEvent(db, config.memberUuid, page, event);
      if (event.objectType === 'todo') applyTodoEvent(db, config.memberUuid, page, event);
      previousSeq = event.seq;
    }
    const now = new Date().toISOString();
    db.prepare(`UPDATE remote_sync_state SET cursor=?,watermark=?,last_synced_at=?,last_authorized_at=?,degraded=0,message=NULL
      WHERE instance_key=?`).run(page.nextCursor, page.watermark, now, now, remoteInstanceKey(config));
    return { applied: visibleEvents.length, nextCursor: page.nextCursor };
  });
}

function applyLogEvent(
  db: DatabaseSync,
  memberUuid: string,
  page: CollabEventPage,
  event: CollabEventEnvelope
): void {
  const key = [page.workspaceId, memberUuid, page.epoch, page.authzVersion, event.objectId];
  const existing = db.prepare(`SELECT * FROM remote_log_cache
    WHERE workspace_id=? AND member_uuid=? AND epoch=? AND authz_version=? AND log_id=?`).get(...key) as
    { revision: number; digest: string } | undefined;
  const revision = Number(event.revision ?? 0);
  const previousRevision = event.previousRevision ?? null;
  if (revision < 1) throw new Error('日志事件缺少有效版本');
  if (existing && previousRevision === null) throw new Error('新增日志与现有缓存 ID 冲突');
  if (!existing && previousRevision !== null) throw new Error('日志缺少前序版本，必须重建授权快照');
  if (existing && Number(existing.revision) !== previousRevision) throw new Error('日志版本链不连续，停止同步');
  const payload = { ...event.payload as Record<string, unknown>, logId: event.objectId, revision,
    deleted: event.kind === 'log.deleted', lastSeq: event.seq };
  const digest = digestCollabContent(payload);
  db.prepare(`INSERT INTO remote_log_cache
    (workspace_id,member_uuid,epoch,authz_version,log_id,revision,deleted,last_seq,payload_json,digest)
    VALUES (?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(workspace_id,member_uuid,epoch,authz_version,log_id) DO UPDATE SET
      revision=excluded.revision,deleted=excluded.deleted,last_seq=excluded.last_seq,payload_json=excluded.payload_json,digest=excluded.digest`)
    .run(...key, revision, event.kind === 'log.deleted' ? 1 : 0, event.seq, JSON.stringify(payload), digest);
}

function applyTodoEvent(
  db: DatabaseSync,
  memberUuid: string,
  page: CollabEventPage,
  event: CollabEventEnvelope
): void {
  const previous = db.prepare(`SELECT payload_json FROM remote_todo_cache
    WHERE workspace_id=? AND member_uuid=? AND epoch=? AND authz_version=? AND todo_id=?`)
    .get(page.workspaceId, memberUuid, page.epoch, page.authzVersion, event.objectId) as { payload_json: string } | undefined;
  const previousPayload = previous ? JSON.parse(previous.payload_json) as Record<string, unknown> : {};
  const previousHistory = Array.isArray(previousPayload.history) ? previousPayload.history : [];
  const historyEntry = {
    eventId: event.eventId,
    action: (event.payload as Record<string, unknown>).eventType || event.kind,
    operationId: event.operationId,
    actorMemberUuid: event.actorMemberUuid,
    committedAt: event.createdAt,
    payload: event.payload
  };
  const history = [...previousHistory.filter((item: any) => item.eventId !== event.eventId), historyEntry];
  const payload = {
    ...previousPayload,
    ...event.payload as Record<string, unknown>,
    todoId: event.objectId,
    lastSeq: event.seq,
    history
  };
  db.prepare(`INSERT INTO remote_todo_cache
    (workspace_id,member_uuid,epoch,authz_version,todo_id,payload_json,digest,last_seq)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(workspace_id,member_uuid,epoch,authz_version,todo_id) DO UPDATE SET
      payload_json=excluded.payload_json,digest=excluded.digest,last_seq=excluded.last_seq
      WHERE excluded.last_seq >= remote_todo_cache.last_seq`)
    .run(page.workspaceId, memberUuid, page.epoch, page.authzVersion, event.objectId,
      JSON.stringify(payload), digestCollabContent(payload), event.seq);
}

export function replaceRemoteSnapshot<T>(
  db: DatabaseSync,
  pages: Array<CollabSnapshotPage<T>>,
  classify: (item: T) => 'log' | 'todo' | 'ignore',
  manifest: { totalCount: number; digest: string; resumeCursor: string }
): { stored: number } {
  const config = authorizedConfig();
  if (!pages.length) throw new Error('快照没有页面，拒绝替换本机缓存');
  const first = pages[0];
  if (first.workspaceId !== config.workspaceId || first.totalCount !== manifest.totalCount) throw new Error('快照范围不一致');
  const items = pages.flatMap(page => page.items);
  const pageIds = new Set(pages.map(page => page.snapshotId));
  if (pageIds.size !== 1 || items.length !== manifest.totalCount) throw new Error('快照分页不完整');
  if (pages.some(page => page.epoch !== first.epoch || page.authzVersion !== first.authzVersion || page.watermark !== first.watermark)) {
    throw new Error('快照页面不属于同一一致性视图');
  }
  const digest = digestCollabContent(items);
  if (digest !== manifest.digest) throw new Error('快照清单摘要不匹配');
  return writeCollabLocalTransaction(db, () => {
    const instanceKey = remoteInstanceKey(config);
    const existing = db.prepare('SELECT epoch,authz_version FROM remote_sync_state WHERE instance_key=?').get(instanceKey) as
      { epoch: number; authz_version: number } | undefined;
    if (existing && (existing.epoch !== first.epoch || existing.authz_version !== first.authzVersion)) {
      // 保留旧授权缓存供隔离诊断，但绝不把它切回当前身份。
      db.prepare('DELETE FROM remote_log_cache WHERE workspace_id=? AND member_uuid=? AND epoch=? AND authz_version=?')
        .run(config.workspaceId, config.memberUuid, first.epoch, first.authzVersion);
      db.prepare('DELETE FROM remote_todo_cache WHERE workspace_id=? AND member_uuid=? AND epoch=? AND authz_version=?')
        .run(config.workspaceId, config.memberUuid, first.epoch, first.authzVersion);
    } else {
      db.prepare('DELETE FROM remote_log_cache WHERE workspace_id=? AND member_uuid=? AND epoch=? AND authz_version=?')
        .run(config.workspaceId, config.memberUuid, first.epoch, first.authzVersion);
      db.prepare('DELETE FROM remote_todo_cache WHERE workspace_id=? AND member_uuid=? AND epoch=? AND authz_version=?')
        .run(config.workspaceId, config.memberUuid, first.epoch, first.authzVersion);
    }
    const insertLog = db.prepare(`INSERT INTO remote_log_cache
      (workspace_id,member_uuid,epoch,authz_version,log_id,revision,deleted,last_seq,payload_json,digest) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    const insertTodo = db.prepare(`INSERT INTO remote_todo_cache
      (workspace_id,member_uuid,epoch,authz_version,todo_id,payload_json,digest,last_seq) VALUES (?,?,?,?,?,?,?,?)`);
    for (const item of items) {
      const outer = item as Record<string, unknown>;
      const inner = outer.payload && typeof outer.payload === 'object' && !Array.isArray(outer.payload)
        ? outer.payload as Record<string, unknown> : outer;
      const kind = classify(item);
      if (kind === 'ignore') continue;
      const id = String(outer.objectId || inner.logId || inner.todoId || inner.id || '');
      if (!id) throw new Error('快照存在无稳定 ID 的记录');
      const record = kind === 'log' ? {
        ...inner, logId: id,
        revision: Number(outer.revision ?? inner.revision ?? 0),
        deleted: Boolean(outer.deleted ?? inner.deleted),
        lastSeq: Number(outer.lastSeq ?? inner.lastSeq ?? 0)
      } : {
        ...inner, todoId: id,
        lastSeq: Number(outer.lastSeq ?? inner.lastSeq ?? 0),
        ...(outer.history ? { history: outer.history } : {})
      };
      if (kind === 'log') {
        const logRecord = record as Record<string, unknown>;
        const revision = Number(logRecord.revision || 0);
        if (revision < 1) throw new Error('快照日志缺少版本');
        insertLog.run(config.workspaceId, config.memberUuid, first.epoch, first.authzVersion, id, revision,
          logRecord.deleted ? 1 : 0, Number(logRecord.lastSeq || 0), JSON.stringify(logRecord), digestCollabContent(logRecord));
      } else {
        insertTodo.run(config.workspaceId, config.memberUuid, first.epoch, first.authzVersion, id,
          JSON.stringify(record), digestCollabContent(record), Number(record.lastSeq || 0));
      }
    }
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO remote_sync_state
      (instance_key,workspace_id,member_uuid,epoch,authz_version,cursor,watermark,last_synced_at,last_authorized_at,token_expires_at,degraded)
      VALUES (?,?,?,?,?,?,?,?,?,?,0)
      ON CONFLICT(instance_key) DO UPDATE SET epoch=excluded.epoch,authz_version=excluded.authz_version,
        cursor=excluded.cursor,watermark=excluded.watermark,last_synced_at=excluded.last_synced_at,
        last_authorized_at=excluded.last_authorized_at,token_expires_at=excluded.token_expires_at,degraded=0,message=NULL`)
      .run(instanceKey, config.workspaceId, config.memberUuid, first.epoch, first.authzVersion,
        manifest.resumeCursor, first.watermark, now, now, config.tokenExpiresAt ?? null);
    return { stored: items.length };
  });
}

export function markRemoteSyncDegraded(db: DatabaseSync, message: string): void {
  const config = authorizedConfig();
  ensureCollabLocalSchema(db);
  db.prepare('UPDATE remote_sync_state SET degraded=1,message=? WHERE instance_key=?')
    .run(message, remoteInstanceKey(config));
}
