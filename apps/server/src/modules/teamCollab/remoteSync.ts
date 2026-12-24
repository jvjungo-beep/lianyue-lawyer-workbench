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

function assertCompleteTransactions(events: CollabEventEnvelope[]): void {
  const groups = new Map<string, CollabEventEnvelope[]>();
  for (const event of events) groups.set(event.transactionId, [...(groups.get(event.transactionId) || []), event]);
  for (const group of groups.values()) {
    const count = group[0].transactionCount;
    const indexes = group.map(event => event.transactionIndex).sort((a, b) => a - b);
    if (!Number.isSafeInteger(count) || count < 1 || group.length !== count || indexes.some((value, index) => value !== index + 1)) {
      throw new Error('同一中央事务的可见事件不完整，游标停止推进');
    }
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
    let previousSeq = 0;
    for (const event of sorted) {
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
    return { applied: sorted.length, nextCursor: page.nextCursor };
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
