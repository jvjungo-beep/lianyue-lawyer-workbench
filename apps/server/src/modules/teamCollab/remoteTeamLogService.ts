import type { DatabaseSync } from 'node:sqlite';
import type { CaseLogEntry, CaseLogVersion, TeamLogAction, TeamLogStatus } from '@litigation/shared';
import type { CollabEventKind, CollabEventPage, CollabSnapshotPage } from '@litigation/shared';
import { digestCollabContent } from '@litigation/shared';
import { getDb, getCaseRow } from '../../db.js';
import { stableOperationUuid } from './operationIds.js';
import { portableCase } from './cases.js';
import { readCaseIdentityMarker } from '../../caseIdentityMarker.js';
import { readRemoteCollabConfig, remoteInstanceKey, getCollabSyncStatus, type RemoteCollabConfig } from './remoteConfig.js';
import { RemoteCollabError, remoteCollabRequest, submitRemoteOperation } from './remoteClient.js';
import { applyRemoteEventPage, markRemoteSyncDegraded, replaceRemoteSnapshot } from './remoteSync.js';
import { ensureCollabLocalSchema } from './localStore.js';

function configRequired() {
  const config = readRemoteCollabConfig();
  if (!config) throw new RemoteCollabError('尚未配置中央协作身份', 503, 'REMOTE_NOT_CONFIGURED');
  return config;
}

function shareKeyForCase(caseId: string): string | undefined {
  const row = getCaseRow(caseId);
  if (!row) return undefined;
  const marker = readCaseIdentityMarker(row.rootPath);
  return marker.state === 'ok' ? marker.marker.caseShareKey : undefined;
}

export async function createRemoteCaseLog(
  caseId: string,
  input: {
    date: string; content: string; operationId: string; authorId?: string | null;
    sourceDeadlineId?: string | null; logId?: string;
    /** default=默认转换（同源同作者只一次）；new=明确另记一条（按操作号独立）。 */
    intent?: 'default' | 'new';
    /** 内部记录不可对客：随中央日志保存，客户版导出时过滤。 */
    clientVisible?: boolean;
  }
): Promise<CaseLogEntry> {
  const db = getDb();
  const config = configRequired();
  const status = getCollabSyncStatus(db);
  if (status.degraded) throw new RemoteCollabError('中央协作处于离线或降级状态，禁止团队写入', 503, 'COLLAB_DEGRADED');
  const local = getCaseRow(caseId);
  if (!local) throw new RemoteCollabError('案件不存在', 404, 'NOT_FOUND');
  const logId = input.logId || stableOperationUuid(`${config.memberUuid}:${input.operationId}:log`);
  const epoch = status.epoch;
  if (epoch === undefined || status.authzVersion === undefined) throw new RemoteCollabError('尚未取得中央授权快照，请先同步', 409, 'SNAPSHOT_REQUIRED');
  const body = {
    operationId: input.operationId,
    epoch,
    authzVersion: status.authzVersion,
    logId,
    portableCaseId: portableCase(caseId),
    logDate: input.date,
    content: input.content,
    ...(input.clientVisible === false ? { clientVisible: false } : {}),
    ...(input.sourceDeadlineId ? {
      sourceReference: digestCollabContent({
        portableCaseId: portableCase(caseId),
        sourceDeadlineId: input.sourceDeadlineId,
        authorMemberUuid: config.memberUuid,
        intent: input.intent === 'new' ? `new:${input.operationId}` : 'default'
      })
    } : {})
  };
  const caseShareKey = shareKeyForCase(caseId);
  const receipt = await submitRemoteOperation(db, {
    action: 'log.create', targetId: logId, method: 'POST',
    path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/logs`,
    operationId: input.operationId, epoch, ...(caseShareKey ? { caseShareKey } : {}), body
  });
  return {
    id: logId, caseId, caseName: local.profile.caseName, date: input.date, content: input.content,
    source: 'manual', ...(input.sourceDeadlineId ? { sourceDeadlineId: input.sourceDeadlineId } : {}),
    authorId: input.authorId ?? null, authorName: null, createdAt: receipt.committedAt,
    ...(input.clientVisible === false ? { clientVisible: false } : {}),
    revision: receipt.revision || 1, lastSeq: receipt.lastSeq, teamReadOnly: true
  };
}

export async function updateRemoteCaseLog(
  caseId: string,
  logId: string,
  input: { date?: string; content?: string; expectedRevision?: number; operationId?: string; reason?: string }
): Promise<void> {
  const db = getDb();
  const config = configRequired();
  const status = getCollabSyncStatus(db);
  if (status.degraded) throw new RemoteCollabError('离线状态禁止团队修改', 503, 'COLLAB_DEGRADED');
  if (!input.operationId || input.expectedRevision === undefined || status.epoch === undefined || status.authzVersion === undefined) {
    throw new RemoteCollabError('远程日志修改必须携带操作号、授权版本和所见版本', 400, 'VERSION_REQUIRED');
  }
  const body = {
    operationId: input.operationId, epoch: status.epoch, authzVersion: status.authzVersion,
    portableCaseId: portableCase(caseId),
    expectedRevision: input.expectedRevision,
    ...(input.date !== undefined ? { logDate: input.date } : {}),
    ...(input.content !== undefined ? { content: input.content } : {}),
    ...(input.reason ? { reason: input.reason } : {})
  };
  const caseShareKey = shareKeyForCase(caseId);
  await submitRemoteOperation(db, {
    action: 'log.update', targetId: logId, method: 'PATCH',
    path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/logs/${encodeURIComponent(logId)}`,
    operationId: input.operationId, epoch: status.epoch, ...(caseShareKey ? { caseShareKey } : {}), body
  });
}

export async function deleteRemoteCaseLog(
  caseId: string,
  logId: string,
  input: { expectedRevision: number; operationId: string; confirmationId: string; reason?: string }
): Promise<void> {
  const db = getDb();
  const config = configRequired();
  const status = getCollabSyncStatus(db);
  if (status.degraded || status.epoch === undefined || status.authzVersion === undefined) throw new RemoteCollabError('离线状态禁止团队删除', 503, 'COLLAB_DEGRADED');
  const body = {
    operationId: input.operationId, epoch: status.epoch, authzVersion: status.authzVersion,
    portableCaseId: portableCase(caseId),
    expectedRevision: input.expectedRevision, confirmationId: input.confirmationId,
    reason: input.reason || '用户二次确认删除'
  };
  const caseShareKey = shareKeyForCase(caseId);
  await submitRemoteOperation(db, {
    action: 'log.delete', targetId: logId, method: 'POST',
    path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/logs/${encodeURIComponent(logId)}/delete`,
    operationId: input.operationId, epoch: status.epoch, ...(caseShareKey ? { caseShareKey } : {}), body
  });
}

interface RemoteSnapshotItem extends Record<string, unknown> {
  logId?: string;
  todoId?: string;
}

interface CentralEvent {
  eventId: string; seq: number; transactionId: string; transactionIndex: number; transactionCount: number;
  visibleTransactionIndex?: number; visibleTransactionCount?: number;
  visibleTransactionFirstSeq?: number; visibleTransactionLastSeq?: number; visibleTransactionComplete?: boolean;
  visible?: boolean;
  operationId: string; objectType: string; objectId: string; previousRevision: number | null;
  newRevision: number | null; action: string; actorMemberUuid: string; committedAt: string;
  payload: Record<string, unknown>;
}

function normalizeEventPage(page: Omit<CollabEventPage, 'events'> & { events: CentralEvent[] }): CollabEventPage {
  return {
    ...page,
    events: page.events.map(event => {
      const objectType = event.objectType === 'work_log' ? 'log'
        : event.objectType === 'team_todo' ? 'todo'
          : event.objectType === 'daily_batch' ? 'daily_batch' : 'daily_item';
      const kind = (objectType === 'log' ? `log.${event.action}`
        : objectType === 'todo' ? event.action === 'created' ? 'todo.created' : 'todo.event'
          : objectType === 'daily_batch' ? `daily.${event.action}` : `daily.${event.action}`) as CollabEventKind;
      return {
        workspaceId: page.workspaceId,
        eventId: event.eventId, seq: event.seq, transactionId: event.transactionId,
        transactionIndex: event.transactionIndex, transactionCount: event.transactionCount,
        ...(event.visibleTransactionIndex !== undefined ? { visibleTransactionIndex: event.visibleTransactionIndex } : {}),
        ...(event.visibleTransactionCount !== undefined ? { visibleTransactionCount: event.visibleTransactionCount } : {}),
        ...(event.visibleTransactionFirstSeq !== undefined ? { visibleTransactionFirstSeq: event.visibleTransactionFirstSeq } : {}),
        ...(event.visibleTransactionLastSeq !== undefined ? { visibleTransactionLastSeq: event.visibleTransactionLastSeq } : {}),
        ...(event.visibleTransactionComplete !== undefined ? { visibleTransactionComplete: event.visibleTransactionComplete } : {}),
        ...(event.visible !== undefined ? { visible: event.visible } : {}),
        operationId: event.operationId, objectType, objectId: event.objectId, kind,
        previousRevision: event.previousRevision, revision: event.newRevision,
        actorMemberUuid: event.actorMemberUuid, createdAt: event.committedAt, payload: event.payload
      };
    })
  };
}

async function syncRemoteSnapshot(db: DatabaseSync, config: RemoteCollabConfig): Promise<void> {
  const pages: Array<CollabSnapshotPage<RemoteSnapshotItem>> = [];
  let pageToken = '';
  do {
    const suffix = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const raw = await remoteCollabRequest<CollabSnapshotPage<RemoteSnapshotItem> & { total?: number }>(config, {
      method: 'GET', path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/snapshot?purpose=sync${suffix}`
    });
    const page = { ...raw, totalCount: Number(raw.totalCount ?? raw.total ?? 0) };
    pages.push(page);
    pageToken = page.nextPageToken || '';
    if (pages.length > 1000) throw new Error('快照分页超过安全上限');
  } while (pageToken);
  const first = pages[0];
  const items = pages.flatMap(page => page.items);
  replaceRemoteSnapshot(db, pages, item => {
    const type = String(item.objectType || '');
    if (type === 'daily_batch' || type === 'daily_item') return 'ignore';
    return item.todoId || type === 'team_todo' ? 'todo' : 'log';
  }, {
    totalCount: first.totalCount,
    digest: first.manifestDigest || digestCollabContent(items),
    resumeCursor: first.resumeCursor || ''
  });
}

export async function syncRemoteCollab(db: DatabaseSync): Promise<void> {
  const config = configRequired();
  ensureCollabLocalSchema(db);
  try {
    const state = db.prepare('SELECT cursor FROM remote_sync_state WHERE instance_key=?')
      .get(remoteInstanceKey(config)) as { cursor: string | null } | undefined;
    if (!state?.cursor) {
      await syncRemoteSnapshot(db, config);
      return;
    }
    let cursor = state.cursor;
    for (let pageNumber = 0; pageNumber < 1000; pageNumber += 1) {
      const rawPage = await remoteCollabRequest<Omit<CollabEventPage, 'events'> & { events: CentralEvent[] }>(config, {
        method: 'GET', path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/events?after=${encodeURIComponent(cursor)}&limit=200`
      });
      const page = normalizeEventPage(rawPage);
      const applied = applyRemoteEventPage(db, page);
      cursor = applied.nextCursor;
      if (!page.hasMore) return;
    }
    throw new Error('增量同步分页超过安全上限');
  } catch (error) {
    const authorizationInvalidated = error instanceof RemoteCollabError && [401, 403, 410].includes(error.statusCode);
    if (error instanceof RemoteCollabError && error.statusCode === 410 && error.code === 'CURSOR_EXPIRED') {
      try {
        // 410 已证明旧授权游标不可继续使用；立即切换到新授权快照，不能回读旧正文。
        await syncRemoteSnapshot(db, config);
        return;
      } catch (snapshotError) {
        error = snapshotError;
      }
    }
    if (authorizationInvalidated) {
      // 即使后续重建快照遇到网络错误，也不能掩盖已确认的旧授权失效。
      // 普通网络故障本身仍允许限时离线读取，旧缓存则仅供隔离诊断。
      db.prepare('DELETE FROM remote_sync_state WHERE instance_key=?').run(remoteInstanceKey(config));
    }
    markRemoteSyncDegraded(db, error instanceof Error ? error.message : String(error));
    throw error;
  }
}

export async function listRemoteLogVersions(caseId: string, logId: string): Promise<CaseLogVersion[]> {
  const config = configRequired();
  const response = await remoteCollabRequest<{ versions?: CaseLogVersion[] } | CaseLogVersion[]>(config, {
    method: 'GET',
    path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/logs/${encodeURIComponent(logId)}/versions?portableCaseId=${encodeURIComponent(portableCase(caseId))}`
  });
  return Array.isArray(response) ? response : response.versions || [];
}

export async function listRemoteDeletedLogs(caseId: string): Promise<CaseLogVersion[]> {
  const config = configRequired();
  const response = await remoteCollabRequest<{ logs?: CaseLogVersion[] } | CaseLogVersion[]>(config, {
    method: 'GET',
    path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/logs/deleted?portableCaseId=${encodeURIComponent(portableCase(caseId))}`
  });
  return Array.isArray(response) ? response : response.logs || [];
}

interface CachedLogRow { payload_json: string }

export async function remoteTeamLogs(caseId: string, action?: TeamLogAction): Promise<{ logs: CaseLogEntry[]; status: TeamLogStatus; shared: Set<string> }> {
  const db = getDb();
  const config = configRequired();
  if (action && action.action !== 'sync') throw new RemoteCollabError('旧坚果云共享控件已只读，请使用新版中央协作界面', 409, 'CLIENT_UPGRADE_REQUIRED');
  if (action?.action === 'sync') await syncRemoteCollab(db);
  const sync = getCollabSyncStatus(db);
  const portable = portableCase(caseId);
  // 没有当前授权快照时一律为空；旧 epoch/authzVersion 的缓存只供隔离诊断，不能进入 UI、AI 或导出。
  // 撤权、Token/离线授权过期或切换成员时立即隔离旧缓存：不进入 UI、AI、预览或导出。
  const rows = sync.degraded || sync.epoch === undefined || sync.authzVersion === undefined ? [] : db.prepare(`SELECT payload_json FROM remote_log_cache
    WHERE workspace_id=? AND member_uuid=? AND epoch=? AND authz_version=? ORDER BY log_id`)
    .all(config.workspaceId, config.memberUuid, sync.epoch, sync.authzVersion) as unknown as CachedLogRow[];
  const logs: CaseLogEntry[] = [];
  const shared = new Set<string>();
  for (const row of rows) {
    const value = JSON.parse(row.payload_json) as Record<string, unknown>;
    if (value.portableCaseId !== portable || value.deleted) continue;
    const id = String(value.logId || value.id);
    shared.add(id);
    logs.push({
      id,
      caseId,
      portableCaseId: portable,
      caseName: String(value.caseName || getCaseRow(caseId)?.profile.caseName || ''),
      date: String(value.logDate || value.date),
      content: String(value.content),
      source: value.dailyItemId ? 'daily' : 'manual',
      authorId: null,
      authorName: typeof value.authorName === 'string' ? value.authorName : null,
      createdAt: String(value.createdAt || new Date(0).toISOString()),
      teamReadOnly: true,
      ...(Number(value.revision) > 0 ? { revision: Number(value.revision) } : {}),
      ...(Number(value.lastSeq) > 0 ? { lastSeq: Number(value.lastSeq) } : {})
    });
  }
  logs.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  const status: TeamLogStatus = {
    scope: `${config.workspaceId}:${config.memberUuid}:${sync.epoch || 0}`,
    member: config.memberUuid,
    root: '',
    enabled: true,
    pending: sync.pendingCount,
    published: sync.watermark || 0,
    degraded: sync.degraded,
    issues: sync.message ? [sync.message] : [],
    unmapped: []
  };
  return { logs, status, shared };
}
