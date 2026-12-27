import http from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import {
  digestCollabContent, digestCollabLogVersion, fingerprintWorkLogRequestV2
} from '@litigation/shared';

export interface SimLogVersion {
  revision: number;
  logDate: string;
  content: string | null;
  deleted: boolean;
  clientVisible: boolean;
  eventId: string;
  createdAt: string;
}

export interface SimLog {
  logId: string;
  portableCaseId: string;
  caseName: string;
  caseNumber: string | null;
  logDate: string;
  content: string;
  deleted: boolean;
  clientVisible: boolean;
  revision: number;
  authorMemberUuid: string;
  lastSeq: number;
  versions: SimLogVersion[];
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

interface SimOperation {
  operationId: string;
  fingerprint: string;
  status: 'committed' | 'rejected' | 'unknown' | 'processing';
  receipt?: Record<string, unknown>;
  result?: unknown;
  errorCode?: string;
  request: Record<string, unknown>;
  targetType: string;
  targetId: string;
}

interface SimConfirmation {
  confirmationId: string;
  memberUuid: string;
  deviceId: string;
  action: string;
  targetOperationId: string;
  logId: string;
  expectedRevision: number;
  sourceRevision: number | null;
  sourceDigest: string | null;
  expiresAtMs: number;
  consumedAtMs: number | null;
}

interface SimSnapshot {
  snapshotId: string;
  memberUuid: string;
  deviceId: string;
  epoch: number;
  authzVersion: number;
  watermark: number;
  purpose: string;
  scope: Record<string, unknown>;
  manifest: Array<Record<string, unknown>>;
  manifestDigest: string;
  resumeCursor: string;
  expiresAtMs: number;
}

export interface SimRequestRecord {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: http.IncomingHttpHeaders;
  body: any;
}

export interface SimCentralOptions {
  serverInstanceId?: string;
  workspaceId?: string;
  memberUuid?: string;
  accountRef?: string;
  displayName?: string;
  epoch?: number;
  authzVersion?: number;
  flags?: Record<string, boolean>;
  now?: number;
}

function signedCursor(payload: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHash('sha256').update(encoded).digest('hex').slice(0, 16);
  return `${encoded}.${sig}`;
}

function decodeCursor(cursor: string): Record<string, unknown> | null {
  try {
    const encoded = cursor.split('.')[0];
    if (!encoded) return null;
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch { return null; }
}

export class WorkLogV2Simulator {
  readonly serverInstanceId: string;
  readonly workspaceId: string;
  readonly memberUuid: string;
  readonly accountRef: string;
  readonly displayName: string;
  epoch: number;
  authzVersion: number;
  flags: Record<string, boolean>;
  private server: http.Server | null = null;
  private port = 0;
  readonly requests: SimRequestRecord[] = [];
  private tokens = new Map<string, string>(); // token -> deviceId
  private logs = new Map<string, SimLog>();
  private operations = new Map<string, SimOperation>();
  private confirmations = new Map<string, SimConfirmation>();
  private snapshots = new Map<string, SimSnapshot>();
  private events: Array<Record<string, unknown>> = [];
  private seq = 0;
  readonly acks: Array<{ deviceId: string; cursor: string; projectionDigest: string; watermark: number }> = [];
  dropNextWriteResponse = false;
  dropNextWriteBeforeApply = false;
  ackFailure: 'none' | '410' = 'none';
  eventsFailureOnce410 = false;
  eventsNoProgressOnce = false;
  failSnapshotContinuationOnce = false;
  operationOverride = new Map<string, Record<string, unknown>>();
  nextSnapshotPageErrorOnce = false;
  expireSnapshotOnContinuation = false;
  denyBackupSnapshot = false;
  offline = false;

  constructor(options: SimCentralOptions = {}) {
    this.serverInstanceId = options.serverInstanceId ?? 'sim-server-instance-a';
    this.workspaceId = options.workspaceId ?? `sim-ws-${randomUUID().slice(0, 8)}`;
    this.memberUuid = options.memberUuid ?? randomUUID();
    this.accountRef = options.accountRef ?? `acct_${this.memberUuid.slice(0, 8)}`;
    this.displayName = options.displayName ?? '合成测试律师';
    this.epoch = options.epoch ?? 1;
    this.authzVersion = options.authzVersion ?? 1;
    this.flags = {
      personalSync: true, teamLogs: false, caseChannels: false, importEnabled: false,
      ...(options.flags ?? {})
    };
  }

  addDevice(deviceId: string): string {
    const token = `wlv2_sim_${randomBytes(24).toString('base64url')}`;
    this.tokens.set(token, deviceId);
    return token;
  }

  removeToken(token: string): void {
    this.tokens.delete(token);
  }

  deviceForToken(token: string | undefined): string | null {
    if (!token) return null;
    return this.tokens.get(token) ?? (this.tokens.size === 1 ? [...this.tokens.values()][0]! : null);
  }

  seedLog(input: {
    logId?: string; portableCaseId?: string; caseName?: string; logDate?: string;
    content?: string; clientVisible?: boolean; deleted?: boolean;
  }): SimLog {
    const now = new Date().toISOString();
    const logId = input.logId ?? `log-${randomUUID()}`;
    const revision = input.deleted ? 2 : 1;
    const log: SimLog = {
      logId,
      portableCaseId: input.portableCaseId ?? 'sim-case-jia',
      caseName: input.caseName ?? '合成甲案',
      caseNumber: 'SIM-001',
      logDate: input.logDate ?? '2026-12-24',
      content: input.content ?? `合成正文-${logId}`,
      deleted: input.deleted === true,
      clientVisible: input.clientVisible === true,
      revision,
      authorMemberUuid: this.memberUuid,
      lastSeq: 0,
      versions: [],
      createdAt: now,
      updatedAt: now,
      deletedAt: input.deleted ? now : null
    };
    this.logs.set(logId, log);
    this.seq += 1;
    log.lastSeq = this.seq;
    const eventId = randomUUID();
    log.versions.push({
      revision: 1, logDate: log.logDate, content: log.content, deleted: false,
      clientVisible: log.clientVisible, eventId, createdAt: now
    });
    this.events.push(this.eventFor(log, 1, null, 'created', eventId, this.seq, log.lastSeq));
    if (input.deleted) {
      this.seq += 1;
      log.revision = 2;
      log.lastSeq = this.seq;
      log.deleted = true;
      const deleteEventId = randomUUID();
      log.versions.push({
        revision: 2, logDate: log.logDate, content: null, deleted: true,
        clientVisible: false, eventId: deleteEventId, createdAt: now
      });
      this.events.push(this.eventFor(log, 2, 1, 'deleted', deleteEventId, this.seq, log.lastSeq));
    }
    return log;
  }

  getSeq(): number { return this.seq; }
  getLogs(): SimLog[] { return [...this.logs.values()]; }
  getLog(logId: string): SimLog | undefined { return this.logs.get(logId); }
  getEvents(): Array<Record<string, unknown>> { return this.events; }
  bumpEpoch(): void { this.epoch += 1; }
  expireSnapshot(snapshotId: string): void {
    const snapshot = this.snapshots.get(snapshotId);
    if (snapshot) snapshot.expiresAtMs = Date.now() - 1000;
  }

  private eventFor(
    log: SimLog, revision: number, previousRevision: number | null, action: string,
    eventId: string, seq: number, transactionLastSeq: number
  ): Record<string, unknown> {
    const deleted = action === 'deleted';
    return {
      seq,
      eventId,
      transactionId: `tx-${seq}`,
      transactionIndex: 1,
      transactionCount: 1,
      transactionLastSeq,
      visibleTransactionIndex: 1,
      visibleTransactionCount: 1,
      visibleTransactionFirstSeq: seq,
      visibleTransactionLastSeq: seq,
      visibleTransactionComplete: true,
      operationId: `seed-${seq}`,
      objectType: 'work_log',
      objectId: log.logId,
      previousRevision,
      newRevision: revision,
      action,
      actorMemberUuid: this.memberUuid,
      payload: {
        logId: log.logId, portableCaseId: log.portableCaseId, caseName: log.caseName,
        caseNumber: log.caseNumber, logDate: log.logDate,
        content: deleted ? null : log.content, authorMemberUuid: log.authorMemberUuid,
        revision, deleted, audience: 'personal', clientVisible: deleted ? false : log.clientVisible,
        lastSeq: seq
      },
      committedAt: new Date().toISOString()
    };
  }

  async start(): Promise<string> {
    this.server = http.createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.port = (this.server!.address() as AddressInfo).port;
    return this.url;
  }

  get url(): string { return `http://127.0.0.1:${this.port}`; }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = null;
  }

  private send(res: http.ServerResponse, status: number, body: unknown): void {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
  }

  private error(res: http.ServerResponse, status: number, code: string, message = code, details?: unknown): void {
    this.send(res, status, { error: { code, message, ...(details ? { details } : {}), requestId: randomUUID() } });
  }

  private projectLog(log: SimLog) {
    return {
      objectType: 'work_log', objectId: log.logId, revision: log.revision,
      lastSeq: log.lastSeq, deleted: log.deleted,
      payload: {
        logId: log.logId, portableCaseId: log.portableCaseId, caseName: log.caseName,
        caseNumber: log.caseNumber, logDate: log.logDate,
        content: log.deleted ? null : log.content,
        authorMemberUuid: log.authorMemberUuid, revision: log.revision, deleted: log.deleted,
        audience: 'personal', clientVisible: log.deleted ? false : log.clientVisible,
        lastSeq: log.lastSeq
      }
    };
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    let body: any = {};
    if (chunks.length > 0) {
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = {}; }
    }
    const record: SimRequestRecord = {
      method: req.method || 'GET', path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()), headers: req.headers, body
    };
    this.requests.push(record);
    if (this.offline) {
      req.socket.destroy();
      return;
    }
    const token = typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.slice(7) : undefined;
    const deviceId = this.deviceForToken(token);
    if (!deviceId) {
      this.error(res, 401, 'SESSION_INVALID', '模拟中央：会话无效');
      return;
    }
    const origin = `http://127.0.0.1:${this.port}`;
    const path = url.pathname;
    const method = req.method || 'GET';
    try {
      // whoami
      if (method === 'GET' && path === `/v2/workspaces/${this.workspaceId}/whoami`) {
        this.send(res, 200, {
          workspaceId: this.workspaceId, workspaceName: '合成个人空间', spaceKind: 'personal',
          orgId: 'synthetic', policyMode: 'strict_v2', minProtocol: 2, protocolVersion: 2,
          serverInstanceId: this.serverInstanceId, accountRef: this.accountRef,
          memberUuid: this.memberUuid, displayName: this.displayName, role: 'lawyer',
          bindingKind: 'owner', deviceId, deviceLabel: '合成设备', sessionId: `sim-session-${deviceId}`,
          sessionRevision: 1, sessionExpiresAt: new Date(Date.now() + 12 * 60 * 60_000).toISOString(),
          epoch: this.epoch, authzVersion: this.authzVersion,
          flags: this.flags, featureFlags: this.flags,
          allowedActions: this.flags.personalSync
            ? ['read', 'append', 'edit', 'delete', 'restore', 'history', 'view_deleted',
              'client_export', 'log_backup', 'mark_client', 'audit_read'] : []
        });
        return;
      }
      // snapshot
      if (method === 'GET' && path === `/v2/workspaces/${this.workspaceId}/snapshot`) {
        await this.handleSnapshot(res, url, deviceId);
        return;
      }
      const verifyMatch = path.match(new RegExp(`^/v2/workspaces/${this.workspaceId}/snapshot/([^/]+)/verify$`));
      if (method === 'GET' && verifyMatch) {
        const snapshot = this.snapshots.get(verifyMatch[1]!);
        if (!snapshot) { this.error(res, 404, 'NOT_FOUND'); return; }
        const digest = digestCollabContent(snapshot.manifest);
        this.send(res, 200, {
          valid: digest === snapshot.manifestDigest, snapshotId: snapshot.snapshotId,
          purpose: snapshot.purpose, scope: snapshot.scope, watermark: snapshot.watermark,
          manifestDigest: snapshot.manifestDigest, totalCount: snapshot.manifest.length
        });
        return;
      }
      // events
      if (method === 'GET' && path === `/v2/workspaces/${this.workspaceId}/events`) {
        if (this.eventsNoProgressOnce) {
          this.eventsNoProgressOnce = false;
          const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
          const afterSeq = Number(decodeCursor(query.get('after') ?? '')?.afterSeq ?? 0);
          const cursorFor = (seq: number) => signedCursor({
            kind: 'event_cursor', workspaceId: this.workspaceId, memberUuid: this.memberUuid,
            deviceId, serverInstanceId: this.serverInstanceId,
            epoch: this.epoch, authzVersion: this.authzVersion, afterSeq: seq, protocolVersion: 2
          });
          this.send(res, 200, {
            workspaceId: this.workspaceId, serverInstanceId: this.serverInstanceId, protocolVersion: 2,
            epoch: this.epoch, authzVersion: this.authzVersion,
            fromCursor: query.get('after'), nextCursor: cursorFor(afterSeq),
            scannedThrough: afterSeq, watermark: this.seq, hasMore: true,
            validUntil: new Date(Date.now() + 12 * 60 * 60_000).toISOString(), events: []
          });
          return;
        }
        if (this.eventsFailureOnce410) {
          this.eventsFailureOnce410 = false;
          this.error(res, 410, 'CURSOR_EXPIRED', '模拟游标失效');
          return;
        }
        this.handleEvents(res, url, deviceId);
        return;
      }
      // ack
      if (method === 'POST' && path === `/v2/workspaces/${this.workspaceId}/sync/ack`) {
        if (this.ackFailure === '410') { this.ackFailure = 'none'; this.error(res, 410, 'CURSOR_EXPIRED'); return; }
        const cursor = decodeCursor(String(body.cursor || ''));
        if (!cursor || cursor.deviceId !== deviceId || cursor.memberUuid !== this.memberUuid) {
          this.error(res, 410, 'CURSOR_EXPIRED'); return;
        }
        const watermark = Number(cursor.afterSeq ?? 0);
        this.acks.push({ deviceId, cursor: String(body.cursor), projectionDigest: String(body.projectionDigest), watermark });
        this.send(res, 200, {
          acknowledged: true, workspaceId: this.workspaceId, deviceId,
          watermark, cursor: body.cursor, ackedAt: new Date().toISOString()
        });
        return;
      }
      // logs create
      if (method === 'POST' && path === `/v2/workspaces/${this.workspaceId}/logs`) {
        await this.handleCreate(res, req, record, body, deviceId, origin);
        return;
      }
      // confirmations
      if (method === 'POST' && path === `/v2/workspaces/${this.workspaceId}/confirmations`) {
        this.handleConfirmation(res, body, deviceId, record);
        return;
      }
      const logMatch = path.match(new RegExp(`^/v2/workspaces/${this.workspaceId}/logs/([^/]+)(?:/(delete|restore|versions|restore-preview))?$`));
      if (logMatch) {
        const logId = decodeURIComponent(logMatch[1]!);
        const sub = logMatch[2];
        if (method === 'GET' && !sub) { this.handleGetLog(res, logId); return; }
        if (method === 'PATCH' && !sub) { this.handlePatch(res, record, body, logId, deviceId, origin); return; }
        if (method === 'POST' && sub === 'delete') { this.handleDelete(res, record, body, logId, deviceId, origin); return; }
        if (method === 'POST' && sub === 'restore') { this.handleRestore(res, record, body, logId, deviceId, origin); return; }
        if (method === 'POST' && sub === 'restore-preview') { this.handleRestorePreview(res, body, logId); return; }
        if (method === 'GET' && sub === 'versions') { this.handleVersions(res, url, logId); return; }
      }
      const opMatch = path.match(new RegExp(`^/v2/workspaces/${this.workspaceId}/operations/([^/]+)$`));
      if (method === 'GET' && opMatch) {
        const operationId = decodeURIComponent(opMatch[1]!);
        const override = this.operationOverride.get(operationId);
        if (override) { this.send(res, 200, override); return; }
        const operation = this.operations.get(operationId);
        if (!operation) {
          this.send(res, 200, {
            status: 'not_found', operationId, authoritative: true, ledger: 'complete',
            protocolVersion: 2, memberUuid: this.memberUuid,
            epoch: this.epoch, authzVersion: this.authzVersion, serverInstanceId: this.serverInstanceId
          });
          return;
        }
        if (operation.status === 'committed' && operation.receipt) {
          this.send(res, 200, { status: 'committed', operationId, receipt: operation.receipt });
          return;
        }
        if (operation.status === 'rejected') {
          this.send(res, 200, { status: 'rejected', operationId, code: operation.errorCode });
          return;
        }
        this.send(res, 200, { status: operation.status, operationId, reason: operation.errorCode ?? 'RECONCILIATION_REQUIRED', reconciliationRequired: true });
        return;
      }
      this.error(res, 404, 'NOT_FOUND', `模拟中央未实现 ${method} ${path}`);
    } catch (error) {
      this.error(res, 500, 'INTERNAL_ERROR', error instanceof Error ? error.message : String(error));
    }
  }

  private async handleSnapshot(res: http.ServerResponse, url: URL, deviceId: string): Promise<void> {
    const purpose = (url.searchParams.get('purpose') || 'sync') as 'sync' | 'client_report' | 'log_backup';
    if (!['sync', 'client_report', 'log_backup'].includes(purpose)) {
      this.error(res, 400, 'EXPORT_SCOPE_INVALID', '模拟中央未知快照用途');
      return;
    }
    const snapshotRow0 = url.searchParams.get('snapshotId') ? this.snapshots.get(url.searchParams.get('snapshotId')!) : undefined;
    if (purpose !== 'sync' && !url.searchParams.get('portableCaseId') && !snapshotRow0) {
      this.error(res, 400, 'EXPORT_SCOPE_INVALID', '模拟中央导出快照需要 portableCaseId');
      return;
    }
    const pageSize = Math.max(1, Math.min(100, Number(url.searchParams.get('pageSize') || 50)));
    const snapshotId = url.searchParams.get('snapshotId');
    const pageToken = url.searchParams.get('pageToken');
    if ((snapshotId && !pageToken) || (!snapshotId && pageToken)) {
      this.error(res, 400, 'VALIDATION_ERROR', 'snapshotId and pageToken are required together.');
      return;
    }
    if (snapshotId && pageToken) {
      if (this.nextSnapshotPageErrorOnce) {
        this.nextSnapshotPageErrorOnce = false;
        this.error(res, 503, 'DURABILITY_NOT_READY', '模拟分页失败');
        return;
      }
      const snapshot = this.snapshots.get(snapshotId);
      if (!snapshot) { this.error(res, 404, 'NOT_FOUND'); return; }
      if (this.expireSnapshotOnContinuation) {
        this.expireSnapshotOnContinuation = false;
        snapshot.expiresAtMs = Date.now() - 1000;
      }
      const token = decodeCursor(pageToken);
      if (!token || token.snapshotId !== snapshotId || token.deviceId !== deviceId) {
        this.error(res, 410, 'SNAPSHOT_EXPIRED', '模拟快照续页令牌无效');
        return;
      }
      if (snapshot.expiresAtMs <= Date.now() || snapshot.epoch !== this.epoch
        || snapshot.authzVersion !== this.authzVersion) {
        this.error(res, 410, 'SNAPSHOT_EXPIRED', '模拟快照过期');
        return;
      }
      const offset = Number(token.offset ?? 0);
      const items = snapshot.manifest.slice(offset, offset + pageSize);
      const nextOffset = offset + items.length;
      this.send(res, 200, {
        workspaceId: this.workspaceId, serverInstanceId: this.serverInstanceId, protocolVersion: 2,
        snapshotId: snapshot.snapshotId, purpose: snapshot.purpose, epoch: snapshot.epoch,
        authzVersion: snapshot.authzVersion, watermark: snapshot.watermark,
        manifestDigest: snapshot.manifestDigest, totalCount: snapshot.manifest.length,
        resumeCursor: snapshot.resumeCursor, offset, pageSize, items,
        nextPageToken: nextOffset < snapshot.manifest.length
          ? signedCursor({
            kind: 'snapshot_page', protocolVersion: 2, snapshotId, deviceId, offset: nextOffset, pageSize
          }) : null
      });
      return;
    }
    const watermark = this.seq;
    const portableCaseId = url.searchParams.get('portableCaseId') || '';
    let manifest: Array<Record<string, unknown>>;
    if (purpose === 'sync') {
      manifest = [...this.logs.values()].sort((left, right) =>
        left.portableCaseId.localeCompare(right.portableCaseId)
        || left.logDate.localeCompare(right.logDate) || left.logId.localeCompare(right.logId)
      ).filter((log) => log.lastSeq <= watermark).map((log) => this.projectLog(log));
    } else if (purpose === 'client_report') {
      const eligible = [...this.logs.values()].filter((log) =>
        log.portableCaseId === portableCaseId && !log.deleted && log.clientVisible === true
      );
      if (!eligible.length) {
        this.error(res, 403, 'FORBIDDEN', '模拟中央没有可对客日志', { reason: 'CLIENT_VISIBLE_REQUIRED' });
        return;
      }
      manifest = eligible.map((log) => this.projectLog(log));
    } else {
      if (this.denyBackupSnapshot) {
        this.error(res, 403, 'FORBIDDEN', '模拟中央备份权限不足', { reason: 'ACTION_NOT_GRANTED' });
        return;
      }
      const selected = [...this.logs.values()].filter((log) => log.portableCaseId === portableCaseId);
      manifest = selected.map((log) => ({
        ...this.projectLog(log),
        versions: [...log.versions].sort((left, right) => left.revision - right.revision).map((version) => ({
          revision: version.revision, logDate: version.logDate,
          content: version.deleted ? null : version.content, deleted: version.deleted,
          authorMemberUuid: this.memberUuid, operatorMemberUuid: this.memberUuid,
          sourceRevision: null, sourceDigest: null, reason: null, eventId: version.eventId,
          createdAt: version.createdAt,
          ...(version.deleted ? {} : { digest: digestCollabLogVersion(version.logDate, version.content ?? '') })
        }))
      }));
    }
    const digest = digestCollabContent(manifest);
    const newSnapshotId = randomUUID();
    const resumeCursor = signedCursor({
      kind: 'event_cursor', protocolVersion: 2, workspaceId: this.workspaceId,
      memberUuid: this.memberUuid, deviceId, serverInstanceId: this.serverInstanceId,
      epoch: this.epoch, authzVersion: this.authzVersion, afterSeq: watermark
    });
    const snapshot: SimSnapshot = {
      snapshotId: newSnapshotId, memberUuid: this.memberUuid, deviceId,
      epoch: this.epoch, authzVersion: this.authzVersion, watermark,
      purpose,
      scope: purpose === 'sync' ? { kind: 'personal_sync', deviceId } : { kind: purpose, deviceId, portableCaseId },
      manifest, manifestDigest: digest,
      resumeCursor, expiresAtMs: Date.now() + 15 * 60_000
    };
    this.snapshots.set(newSnapshotId, snapshot);
    const items = manifest.slice(0, pageSize);
    this.send(res, 200, {
      workspaceId: this.workspaceId, serverInstanceId: this.serverInstanceId, protocolVersion: 2,
      snapshotId: newSnapshotId, purpose, epoch: this.epoch, authzVersion: this.authzVersion,
      watermark, manifestDigest: digest, totalCount: manifest.length, resumeCursor,
      offset: 0, pageSize, items,
      nextPageToken: items.length < manifest.length
        ? signedCursor({ kind: 'snapshot_page', protocolVersion: 2, snapshotId: newSnapshotId, deviceId, offset: items.length, pageSize })
        : null
    });
  }

  private handleEvents(res: http.ServerResponse, url: URL, deviceId: string): void {
    const after = url.searchParams.get('after') || '';
    const cursor = decodeCursor(after);
    if (!cursor || cursor.deviceId !== deviceId || cursor.workspaceId !== this.workspaceId
      || Number(cursor.epoch) !== this.epoch || Number(cursor.authzVersion) !== this.authzVersion) {
      this.error(res, 410, 'CURSOR_EXPIRED', '模拟游标无效或已换代');
      return;
    }
    let afterSeq = Number(cursor.afterSeq ?? 0);
    const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit') || 200)));
    if (afterSeq > this.seq) { this.error(res, 410, 'CURSOR_EXPIRED'); return; }
    const pending = this.events.filter((event) => Number(event.seq) > afterSeq && Number(event.seq) <= this.seq);
    const events: Array<Record<string, unknown>> = [];
    let scannedThrough = afterSeq;
    for (const event of pending) {
      const payload = event.payload as Record<string, unknown>;
      if (payload.audience !== 'personal') {
        scannedThrough = Number(event.seq);
        continue;
      }
      if (events.length >= limit) break;
      events.push(event);
      scannedThrough = Number(event.seq);
    }
    const nextCursor = signedCursor({
      kind: 'event_cursor', protocolVersion: 2, workspaceId: this.workspaceId,
      memberUuid: this.memberUuid, deviceId, serverInstanceId: this.serverInstanceId,
      epoch: this.epoch, authzVersion: this.authzVersion, afterSeq: scannedThrough
    });
    this.send(res, 200, {
      workspaceId: this.workspaceId, serverInstanceId: this.serverInstanceId, protocolVersion: 2,
      epoch: this.epoch, authzVersion: this.authzVersion, fromCursor: after,
      nextCursor, scannedThrough, watermark: this.seq, hasMore: scannedThrough < this.seq,
      validUntil: new Date(Date.now() + 12 * 60 * 60_000).toISOString(), events
    });
  }

  private fingerprintFor(record: SimRequestRecord, body: Record<string, unknown>, deviceId: string): string {
    return fingerprintWorkLogRequestV2({
      actorMemberUuid: this.memberUuid, workspaceId: this.workspaceId,
      epoch: Number(body.epoch), method: record.method, path: record.path,
      operationId: String(body.operationId), body
    });
  }

  private makeReceipt(
    input: {
      operationId: string; fingerprint: string; objectType: string; objectId: string;
      previousRevision: number | null; newRevision: number; epoch: number; authzVersion: number;
    }
  ): Record<string, unknown> {
    const lastSeq = this.seq;
    return {
      workspaceId: this.workspaceId, memberUuid: this.memberUuid, operationId: input.operationId,
      requestFingerprint: input.fingerprint, epoch: input.epoch, authzVersion: input.authzVersion,
      objectType: input.objectType, objectId: input.objectId, revision: input.newRevision,
      objectVersions: [{
        objectType: input.objectType, objectId: input.objectId,
        previousRevision: input.previousRevision, newRevision: input.newRevision
      }],
      lastSeq, durableWatermark: lastSeq, protectionLevel: 'protected', nonProduction: false,
      committedAt: new Date().toISOString(), state: 'committed', protocolVersion: 2
    };
  }

  private respondWrite(
    res: http.ServerResponse, req: http.IncomingMessage,
    receipt: Record<string, unknown>, result: unknown, replayed: boolean
  ): void {
    if (this.dropNextWriteResponse) {
      this.dropNextWriteResponse = false;
      req.socket.destroy();
      return;
    }
    this.send(res, 200, { receipt, replayed, ...(result === undefined ? {} : { result }) });
  }

  private async handleCreate(
    res: http.ServerResponse, req: http.IncomingMessage, record: SimRequestRecord,
    body: Record<string, unknown>, deviceId: string, origin: string
  ): Promise<void> {
    const operationId = String(body.operationId || '');
    const fingerprint = this.fingerprintFor(record, body, deviceId);
    const existing = this.operations.get(operationId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) { this.error(res, 409, 'IDEMPOTENCY_MISMATCH'); return; }
      if (existing.status === 'committed' && existing.receipt) {
        if (this.dropNextWriteResponse) {
          this.dropNextWriteResponse = false;
          req.socket.destroy();
          return;
        }
        this.send(res, 200, { receipt: existing.receipt, replayed: true, ...(existing.result ? { result: existing.result } : {}) });
        return;
      }
    }
    if (Number(body.epoch) !== this.epoch || Number(body.authzVersion) !== this.authzVersion) {
      const operation: SimOperation = { operationId, fingerprint, status: 'rejected', errorCode: 'EPOCH_MISMATCH', request: body, targetType: 'work_log', targetId: String(body.logId) };
      this.operations.set(operationId, operation);
      this.error(res, 409, Number(body.epoch) !== this.epoch ? 'EPOCH_MISMATCH' : 'AUTHZ_VERSION_MISMATCH');
      return;
    }
    if (!this.flags.personalSync) { this.error(res, 403, 'FEATURE_DISABLED'); return; }
    if (typeof body.content !== 'string' || !body.content.trim()) { this.error(res, 400, 'VALIDATION_ERROR'); return; }
    if (this.dropNextWriteBeforeApply) {
      this.dropNextWriteBeforeApply = false;
      this.operations.delete(operationId);
      req.socket.destroy();
      return;
    }
    const logId = String(body.logId);
    if (this.logs.has(logId)) { this.error(res, 409, 'ALREADY_EXISTS'); return; }
    const now = new Date().toISOString();
    const log: SimLog = {
      logId, portableCaseId: String(body.portableCaseId), caseName: '合成案', caseNumber: 'SIM-001',
      logDate: String(body.logDate), content: String(body.content), deleted: false,
      clientVisible: body.clientVisible === true, revision: 1, authorMemberUuid: this.memberUuid,
      lastSeq: this.seq + 1, versions: [], createdAt: now, updatedAt: now, deletedAt: null
    };
    this.logs.set(logId, log);
    this.seq += 1;
    log.lastSeq = this.seq;
    const eventId = randomUUID();
    const event = {
      seq: this.seq, eventId, transactionId: `tx-${this.seq}`, transactionIndex: 1, transactionCount: 1,
      transactionLastSeq: this.seq, visibleTransactionIndex: 1, visibleTransactionCount: 1,
      visibleTransactionFirstSeq: this.seq, visibleTransactionLastSeq: this.seq,
      visibleTransactionComplete: true, operationId, objectType: 'work_log', objectId: logId,
      previousRevision: null, newRevision: 1, action: 'created', actorMemberUuid: this.memberUuid,
      payload: {
        logId, portableCaseId: log.portableCaseId, caseName: log.caseName, caseNumber: log.caseNumber,
        logDate: log.logDate, content: log.content, authorMemberUuid: this.memberUuid,
        revision: 1, deleted: false, audience: 'personal', clientVisible: log.clientVisible,
        lastSeq: this.seq
      },
      committedAt: now
    };
    this.events.push(event);
    log.versions.push({
      revision: 1, logDate: log.logDate, content: log.content, deleted: false,
      clientVisible: log.clientVisible, eventId, createdAt: now
    });
    const receipt = this.makeReceipt({
      operationId, fingerprint, objectType: 'work_log', objectId: logId,
      previousRevision: null, newRevision: 1, epoch: Number(body.epoch), authzVersion: Number(body.authzVersion)
    });
    const result = { log: { ...log, lastSeq: this.seq } };
    this.operations.set(operationId, {
      operationId, fingerprint, status: 'committed', receipt, result, request: body,
      targetType: 'work_log', targetId: logId
    });
    if (this.dropNextWriteResponse) {
      this.dropNextWriteResponse = false;
      req.socket.destroy();
      return;
    }
    this.send(res, 200, { receipt, replayed: false, result });
  }

  private handlePatch(
    res: http.ServerResponse, record: SimRequestRecord, body: Record<string, unknown>,
    logId: string, deviceId: string, origin: string
  ): void {
    const operationId = String(body.operationId || '');
    const fingerprint = this.fingerprintFor(record, body, deviceId);
    const existing = this.operations.get(operationId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) { this.error(res, 409, 'IDEMPOTENCY_MISMATCH'); return; }
      if (existing.status === 'committed' && existing.receipt) {
        this.send(res, 200, { receipt: existing.receipt, replayed: true, ...(existing.result ? { result: existing.result } : {}) });
        return;
      }
    }
    const log = this.logs.get(logId);
    if (!log) { this.error(res, 404, 'NOT_FOUND'); return; }
    if (Number(body.epoch) !== this.epoch || Number(body.authzVersion) !== this.authzVersion) {
      this.error(res, 409, Number(body.epoch) !== this.epoch ? 'EPOCH_MISMATCH' : 'AUTHZ_VERSION_MISMATCH');
      return;
    }
    if (log.deleted) { this.error(res, 410, 'DELETED'); return; }
    if (Number(body.expectedRevision) !== log.revision) {
      this.error(res, 409, 'REVISION_CONFLICT', '版本冲突', { current: {
        logId, portableCaseId: log.portableCaseId, caseName: log.caseName, caseNumber: log.caseNumber,
        logDate: log.logDate, content: log.content, authorMemberUuid: log.authorMemberUuid,
        revision: log.revision, deleted: log.deleted, audience: 'personal',
        clientVisible: log.clientVisible, lastSeq: log.lastSeq
      } });
      return;
    }
    const nextDate = body.logDate !== undefined ? String(body.logDate) : log.logDate;
    const nextContent = body.content !== undefined ? String(body.content) : log.content;
    const nextVisible = typeof body.clientVisible === 'boolean' ? body.clientVisible : log.clientVisible;
    const changed = nextDate !== log.logDate || nextContent !== log.content || nextVisible !== log.clientVisible;
    let receipt: Record<string, unknown>;
    let result: unknown;
    if (!changed) {
      receipt = this.makeReceipt({
        operationId, fingerprint, objectType: 'work_log', objectId: logId,
        previousRevision: log.revision, newRevision: log.revision,
        epoch: Number(body.epoch), authzVersion: Number(body.authzVersion)
      });
      result = { changed: false, log: { ...log } };
    } else {
      const previous = log.revision;
      log.revision += 1;
      log.logDate = nextDate;
      log.content = nextContent;
      log.clientVisible = nextVisible;
      log.updatedAt = new Date().toISOString();
      this.seq += 1;
      log.lastSeq = this.seq;
      const eventId = randomUUID();
      log.versions.push({
        revision: log.revision, logDate: log.logDate, content: log.content, deleted: false,
        clientVisible: log.clientVisible, eventId, createdAt: log.updatedAt
      });
      this.events.push({
        seq: this.seq, eventId, transactionId: `tx-${this.seq}`, transactionIndex: 1, transactionCount: 1,
        transactionLastSeq: this.seq, visibleTransactionIndex: 1, visibleTransactionCount: 1,
        visibleTransactionFirstSeq: this.seq, visibleTransactionLastSeq: this.seq,
        visibleTransactionComplete: true, operationId, objectType: 'work_log', objectId: logId,
        previousRevision: previous, newRevision: log.revision, action: 'updated',
        actorMemberUuid: this.memberUuid,
        payload: {
          logId, portableCaseId: log.portableCaseId, caseName: log.caseName, caseNumber: log.caseNumber,
          logDate: log.logDate, content: log.content, authorMemberUuid: log.authorMemberUuid,
          revision: log.revision, deleted: false, audience: 'personal', clientVisible: log.clientVisible,
          lastSeq: this.seq
        },
        committedAt: log.updatedAt
      });
      receipt = this.makeReceipt({
        operationId, fingerprint, objectType: 'work_log', objectId: logId,
        previousRevision: previous, newRevision: log.revision,
        epoch: Number(body.epoch), authzVersion: Number(body.authzVersion)
      });
      result = { changed: true, revision: log.revision, log: { ...log } };
    }
    this.operations.set(operationId, {
      operationId, fingerprint, status: 'committed', receipt, result, request: body,
      targetType: 'work_log', targetId: logId
    });
    if (this.dropNextWriteResponse) { this.dropNextWriteResponse = false; res.socket?.destroy(); return; }
    this.send(res, 200, { receipt, replayed: false, result });
  }

  private handleConfirmation(
    res: http.ServerResponse, body: Record<string, unknown>, deviceId: string, record: SimRequestRecord
  ): void {
    const operationId = String(body.operationId || '');
    if (this.operations.get(operationId)) {
      this.error(res, 409, 'IDEMPOTENCY_MISMATCH');
      return;
    }
    const confirmationId = randomUUID();
    const confirmation: SimConfirmation = {
      confirmationId, memberUuid: this.memberUuid, deviceId,
      action: String(body.action), targetOperationId: String(body.targetOperationId),
      logId: String(body.logId), expectedRevision: Number(body.expectedRevision),
      sourceRevision: body.sourceRevision !== undefined && body.sourceRevision !== null ? Number(body.sourceRevision) : null,
      sourceDigest: typeof body.sourceDigest === 'string' ? body.sourceDigest : null,
      expiresAtMs: Date.now() + 5 * 60_000, consumedAtMs: null
    };
    this.confirmations.set(confirmationId, confirmation);
    const fingerprint = this.fingerprintFor(record, body, deviceId);
    const seq = this.seq + 1;
    this.seq = seq;
    const receipt = {
      workspaceId: this.workspaceId, memberUuid: this.memberUuid, operationId,
      requestFingerprint: fingerprint, epoch: Number(body.epoch), authzVersion: Number(body.authzVersion),
      objectType: 'confirmation', objectId: confirmationId, objectVersions: [
        { objectType: 'confirmation', objectId: confirmationId, previousRevision: null, newRevision: null }
      ],
      lastSeq: seq, durableWatermark: seq, protectionLevel: 'protected', nonProduction: false,
      committedAt: new Date().toISOString(), state: 'committed', protocolVersion: 2
    };
    this.operations.set(operationId, {
      operationId, fingerprint, status: 'committed', receipt,
      result: { confirmationId, expiresAt: new Date(confirmation.expiresAtMs).toISOString() },
      request: body, targetType: 'work_log', targetId: confirmation.logId
    });
    this.send(res, 200, {
      receipt, replayed: false,
      result: { confirmationId, expiresAt: new Date(confirmation.expiresAtMs).toISOString() }
    });
  }

  private consumeConfirmation(
    input: { confirmationId: string; action: string; targetOperationId: string; logId: string; expectedRevision: number; sourceRevision?: number | null; sourceDigest?: string | null; deviceId: string }
  ): { ok: true } | { ok: false; status: number; code: string } {
    const confirmation = this.confirmations.get(input.confirmationId);
    if (!confirmation || confirmation.action !== input.action || confirmation.targetOperationId !== input.targetOperationId
      || confirmation.logId !== input.logId || confirmation.memberUuid !== this.memberUuid
      || confirmation.deviceId !== input.deviceId) {
      return { ok: false, status: 403, code: 'CONFIRMATION_INVALID' };
    }
    if (confirmation.consumedAtMs) return { ok: false, status: 409, code: 'CONFIRMATION_CONSUMED' };
    if (confirmation.expiresAtMs <= Date.now()) return { ok: false, status: 410, code: 'CONFIRMATION_INVALID' };
    if (confirmation.expectedRevision !== input.expectedRevision) return { ok: false, status: 409, code: 'CONFIRMATION_STALE' };
    if (input.sourceRevision !== undefined && confirmation.sourceRevision !== input.sourceRevision) {
      return { ok: false, status: 409, code: 'CONFIRMATION_STALE' };
    }
    if (input.sourceDigest !== undefined && confirmation.sourceDigest !== input.sourceDigest) {
      return { ok: false, status: 409, code: 'CONFIRMATION_STALE' };
    }
    confirmation.consumedAtMs = Date.now();
    return { ok: true };
  }

  private handleDelete(
    res: http.ServerResponse, record: SimRequestRecord, body: Record<string, unknown>,
    logId: string, deviceId: string, origin: string
  ): void {
    const operationId = String(body.operationId || '');
    const fingerprint = this.fingerprintFor(record, body, deviceId);
    const existing = this.operations.get(operationId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) { this.error(res, 409, 'IDEMPOTENCY_MISMATCH'); return; }
      if (existing.status === 'committed' && existing.receipt) {
        this.send(res, 200, { receipt: existing.receipt, replayed: true, ...(existing.result ? { result: existing.result } : {}) });
        return;
      }
    }
    const log = this.logs.get(logId);
    if (!log) { this.error(res, 404, 'NOT_FOUND'); return; }
    if (log.deleted) { this.error(res, 410, 'DELETED'); return; }
    if (Number(body.expectedRevision) !== log.revision) { this.error(res, 409, 'REVISION_CONFLICT'); return; }
    const consumed = this.consumeConfirmation({
      confirmationId: String(body.confirmationId), action: 'delete_log', targetOperationId: operationId,
      logId, expectedRevision: Number(body.expectedRevision), deviceId
    });
    if (!consumed.ok) { this.error(res, consumed.status, consumed.code); return; }
    const previous = log.revision;
    log.revision += 1;
    log.deleted = true;
    log.clientVisible = false;
    log.deletedAt = new Date().toISOString();
    log.updatedAt = log.deletedAt;
    this.seq += 1;
    log.lastSeq = this.seq;
    const eventId = randomUUID();
    log.versions.push({
      revision: log.revision, logDate: log.logDate, content: null, deleted: true,
      clientVisible: false, eventId, createdAt: log.updatedAt
    });
    this.events.push({
      seq: this.seq, eventId, transactionId: `tx-${this.seq}`, transactionIndex: 1, transactionCount: 1,
      transactionLastSeq: this.seq, visibleTransactionIndex: 1, visibleTransactionCount: 1,
      visibleTransactionFirstSeq: this.seq, visibleTransactionLastSeq: this.seq,
      visibleTransactionComplete: true, operationId, objectType: 'work_log', objectId: logId,
      previousRevision: previous, newRevision: log.revision, action: 'deleted',
      actorMemberUuid: this.memberUuid,
      payload: {
        logId, portableCaseId: log.portableCaseId, caseName: log.caseName, caseNumber: log.caseNumber,
        logDate: log.logDate, content: null, authorMemberUuid: log.authorMemberUuid,
        revision: log.revision, deleted: true, audience: 'personal', clientVisible: false,
        lastSeq: this.seq
      },
      committedAt: log.updatedAt
    });
    const receipt = this.makeReceipt({
      operationId, fingerprint, objectType: 'work_log', objectId: logId,
      previousRevision: previous, newRevision: log.revision,
      epoch: Number(body.epoch), authzVersion: Number(body.authzVersion)
    });
    const result = { revision: log.revision, log: { ...log, content: null } };
    this.operations.set(operationId, {
      operationId, fingerprint, status: 'committed', receipt, result, request: body,
      targetType: 'work_log', targetId: logId
    });
    if (this.dropNextWriteResponse) { this.dropNextWriteResponse = false; res.socket?.destroy(); return; }
    this.send(res, 200, { receipt, replayed: false, result });
  }

  private handleGetLog(res: http.ServerResponse, logId: string): void {
    const log = this.logs.get(logId);
    if (!log) { this.error(res, 404, 'NOT_FOUND'); return; }
    this.send(res, 200, {
      log: {
        logId: log.logId, portableCaseId: log.portableCaseId, caseName: log.caseName,
        caseNumber: log.caseNumber, logDate: log.logDate,
        content: log.deleted ? null : log.content, authorMemberUuid: log.authorMemberUuid,
        revision: log.revision, deleted: log.deleted, audience: 'personal',
        clientVisible: log.deleted ? false : log.clientVisible, lastSeq: log.lastSeq
      },
      allowedActions: ['read', 'append', 'edit', 'delete', 'restore', 'history', 'view_deleted',
        'client_export', 'log_backup', 'mark_client', 'audit_read']
    });
  }

  private handleRestorePreview(res: http.ServerResponse, body: Record<string, unknown>, logId: string): void {
    const log = this.logs.get(logId);
    if (!log) { this.error(res, 404, 'NOT_FOUND'); return; }
    const source = log.versions.find((version) => version.revision === Number(body.sourceRevision));
    if (!source || source.deleted || source.content === null) { this.error(res, 409, 'REVISION_CONFLICT'); return; }
    if (log.revision !== Number(body.expectedRevision)) { this.error(res, 409, 'REVISION_CONFLICT'); return; }
    const changedFields: string[] = [];
    if (source.logDate !== log.logDate) changedFields.push('date');
    if (source.content !== log.content) changedFields.push('content');
    if (log.deleted) changedFields.push('deleted');
    if (log.clientVisible) changedFields.push('content');
    if (!changedFields.length) { this.error(res, 409, 'VALIDATION_ERROR'); return; }
    this.send(res, 200, {
      preview: {
        previewId: randomUUID(), logId, sourceRevision: source.revision,
        sourceDigest: digestCollabLogVersion(source.logDate, source.content),
        expectedRevision: Number(body.expectedRevision), currentDeleted: log.deleted,
        changedFields: [...new Set(changedFields)], requiresDeletedConfirmation: log.deleted,
        source: { date: source.logDate, content: source.content, revision: source.revision, createdAt: source.createdAt },
        current: { date: log.logDate, content: log.deleted ? '' : log.content, revision: log.revision, deleted: log.deleted },
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString()
      }
    });
  }

  private handleRestore(
    res: http.ServerResponse, record: SimRequestRecord, body: Record<string, unknown>,
    logId: string, deviceId: string, origin: string
  ): void {
    const operationId = String(body.operationId || '');
    const fingerprint = this.fingerprintFor(record, body, deviceId);
    const existing = this.operations.get(operationId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) { this.error(res, 409, 'IDEMPOTENCY_MISMATCH'); return; }
      if (existing.status === 'committed' && existing.receipt) {
        this.send(res, 200, { receipt: existing.receipt, replayed: true, ...(existing.result ? { result: existing.result } : {}) });
        return;
      }
    }
    const log = this.logs.get(logId);
    if (!log) { this.error(res, 404, 'NOT_FOUND'); return; }
    if (Number(body.expectedRevision) !== log.revision) { this.error(res, 409, 'REVISION_CONFLICT', '版本冲突'); return; }
    const source = log.versions.find((version) => version.revision === Number(body.sourceRevision));
    if (!source || source.deleted || source.content === null) { this.error(res, 409, 'REVISION_CONFLICT'); return; }
    if (digestCollabLogVersion(source.logDate, source.content) !== body.sourceDigest) {
      this.error(res, 409, 'REVISION_CONFLICT', '来源摘要不一致');
      return;
    }
    if (log.deleted) {
      if (!body.confirmationId) { this.error(res, 403, 'CONFIRMATION_REQUIRED'); return; }
      const consumed = this.consumeConfirmation({
        confirmationId: String(body.confirmationId), action: 'restore_log', targetOperationId: operationId,
        logId, expectedRevision: Number(body.expectedRevision),
        sourceRevision: Number(body.sourceRevision), sourceDigest: String(body.sourceDigest), deviceId
      });
      if (!consumed.ok) { this.error(res, consumed.status, consumed.code); return; }
    }
    const previous = log.revision;
    log.revision += 1;
    log.logDate = source.logDate;
    log.content = source.content;
    log.deleted = false;
    log.deletedAt = null;
    log.clientVisible = false;
    log.updatedAt = new Date().toISOString();
    this.seq += 1;
    log.lastSeq = this.seq;
    const eventId = randomUUID();
    log.versions.push({
      revision: log.revision, logDate: log.logDate, content: log.content, deleted: false,
      clientVisible: false, eventId, createdAt: log.updatedAt
    });
    this.events.push({
      seq: this.seq, eventId, transactionId: `tx-${this.seq}`, transactionIndex: 1, transactionCount: 1,
      transactionLastSeq: this.seq, visibleTransactionIndex: 1, visibleTransactionCount: 1,
      visibleTransactionFirstSeq: this.seq, visibleTransactionLastSeq: this.seq,
      visibleTransactionComplete: true, operationId, objectType: 'work_log', objectId: logId,
      previousRevision: previous, newRevision: log.revision, action: 'restored',
      actorMemberUuid: this.memberUuid,
      payload: {
        logId, portableCaseId: log.portableCaseId, caseName: log.caseName, caseNumber: log.caseNumber,
        logDate: log.logDate, content: log.content, authorMemberUuid: log.authorMemberUuid,
        revision: log.revision, deleted: false, audience: 'personal', clientVisible: false,
        lastSeq: this.seq
      },
      committedAt: log.updatedAt
    });
    const receipt = this.makeReceipt({
      operationId, fingerprint, objectType: 'work_log', objectId: logId,
      previousRevision: previous, newRevision: log.revision,
      epoch: Number(body.epoch), authzVersion: Number(body.authzVersion)
    });
    const result = { changed: true, sourceRevision: Number(body.sourceRevision), revision: log.revision, log: { ...log } };
    this.operations.set(operationId, {
      operationId, fingerprint, status: 'committed', receipt, result, request: body,
      targetType: 'work_log', targetId: logId
    });
    if (this.dropNextWriteResponse) { this.dropNextWriteResponse = false; res.socket?.destroy(); return; }
    this.send(res, 200, { receipt, replayed: false, result });
  }

  private handleVersions(res: http.ServerResponse, url: URL, logId: string): void {
    const log = this.logs.get(logId);
    if (!log) { this.error(res, 404, 'NOT_FOUND'); return; }
    const limit = Number(url.searchParams.get('limit') || 50);
    const versions = [...log.versions].reverse().slice(0, limit).map((version) => ({
      revision: version.revision, logDate: version.logDate,
      content: version.deleted ? null : version.content, deleted: version.deleted,
      operatorMemberUuid: this.memberUuid, createdAt: version.createdAt,
      sourceRevision: null, sourceDigest: null, reason: null, eventId: version.eventId,
      ...(version.deleted ? {} : { digest: digestCollabLogVersion(version.logDate, version.content ?? '') })
    }));
    this.send(res, 200, {
      logId, currentRevision: log.revision, currentDeleted: log.deleted,
      versions, nextPageToken: null
    });
  }
}
