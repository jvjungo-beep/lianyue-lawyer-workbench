import type { DatabaseSync } from 'node:sqlite';
import {
  WORK_LOG_OFFLINE_READ_LIMIT_MS_V2,
  digestCollabContent,
  type WorkLogProfileInfo,
  type WorkLogProfileStatus,
  type WorkLogV2EventPage,
  type WorkLogV2SnapshotItem,
  type WorkLogV2SnapshotPage
} from '@litigation/shared';
import { RemoteCollabError } from './remoteClient.js';
import {
  WorkLogV2Error, encryptV2Field, decryptV2Field, ensureLogLocalSchemaV2,
  getProfilePublicV2, getProfileRowV2, listOutboxV2, listProjectionRowsV2,
  lockAndClearCursorV2, markSyncDegradedV2, assertAndAdvanceClockV2, upsertSyncStateV2,
  writeLogLocalTransaction, getSyncStateV2, type ProjectionRowV2
} from './logLocalStoreV2.js';
import { bindOrReuseWorkLogProfileV2, getProfileCredential } from './logProfiles.js';
import { normalizeWorkLogV2BaseUrl, workLogV2Request } from './logRemoteV2Client.js';

export interface BindWorkLogProfileInput {
  baseUrl: string;
  workspaceId: string;
  token: string;
  deviceId: string;
}

interface WhoamiResponse {
  workspaceId: string;
  spaceKind: 'personal' | 'team';
  policyMode: string;
  protocolVersion: number;
  serverInstanceId: string;
  accountRef?: string;
  memberUuid: string;
  displayName: string;
  role: string;
  bindingKind: string;
  deviceId: string;
  epoch: number;
  authzVersion: number;
  flags?: Record<string, boolean>;
  featureFlags?: Record<string, boolean>;
  tokenExpiresAt?: string;
}

async function fetchWhoami(baseUrl: string, workspaceId: string, token: string): Promise<WhoamiResponse> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(`${baseUrl}/v2/workspaces/${encodeURIComponent(workspaceId)}/whoami`, {
      method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'X-Collab-Protocol': '2' },
      signal: controller.signal
    });
    const text = await response.text();
    let body: any = {};
    try { body = text ? JSON.parse(text) : {}; } catch { throw new RemoteCollabError('中央返回了不可识别的响应', 503, 'INVALID_REMOTE_RESPONSE'); }
    if (!response.ok) {
      const errorObject = body?.error && typeof body.error === 'object' ? body.error : body;
      throw new RemoteCollabError(
        typeof errorObject?.message === 'string' ? errorObject.message : `中央身份核验失败（${response.status}）`,
        response.status, typeof errorObject?.code === 'string' ? errorObject.code : `HTTP_${response.status}`, {}
      );
    }
    return body as WhoamiResponse;
  } catch (error) {
    if (error instanceof RemoteCollabError) throw error;
    throw new RemoteCollabError('中央协作暂时不可达', 503, 'REMOTE_UNAVAILABLE');
  } finally {
    clearTimeout(timeout);
  }
}

/** B 端绑定：服务端用本机私有凭据核验 whoami，解析服务实例、成员与设备并建立/复用 K 分区。 */
export async function bindWorkLogProfileFromCentral(
  db: DatabaseSync,
  input: BindWorkLogProfileInput
): Promise<{ profile: WorkLogProfileInfo; member: { memberUuid: string; displayName: string; role: string; bindingKind: string }; epoch: number; authzVersion: number; deviceId: string; serverInstanceId: string }> {
  ensureLogLocalSchemaV2(db);
  if (!/^[A-Za-z0-9._:-]{1,160}$/.test(input.deviceId)) {
    throw new WorkLogV2Error('设备标识格式无效', 400, 'INVALID_DEVICE_ID');
  }
  if (input.token.length < 32 || /[\r\n]/.test(input.token)) {
    throw new WorkLogV2Error('设备会话令牌格式无效', 400, 'INVALID_TOKEN');
  }
  const baseUrl = normalizeWorkLogV2BaseUrl(input.baseUrl);
  const who = await fetchWhoami(baseUrl, input.workspaceId, input.token);
  if (who.protocolVersion !== 2 || who.policyMode !== 'strict_v2') {
    throw new WorkLogV2Error('中央工作区未启用 V2 严格协议', 409, 'PROTOCOL_NOT_ENABLED');
  }
  if (who.workspaceId !== input.workspaceId || who.deviceId !== input.deviceId) {
    throw new WorkLogV2Error('中央身份与绑定请求的工作区或设备不一致', 409, 'IDENTITY_MISMATCH');
  }
  const rawFlags = who.flags ?? who.featureFlags ?? {};
  const featureFlags = {
    personalSync: rawFlags.personalSync === true,
    teamLogs: rawFlags.teamLogs === true,
    caseChannels: rawFlags.caseChannels === true,
    importEnabled: rawFlags.importEnabled === true
  };
  const profile = bindOrReuseWorkLogProfileV2(db, {
    serverInstanceId: who.serverInstanceId,
    workspaceId: who.workspaceId,
    memberUuid: who.memberUuid,
    deviceId: who.deviceId,
    accountRef: who.accountRef ?? '',
    spaceKind: who.spaceKind,
    baseUrl,
    token: input.token,
    featureFlags
  });
  return {
    profile,
    member: {
      memberUuid: who.memberUuid, displayName: who.displayName, role: who.role, bindingKind: who.bindingKind
    },
    epoch: who.epoch,
    authzVersion: who.authzVersion,
    deviceId: who.deviceId,
    serverInstanceId: who.serverInstanceId
  };
}

export function refreshProfileFlagsV2(db: DatabaseSync, profileId: string, flags: WorkLogProfileInfo['featureFlags']): void {
  const row = getProfileRowV2(db, profileId);
  if (!row) throw new WorkLogV2Error('未找到本机同步分区', 404, 'PROFILE_NOT_FOUND');
  writeLogLocalTransaction(db, () => {
    db.prepare('UPDATE log_profiles_v2 SET feature_flags_json=?, updated_at=? WHERE profile_id=?')
      .run(JSON.stringify(flags), new Date().toISOString(), profileId);
  });
}

function computeReadUntil(now: Date, credentialExpiresAt?: string): string {
  let deadline = now.getTime() + WORK_LOG_OFFLINE_READ_LIMIT_MS_V2;
  if (credentialExpiresAt && Number.isFinite(Date.parse(credentialExpiresAt))) {
    deadline = Math.min(deadline, Date.parse(credentialExpiresAt));
  }
  return new Date(deadline).toISOString();
}

export function computeProjectionDigestV2(db: DatabaseSync, key: Buffer, profileId: string): string {
  const rows = listProjectionRowsV2(db, profileId);
  const normalized = rows.map((row) => {
    const payload = JSON.parse(decryptV2Field(key, row.payload_ciphertext)) as Record<string, unknown>;
    return {
      logId: row.log_id,
      revision: Number(row.revision),
      deleted: row.deleted === 1,
      lastSeq: Number(row.last_seq),
      payload
    };
  }).sort((left, right) => left.logId.localeCompare(right.logId));
  return digestCollabContent(normalized);
}

export function getWorkLogProfileStatusV2(db: DatabaseSync, profileId: string, now = new Date()): WorkLogProfileStatus {
  ensureLogLocalSchemaV2(db);
  const profile = getProfilePublicV2(db, profileId);
  if (!profile) throw new WorkLogV2Error('未找到本机同步分区', 404, 'PROFILE_NOT_FOUND');
  const state = getSyncStateV2(db, profileId);
  const credential = getProfileCredential(profileId);
  const outbox = listOutboxV2(db, credential.key, profileId);
  const clockHigh = Number(state?.clock_high_water ?? 0);
  const clockTrusted = now.getTime() >= clockHigh - 5 * 60_000;
  const readExpired = Boolean(state?.read_until && now.getTime() > Date.parse(state.read_until));
  const locked = Boolean(state?.locked === 1 || readExpired || !clockTrusted);
  const pendingCount = outbox.filter((item) => ['queued_local', 'sending', 'unknown'].includes(item.state)).length;
  return {
    profileId,
    configured: true,
    degraded: Boolean(state?.degraded === 1 || locked),
    locked,
    ...(state?.message ? { message: state.message } : {}),
    ...(state?.epoch !== null && state?.epoch !== undefined ? { epoch: Number(state.epoch) } : {}),
    ...(state?.authz_version !== null && state?.authz_version !== undefined ? { authzVersion: Number(state.authz_version) } : {}),
    ...(state?.applied_cursor ? { cursor: state.applied_cursor } : {}),
    ...(state ? { watermark: Number(state.snapshot_watermark), ackedWatermark: Number(state.ack_watermark) } : {}),
    ...(state?.last_synced_at ? { lastSyncedAt: state.last_synced_at } : {}),
    ...(state?.last_authorized_at ? { lastAuthorizedAt: state.last_authorized_at } : {}),
    ...(state?.read_until ? { readUntil: state.read_until } : {}),
    ...(state?.credential_expires_at ? { credentialExpiresAt: state.credential_expires_at } : credential.tokenExpiresAt ? { credentialExpiresAt: credential.tokenExpiresAt } : {}),
    clockTrusted,
    pendingCount,
    unknownCount: outbox.filter((item) => item.state === 'unknown').length,
    conflictCount: outbox.filter((item) => item.state === 'conflict').length,
    receiptCount: outbox.filter((item) => item.state === 'committed').length,
    featureFlags: profile.featureFlags
  };
}

export function assertWorkLogProfileReadableV2(db: DatabaseSync, profileId: string, now = new Date()): void {
  const profile = getProfilePublicV2(db, profileId);
  if (!profile) throw new WorkLogV2Error('未找到本机同步分区', 404, 'PROFILE_NOT_FOUND');
  if (!profile.featureFlags.personalSync) {
    throw new WorkLogV2Error('该工作区个人日志同步开关未开启', 403, 'FEATURE_DISABLED');
  }
  const state = getSyncStateV2(db, profileId);
  if (!state || !state.active_snapshot_id) {
    throw new WorkLogV2Error('本机尚未完成首次受权快照，请先同步', 409, 'PROFILE_NOT_SYNCED');
  }
  if (!assertAndAdvanceClockV2(db, profileId, now.getTime())) {
    throw new WorkLogV2Error('检测到时钟回拨，旧数据已锁定，只能另写空白本机稿', 409, 'CLOCK_ROLLBACK');
  }
  if (state.locked === 1) {
    throw new WorkLogV2Error('本机同步分区已锁定，需重新验权并重建授权快照', 409, 'PROFILE_LOCKED', { message: state.message });
  }
  if (state.read_until && now.getTime() > Date.parse(state.read_until)) {
    upsertSyncStateV2(db, { profileId, locked: true, degraded: true, message: 'OFFLINE_WINDOW_EXPIRED' });
    throw new WorkLogV2Error('离线可读期限已届满，旧数据已锁定', 409, 'OFFLINE_LOCKED');
  }
}

function validateSnapshotPage(
  page: WorkLogV2SnapshotPage,
  profile: { workspaceId: string; serverInstanceId: string },
  expected?: { snapshotId: string; watermark: number; manifestDigest: string; epoch: number; authzVersion: number }
): void {
  if (page.workspaceId !== profile.workspaceId) throw new WorkLogV2Error('快照不属于当前工作区', 409, 'SNAPSHOT_INVALID');
  if (page.serverInstanceId !== profile.serverInstanceId) {
    throw new WorkLogV2Error('快照来自不同服务实例，必须切换新分区', 409, 'SERVER_INSTANCE_MISMATCH');
  }
  if (page.protocolVersion !== 2 || page.purpose !== 'sync') throw new WorkLogV2Error('快照协议或用途无效', 409, 'SNAPSHOT_INVALID');
  if (!page.snapshotId || !Number.isSafeInteger(page.watermark) || !Number.isSafeInteger(page.totalCount)
    || typeof page.manifestDigest !== 'string' || page.manifestDigest.length !== 64
    || !Array.isArray(page.items) || !page.resumeCursor) {
    throw new WorkLogV2Error('快照字段不完整', 409, 'SNAPSHOT_INVALID');
  }
  if (expected) {
    if (page.snapshotId !== expected.snapshotId || page.watermark !== expected.watermark
      || page.manifestDigest !== expected.manifestDigest || page.epoch !== expected.epoch
      || page.authzVersion !== expected.authzVersion) {
      throw new WorkLogV2Error('快照续页不属于同一一致性视图', 409, 'SNAPSHOT_INVALID');
    }
  }
}

function validateSnapshotItems(items: WorkLogV2SnapshotItem[], totalCount: number): void {
  if (items.length !== totalCount) throw new WorkLogV2Error('快照条目数与总数不一致', 409, 'SNAPSHOT_INVALID');
  const ids = new Set<string>();
  for (const [index, item] of items.entries()) {
    if (item.objectType !== 'work_log' || !item.objectId || ids.has(item.objectId)) {
      throw new WorkLogV2Error('快照存在重复或无稳定 ID 的对象', 409, 'SNAPSHOT_INVALID');
    }
    ids.add(item.objectId);
    if (!Number.isSafeInteger(item.revision) || item.revision < 1 || !Number.isSafeInteger(item.lastSeq)) {
      throw new WorkLogV2Error('快照对象版本无效', 409, 'SNAPSHOT_INVALID');
    }
    const payload = item.payload;
    if (!payload || payload.logId !== item.objectId || payload.audience !== 'personal'
      || payload.revision !== item.revision || Boolean(payload.deleted) !== item.deleted) {
      throw new WorkLogV2Error('快照对象内容与元数据不一致', 409, 'SNAPSHOT_INVALID');
    }
    if (item.deleted && payload.content !== null) {
      throw new WorkLogV2Error('已删对象不得携带正文', 409, 'SNAPSHOT_INVALID');
    }
    if (!item.deleted && typeof payload.content !== 'string') {
      throw new WorkLogV2Error('快照对象缺少有效正文', 409, 'SNAPSHOT_INVALID');
    }
    void index;
  }
}

async function fetchCompleteSnapshot(
  profile: { profileId: string; workspaceId: string; serverInstanceId: string },
  now: Date
): Promise<{ first: WorkLogV2SnapshotPage; items: WorkLogV2SnapshotItem[] }> {
  const pages: WorkLogV2SnapshotPage[] = [];
  let snapshotId = '';
  let pageToken = '';
  let first: WorkLogV2SnapshotPage | undefined;
  for (let index = 0; index < 1000; index += 1) {
    const query = pageToken
      ? `purpose=sync&snapshotId=${encodeURIComponent(snapshotId)}&pageToken=${encodeURIComponent(pageToken)}&pageSize=50`
      : 'purpose=sync&pageSize=50';
    const raw = await workLogV2Request<WorkLogV2SnapshotPage>(profile.profileId, {
      method: 'GET', path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/snapshot?${query}`
    });
    validateSnapshotPage(raw, profile, first ? {
      snapshotId: first.snapshotId, watermark: first.watermark, manifestDigest: first.manifestDigest,
      epoch: first.epoch, authzVersion: first.authzVersion
    } : undefined);
    if (!first) {
      first = raw;
      snapshotId = raw.snapshotId;
    }
    if (raw.resumeCursor !== first.resumeCursor) {
      throw new WorkLogV2Error('快照续页改变了原始游标', 409, 'SNAPSHOT_INVALID');
    }
    pages.push(raw);
    pageToken = raw.nextPageToken ?? '';
    if (!pageToken) break;
  }
  if (!first) throw new WorkLogV2Error('快照没有页面', 409, 'SNAPSHOT_INVALID');
  const items = pages.flatMap((page) => page.items);
  validateSnapshotItems(items, first.totalCount);
  // 服务端 verify：清单摘要、总数与原快照水位一致才启用。
  const verified = await workLogV2Request<{
    valid?: boolean; snapshotId?: string; watermark?: number; manifestDigest?: string; totalCount?: number;
  }>(profile.profileId, {
    method: 'GET', path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/snapshot/${encodeURIComponent(first.snapshotId)}/verify`
  });
  if (verified.valid !== true || verified.snapshotId !== first.snapshotId
    || Number(verified.watermark) !== first.watermark || verified.manifestDigest !== first.manifestDigest
    || Number(verified.totalCount) !== first.totalCount) {
    throw new WorkLogV2Error('中央快照校验未通过，拒绝启用', 409, 'SNAPSHOT_VERIFY_FAILED');
  }
  void now;
  return { first, items };
}

function applySnapshotV2(
  db: DatabaseSync,
  key: Buffer,
  profile: { profileId: string; workspaceId: string; memberUuid: string },
  credential: { tokenExpiresAt?: string },
  first: WorkLogV2SnapshotPage,
  items: WorkLogV2SnapshotItem[],
  now: Date
): string {
  const nowIso = now.toISOString();
  let digest = '';
  writeLogLocalTransaction(db, () => {
    db.prepare('DELETE FROM log_sync_stage_v2 WHERE profile_id=?').run(profile.profileId);
    const insertStage = db.prepare(`INSERT INTO log_sync_stage_v2(
      profile_id, snapshot_id, object_id, portable_case_id, log_date, revision, deleted,
      last_seq, ordinal, payload_ciphertext, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    for (const [ordinal, item] of items.entries()) {
      insertStage.run(
        profile.profileId, first.snapshotId, item.objectId,
        item.payload.portableCaseId ?? item.payload.portableCaseId,
        item.payload.logDate, item.revision, item.deleted ? 1 : 0, item.lastSeq, ordinal,
        encryptV2Field(key, JSON.stringify(item.payload)), nowIso
      );
    }
    // 原子切换：先清空旧投影，再从已完整校验的暂存区一次写入。
    db.prepare('DELETE FROM log_projection_v2 WHERE profile_id=?').run(profile.profileId);
    db.prepare(`INSERT INTO log_projection_v2(
      profile_id, log_id, portable_case_id, log_date, revision, deleted, last_seq,
      payload_ciphertext, snapshot_id, updated_at
    )
    SELECT profile_id, object_id, portable_case_id, log_date, revision, deleted, last_seq,
      payload_ciphertext, snapshot_id, updated_at
    FROM log_sync_stage_v2 WHERE profile_id=? AND snapshot_id=?
    `).run(profile.profileId, first.snapshotId);
    db.prepare('DELETE FROM log_sync_stage_v2 WHERE profile_id=?').run(profile.profileId);
    const authority = db.prepare(`INSERT INTO log_authority_v2(profile_id, log_id, portable_case_id, authority, updated_at)
      VALUES (?,?,?,'personal_sync',?)
      ON CONFLICT(profile_id, log_id) DO UPDATE SET portable_case_id=excluded.portable_case_id,
        authority='personal_sync', updated_at=excluded.updated_at`);
    const caseAuthority = db.prepare(`INSERT INTO case_log_authority_v2(profile_id, portable_case_id, authority, updated_at)
      VALUES (?,?,'personal_sync',?)
      ON CONFLICT(profile_id, portable_case_id) DO UPDATE SET authority='personal_sync', updated_at=excluded.updated_at`);
    for (const item of items) {
      authority.run(profile.profileId, item.objectId, item.payload.portableCaseId ?? null, nowIso);
      if (item.payload.portableCaseId) caseAuthority.run(profile.profileId, item.payload.portableCaseId, nowIso);
    }
    digest = computeProjectionDigestV2(db, key, profile.profileId);
    db.prepare(`INSERT INTO log_sync_v2(
      profile_id, scope, epoch, authz_version, active_snapshot_id, applied_cursor,
      snapshot_watermark, ack_watermark, projection_digest, last_synced_at, last_authorized_at,
      read_until, credential_expires_at, clock_high_water, degraded, locked, message, updated_at
    ) VALUES (?, 'personal', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 0, 0, NULL, ?)
    ON CONFLICT(profile_id) DO UPDATE SET
      epoch=excluded.epoch, authz_version=excluded.authz_version, active_snapshot_id=excluded.active_snapshot_id,
      applied_cursor=excluded.applied_cursor, snapshot_watermark=excluded.snapshot_watermark,
      projection_digest=excluded.projection_digest, last_synced_at=excluded.last_synced_at,
      last_authorized_at=excluded.last_authorized_at, read_until=excluded.read_until,
      credential_expires_at=excluded.credential_expires_at,
      clock_high_water=MAX(log_sync_v2.clock_high_water, excluded.clock_high_water),
      degraded=0, locked=0, message=NULL, updated_at=excluded.updated_at`)
      .run(
        profile.profileId, first.epoch, first.authzVersion, first.snapshotId, first.resumeCursor,
        first.watermark, digest, nowIso, nowIso, computeReadUntil(now, credential.tokenExpiresAt),
        credential.tokenExpiresAt ?? null, now.getTime(), nowIso
      );
  });
  return digest;
}

interface EventEnvelopeLike {
  seq: number; eventId: string; transactionId: string; transactionIndex: number; transactionCount: number;
  transactionLastSeq?: number; visibleTransactionIndex?: number; visibleTransactionCount?: number;
  visibleTransactionFirstSeq?: number; visibleTransactionLastSeq?: number; visibleTransactionComplete?: boolean;
  operationId: string; objectType: string; objectId: string; previousRevision: number | null;
  newRevision: number | null; action: string; actorMemberUuid: string; committedAt: string;
  payload: Record<string, unknown>;
}

function assertEventPageShape(page: WorkLogV2EventPage): void {
  const events = page.events as unknown as EventEnvelopeLike[];
  if (!Array.isArray(events)) throw new WorkLogV2Error('增量页面缺少事件数组', 409, 'EVENT_PAGE_INVALID');
  let previousSeq = 0;
  const groups = new Map<string, EventEnvelopeLike[]>();
  const closed = new Set<string>();
  for (const [index, event] of events.entries()) {
    if (!Number.isSafeInteger(event.seq) || event.seq <= previousSeq) {
      throw new WorkLogV2Error('事件乱序或游标倒退，停止同步', 409, 'EVENT_SEQUENCE_INVALID');
    }
    if (!Number.isSafeInteger(event.transactionCount) || event.transactionCount < 1
      || !Number.isSafeInteger(event.transactionIndex) || event.transactionIndex < 1
      || event.transactionIndex > event.transactionCount) {
      throw new WorkLogV2Error('中央事务序号无效，游标停止推进', 409, 'EVENT_TRANSACTION_INVALID');
    }
    previousSeq = event.seq;
    if (!groups.has(event.transactionId)) {
      if (closed.has(event.transactionId)) throw new WorkLogV2Error('同一中央事务的事件不连续', 409, 'EVENT_TRANSACTION_INVALID');
      groups.set(event.transactionId, []);
    }
    groups.get(event.transactionId)!.push(event);
    const next = events[index + 1];
    if (!next || next.transactionId !== event.transactionId) closed.add(event.transactionId);
  }
  for (const group of groups.values()) {
    const globalCount = group[0]!.transactionCount;
    const indexes = new Set(group.map((event) => event.transactionIndex));
    if (group.some((event) => event.transactionCount !== globalCount) || indexes.size !== group.length) {
      throw new WorkLogV2Error('同一中央事务的全局序号不一致', 409, 'EVENT_TRANSACTION_INVALID');
    }
    const declared = group.map((event) => event.visibleTransactionCount);
    if (declared.some((count) => count === undefined)) {
      throw new WorkLogV2Error('V2 事件缺少可见事务边界', 409, 'EVENT_TRANSACTION_INVALID');
    }
    if (declared.some((count) => count !== declared[0]) || group.length !== declared[0]) {
      throw new WorkLogV2Error('同一中央事务的可见事件不完整', 409, 'EVENT_TRANSACTION_INVALID');
    }
    // P1-1：同事务尾部可能有隐藏事件，transactionLastSeq 是全局事务末序号，可大于可见子集末序号。
    const firstTransactionLastSeq = group[0]!.transactionLastSeq;
    if (firstTransactionLastSeq === undefined
      || group.some((event) => event.transactionLastSeq !== firstTransactionLastSeq)
      || firstTransactionLastSeq < group.at(-1)!.seq) {
      throw new WorkLogV2Error('中央事务末序号不一致或早于可见事件，游标停止推进', 409, 'EVENT_TRANSACTION_INVALID');
    }
    const complete = group.every((event, index) => event.visibleTransactionComplete === true
      && event.visibleTransactionIndex === index + 1
      && event.visibleTransactionFirstSeq === group[0]!.seq
      && event.visibleTransactionLastSeq === group.at(-1)!.seq
      && event.transactionLastSeq! >= event.visibleTransactionLastSeq!);
    if (!complete) throw new WorkLogV2Error('中央可见事务边界不完整，游标停止推进', 409, 'EVENT_TRANSACTION_INVALID');
  }
}

async function ackIfPossible(profileId: string, workspaceId: string, cursor: string, projectionDigest: string): Promise<number | null> {
  const ack = await workLogV2Request<{ acknowledged?: boolean; watermark?: number; cursor?: string }>(profileId, {
    method: 'POST', path: `/v2/workspaces/${encodeURIComponent(workspaceId)}/sync/ack`,
    body: { protocolVersion: 2, cursor, projectionDigest }
  });
  if (ack.acknowledged !== true || !Number.isSafeInteger(Number(ack.watermark))) return null;
  return Number(ack.watermark);
}

export async function syncWorkLogProfileV2(
  db: DatabaseSync,
  profileId: string,
  options: { now?: Date; ack?: boolean } = {}
): Promise<{
  applied: number; rebuilt: boolean; snapshotId?: string; cursor: string; watermark: number;
  acked: boolean; status: WorkLogProfileStatus;
}> {
  ensureLogLocalSchemaV2(db);
  const profile = getProfilePublicV2(db, profileId);
  if (!profile) throw new WorkLogV2Error('未找到本机同步分区', 404, 'PROFILE_NOT_FOUND');
  if (!profile.featureFlags.personalSync) {
    throw new WorkLogV2Error('该工作区个人日志同步开关未开启', 403, 'FEATURE_DISABLED');
  }
  const credential = getProfileCredential(profileId);
  const now = options.now ?? new Date();
  if (!assertAndAdvanceClockV2(db, profileId, now.getTime())) {
    throw new WorkLogV2Error('检测到时钟回拨，已锁定旧数据', 409, 'CLOCK_ROLLBACK');
  }

  let rebuilt = false;
  let snapshotId: string | undefined;
  let applied = 0;
  let acked = false;

  const doSnapshot = async () => {
    const { first, items } = await fetchCompleteSnapshot(profile, now);
    const digest = applySnapshotV2(db, credential.key, profile, credential, first, items, now);
    snapshotId = first.snapshotId;
    applied += items.length;
    rebuilt = true;
    if (options.ack !== false) {
      try {
        const ackWatermark = await ackIfPossible(profileId, profile.workspaceId, first.resumeCursor, digest);
        if (ackWatermark !== null) {
          acked = true;
          upsertSyncStateV2(db, { profileId, ackWatermark });
        }
      } catch (error) {
        if (error instanceof RemoteCollabError && [401, 403, 410].includes(error.statusCode)) throw error;
      }
    }
  };

  try {
    const initialState = getSyncStateV2(db, profileId);
    if (!initialState?.applied_cursor || !initialState.active_snapshot_id) {
      await doSnapshot();
    }
    // 拉取游标之后的增量（首快照后立即补齐分页间新增）。
    let cursor = getSyncStateV2(db, profileId)!.applied_cursor!;
    for (let pageNumber = 0; pageNumber < 1000; pageNumber += 1) {
      const state = getSyncStateV2(db, profileId)!;
      const page = await workLogV2Request<WorkLogV2EventPage>(profileId, {
        method: 'GET',
        path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/events?after=${encodeURIComponent(cursor)}&limit=200`
      });
      if (page.workspaceId !== profile.workspaceId || page.serverInstanceId !== profile.serverInstanceId
        || page.protocolVersion !== 2) {
        throw new WorkLogV2Error('增量页面不属于当前工作区、服务实例或协议', 409, 'EVENT_PAGE_INVALID');
      }
      if (Number(page.epoch) !== Number(state.epoch) || Number(page.authzVersion) !== Number(state.authz_version)) {
        throw new WorkLogV2Error('中央代次或授权版本已变化，必须重建快照', 409, 'EPOCH_CHANGED');
      }
      if (page.fromCursor !== cursor) {
        throw new WorkLogV2Error('增量页面与本机游标不匹配', 409, 'CURSOR_MISMATCH');
      }
      if (!page.nextCursor || !Number.isSafeInteger(page.scannedThrough) || typeof page.hasMore !== 'boolean') {
        throw new WorkLogV2Error('增量页面游标字段不完整', 409, 'EVENT_PAGE_INVALID');
      }
      if (page.scannedThrough < cursorAfterSeq(state.applied_cursor)) {
        throw new WorkLogV2Error('增量游标倒退', 409, 'CURSOR_ROLLBACK');
      }
      if (page.hasMore && page.scannedThrough <= cursorAfterSeq(state.applied_cursor)) {
        throw new WorkLogV2Error('中央增量页声明 hasMore=true 但扫描水位未推进，停止同步以避免空转', 409, 'EVENT_PAGE_NO_PROGRESS');
      }
      assertEventPageShape(page);
      const pageEvents = page.events as unknown as EventEnvelopeLike[];
      let digestAfter = '';
      let newlyApplied = 0;
      writeLogLocalTransaction(db, () => {
        const current = getSyncStateV2(db, profileId)!;
        if (current.applied_cursor !== page.fromCursor || current.active_snapshot_id !== state.active_snapshot_id) {
          throw new WorkLogV2Error('本机游标在同步期间发生变化', 409, 'CURSOR_CONFLICT');
        }
        const insertEvent = db.prepare(`INSERT INTO log_sync_events_v2(
          profile_id, snapshot_id, event_id, seq, transaction_id, transaction_index,
          transaction_count, digest, created_at
        ) VALUES (?,?,?,?,?,?,?,?,?)`);
        const selectEvent = db.prepare('SELECT digest FROM log_sync_events_v2 WHERE profile_id=? AND snapshot_id=? AND event_id=?');
        const selectProjection = db.prepare('SELECT * FROM log_projection_v2 WHERE profile_id=? AND log_id=?');
        const upsertProjection = db.prepare(`INSERT INTO log_projection_v2(
          profile_id, log_id, portable_case_id, log_date, revision, deleted, last_seq,
          payload_ciphertext, snapshot_id, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(profile_id, log_id) DO UPDATE SET
          portable_case_id=excluded.portable_case_id, log_date=excluded.log_date,
          revision=excluded.revision, deleted=excluded.deleted, last_seq=excluded.last_seq,
          payload_ciphertext=excluded.payload_ciphertext, snapshot_id=excluded.snapshot_id,
          updated_at=excluded.updated_at`);
        const authority = db.prepare(`INSERT INTO log_authority_v2(profile_id, log_id, portable_case_id, authority, updated_at)
          VALUES (?,?,?,'personal_sync',?)
          ON CONFLICT(profile_id, log_id) DO UPDATE SET portable_case_id=excluded.portable_case_id,
            authority='personal_sync', updated_at=excluded.updated_at`);
        const caseAuthority = db.prepare(`INSERT INTO case_log_authority_v2(profile_id, portable_case_id, authority, updated_at)
          VALUES (?,?,'personal_sync',?)
          ON CONFLICT(profile_id, portable_case_id) DO UPDATE SET authority='personal_sync', updated_at=excluded.updated_at`);
        const nowIso = now.toISOString();
        for (const event of pageEvents) {
          if (event.objectType !== 'work_log') {
            throw new WorkLogV2Error('未知事件类型，游标停止推进', 409, 'UNKNOWN_EVENT_TYPE');
          }
          const digest = digestCollabContent(event);
          const existingEvent = selectEvent.get(profileId, state.active_snapshot_id, event.eventId) as { digest: string } | undefined;
          if (existingEvent) {
            if (existingEvent.digest !== digest) {
              throw new WorkLogV2Error('同一事件 ID 的内容不同，停止同步', 409, 'EVENT_DIGEST_CONFLICT');
            }
            continue;
          }
          const payload = event.payload;
          const revision = Number(event.newRevision);
          if (!Number.isSafeInteger(revision) || revision < 1 || event.payload.logId !== event.objectId) {
            throw new WorkLogV2Error('日志事件缺少有效版本或对象 ID', 409, 'EVENT_PAYLOAD_INVALID');
          }
          if (payload.audience !== 'personal' || Number(payload.revision) !== revision) {
            throw new WorkLogV2Error('日志事件策略或版本不一致', 409, 'EVENT_PAYLOAD_INVALID');
          }
          const deleted = event.action === 'deleted';
          if (Boolean(payload.deleted) !== deleted) {
            throw new WorkLogV2Error('日志删除标记与事件动作不一致', 409, 'EVENT_PAYLOAD_INVALID');
          }
          if (deleted && payload.content !== null) {
            throw new WorkLogV2Error('删除事件不得携带正文', 409, 'EVENT_PAYLOAD_INVALID');
          }
          const existing = selectProjection.get(profileId, event.objectId) as ProjectionRowV2 | undefined;
          if (!existing) {
            if (event.previousRevision !== null || revision !== 1) {
              throw new WorkLogV2Error('日志缺少前序版本，必须重建授权快照', 409, 'REVISION_CHAIN_BROKEN');
            }
          } else if (Number(existing.revision) !== Number(event.previousRevision) || revision !== Number(event.previousRevision) + 1) {
            throw new WorkLogV2Error('日志版本链不连续，停止同步', 409, 'REVISION_CHAIN_BROKEN');
          }
          insertEvent.run(profileId, state.active_snapshot_id, event.eventId, event.seq,
            event.transactionId, event.transactionIndex, event.transactionCount, digest, nowIso);
          newlyApplied += 1;
          const portableCaseId = typeof payload.portableCaseId === 'string' ? payload.portableCaseId : null;
          upsertProjection.run(
            profileId, event.objectId, portableCaseId, String(payload.logDate ?? ''), revision,
            deleted ? 1 : 0, event.seq, encryptV2Field(credential.key, JSON.stringify(payload)),
            state.active_snapshot_id, nowIso
          );
          authority.run(profileId, event.objectId, portableCaseId, nowIso);
          if (portableCaseId) caseAuthority.run(profileId, portableCaseId, nowIso);
        }
        digestAfter = computeProjectionDigestV2(db, credential.key, profileId);
        db.prepare(`UPDATE log_sync_v2 SET
          applied_cursor=?, snapshot_watermark=MAX(snapshot_watermark, ?), projection_digest=?,
          last_synced_at=?, last_authorized_at=?, read_until=?, credential_expires_at=?,
          degraded=0, locked=0, message=NULL, updated_at=?
          WHERE profile_id=?`).run(
          page.nextCursor, page.watermark, digestAfter, nowIso, nowIso,
          computeReadUntil(now, credential.tokenExpiresAt), credential.tokenExpiresAt ?? null,
          nowIso, profileId
        );
      });
      applied += newlyApplied;
      cursor = page.nextCursor;
      if (options.ack !== false) {
        try {
          const ackWatermark = await ackIfPossible(profileId, profile.workspaceId, cursor, digestAfter);
          if (ackWatermark !== null) {
            acked = true;
            upsertSyncStateV2(db, { profileId, ackWatermark });
          }
        } catch (error) {
          if (error instanceof RemoteCollabError && [401, 403, 410].includes(error.statusCode)) throw error;
        }
      }
      if (!page.hasMore) break;
    }
    return {
      applied, rebuilt, ...(snapshotId ? { snapshotId } : {}),
      cursor: getSyncStateV2(db, profileId)!.applied_cursor ?? '',
      watermark: Number(getSyncStateV2(db, profileId)!.snapshot_watermark),
      acked,
      status: getWorkLogProfileStatusV2(db, profileId, now)
    };
  } catch (error) {
    if (error instanceof RemoteCollabError) {
      if (error.statusCode === 410) {
        // 先锁住旧内容并令旧游标失效，再重建授权快照。
        lockAndClearCursorV2(db, profileId, `AUTH_INVALIDATED:${error.code}`);
        try {
          rebuilt = false;
          applied = 0;
          snapshotId = undefined;
          await doSnapshot();
          return {
            applied, rebuilt: true, ...(snapshotId ? { snapshotId } : {}),
            cursor: getSyncStateV2(db, profileId)!.applied_cursor ?? '',
            watermark: Number(getSyncStateV2(db, profileId)!.snapshot_watermark),
            acked, status: getWorkLogProfileStatusV2(db, profileId, now)
          };
        } catch (rebuildError) {
          if (rebuildError instanceof RemoteCollabError && [401, 403].includes(rebuildError.statusCode)) {
            lockAndClearCursorV2(db, profileId, `AUTH_INVALIDATED:${rebuildError.code}`);
          } else if (rebuildError instanceof RemoteCollabError && rebuildError.code === 'FEATURE_DISABLED') {
            markSyncDegradedV2(db, profileId, 'FEATURE_DISABLED', true);
          } else {
            markSyncDegradedV2(db, profileId, rebuildError instanceof Error ? rebuildError.message : String(rebuildError), true);
          }
          throw rebuildError;
        }
      }
      if (error.statusCode === 401 || error.statusCode === 403) {
        lockAndClearCursorV2(db, profileId, `AUTH_INVALIDATED:${error.code}`);
        if (error.code === 'FEATURE_DISABLED') markSyncDegradedV2(db, profileId, 'FEATURE_DISABLED', true);
        throw error;
      }
      // 普通网络故障：保留投影、草稿与游标，在离线可读期限内仍可读。
      markSyncDegradedV2(db, profileId, error.message, false);
      throw error;
    }
    // 本机校验失败（漏版/异内容/乱序等）：游标不推进，标记降级但保留未提交状态。
    markSyncDegradedV2(db, profileId, error instanceof Error ? error.message : String(error), false);
    throw error;
  }
}

function cursorAfterSeq(cursor: string | null): number {
  if (!cursor) return 0;
  try {
    const encoded = cursor.split('.')[0];
    if (!encoded) return 0;
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as { afterSeq?: number };
    return Number(payload.afterSeq ?? 0);
  } catch { return 0; }
}
