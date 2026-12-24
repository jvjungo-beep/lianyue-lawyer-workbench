import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync
} from 'node:crypto';
import { strFromU8, strToU8, unzipSync, zipSync, Zip, ZipPassThrough } from 'fflate';
import {
  LogBackupError, LogBackupService, LOG_BACKUP_FILE_SUFFIX,
  validateLogBackupDestination, verifyBackupFile,
  type LogBackupJobRecord, type LogBackupLedger, type LogBackupManifest,
  type LogBackupRequest, type LogBackupSnapshot, type LogBackupSnapshotProvider
} from '../modules/teamCollab/logBackup.js';
import { assertPrivateFile, dirLinkSkip, makeDirLink, removeTempDir } from './helpers/winCompat.js';

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'log-backup-test-'));
const PASSWORD = 'synthetic-password-2026';
const OTHER_PASSWORD = 'incorrect-password-2026';
after(async () => { await removeTempDir(tmp); });

let sequence = 0;
function unique(prefix: string): string {
  sequence++;
  return `${prefix}-${sequence}`;
}

function directory(name: string): string {
  const dir = path.join(tmp, unique(name));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

class MemoryLedger implements LogBackupLedger {
  readonly jobs = new Map<string, LogBackupJobRecord>();
  readonly history: Array<{ state: string; code?: string }> = [];
  failNextVerifiedSave = false;

  getJob(subjectId: string, operationId: string): LogBackupJobRecord | null {
    const job = this.jobs.get(`${subjectId}\0${operationId}`);
    return job ? structuredClone(job) : null;
  }

  saveJob(job: LogBackupJobRecord): void {
    if (this.failNextVerifiedSave && job.state === 'verified') {
      this.failNextVerifiedSave = false;
      throw new Error('合成故障：已发布后结果落盘失败');
    }
    this.jobs.set(`${job.subjectId}\0${job.operationId}`, structuredClone(job));
    this.history.push({ state: job.state, code: job.errorCode });
  }

  listJobs(): LogBackupJobRecord[] {
    return [...this.jobs.values()].map(job => structuredClone(job));
  }
}

function clock(): () => Date {
  let tick = 0;
  return () => new Date(Date.parse('2026-12-24T08:00:00.000Z') + tick++ * 1000);
}

function sourceRef(id: string) {
  return { kind: 'local_sqlite', id, operationId: `op-${id}` };
}

function baseSnapshot(): LogBackupSnapshot {
  return {
    snapshotId: 'snapshot-private-001',
    source: 'private',
    subjectId: 'subject-001',
    scope: { caseIds: ['case-001'], unassignedLogIds: [] },
    snapshotAt: '2026-12-24T07:59:00.000Z',
    complete: true,
    team: null,
    logs: [
      {
        logId: 'log-001', caseId: 'case-001', sourceRef: sourceRef('log-001'),
        versions: [
          {
            revision: 1, date: '2026-12-20', deleted: false,
            content: '  第一行含前导空白\r\n\r\n第二行含尾随空白  \r\n',
            author: '合成作者', operator: '合成操作者', createdAt: '2026-12-20T01:02:03.000Z',
            reason: null, sourceRef: sourceRef('log-001-v1')
          },
          {
            revision: 2, date: '2026-12-21', deleted: false,
            content: '第二版\nLF 与\r\nCRLF 均逐字保留\r\n',
            author: '合成作者', operator: '另一合成操作者', createdAt: '2026-12-21T01:02:03.000Z',
            reason: '合成修订', sourceRef: sourceRef('log-001-v2')
          }
        ]
      },
      {
        logId: 'log-deleted', caseId: 'case-001', sourceRef: sourceRef('log-deleted'),
        versions: [
          {
            revision: 1, date: '2026-12-19', deleted: false, content: '已删除日志的历史正文',
            author: '合成作者', operator: '合成操作者', createdAt: '2026-12-19T01:02:03.000Z',
            sourceRef: sourceRef('log-deleted-v1')
          },
          {
            revision: 2, date: '2026-12-19', deleted: true, content: null,
            author: '合成作者', operator: '合成操作者', createdAt: '2026-12-22T01:02:03.000Z',
            reason: '合成删除', sourceRef: sourceRef('log-deleted-v2')
          }
        ]
      }
    ],
    exclusions: [
      { kind: 'draft', id: 'draft-001', reason: '未保存草稿（仅排除摘要）', visible: true },
      { kind: 'pending', id: 'pending-001', visible: false },
      { kind: 'todo', id: 'todo-001', reason: '待办不属于日志备份', visible: true },
      { kind: 'daily_raw', visible: false },
      { kind: 'credential', id: 'credential-must-not-leak', reason: '绝不能入包', visible: true }
    ]
  };
}

function providerFor(snapshot: LogBackupSnapshot): LogBackupSnapshotProvider & { acquisitions: number; revalidations: number } {
  const provider = {
    acquisitions: 0,
    revalidations: 0,
    acquire: () => {
      provider.acquisitions++;
      return structuredClone(snapshot);
    },
    revalidate: () => { provider.revalidations++; },
    release: () => undefined
  };
  return provider;
}

function request(directoryPath: string, overrides: Partial<LogBackupRequest> = {}): LogBackupRequest {
  return {
    operationId: unique('operation'),
    planId: 'plan-001',
    source: 'private',
    subjectId: 'subject-001',
    caseIds: ['case-001'],
    destination: { destinationId: 'destination-001', directory: directoryPath, approved: true },
    password: PASSWORD,
    ...overrides
  };
}

function serviceFor(
  snapshot: LogBackupSnapshot,
  ledger = new MemoryLedger(),
  isolationRoot = directory('isolation')
) {
  const provider = providerFor(snapshot);
  const service = new LogBackupService(provider, ledger, { isolationRoot, now: clock() });
  return { service, ledger, provider, isolationRoot };
}

async function createBackup(service: LogBackupService, input: LogBackupRequest) {
  const queued = await service.start(input);
  const final = await service.waitForJob(queued.jobId);
  assert.equal(final.state, 'verified', final.failureReason);
  assert.ok(final.result);
  return final;
}

function verifiedFilePath(dir: string): string {
  const files = fs.readdirSync(dir).filter(name => name.endsWith(LOG_BACKUP_FILE_SUFFIX));
  assert.equal(files.length, 1);
  return path.join(dir, files[0]);
}

function verify(filePath: string, password = PASSWORD, isolationRoot = directory('verify')) {
  return verifyBackupFile({ filePath, password, approved: true, isolationRoot, now: clock() });
}

function sha(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

function decryptForRewrite(filePath: string): { header: any; key: Buffer; zipBytes: Buffer } {
  const data = fs.readFileSync(filePath);
  const headerLength = data.readUInt32BE(8);
  const headerBytes = data.subarray(12, 12 + headerLength);
  const header = JSON.parse(headerBytes.toString('utf8'));
  const key = scryptSync(PASSWORD, Buffer.from(header.kdf.salt, 'base64'), 32, {
    N: header.kdf.N, r: header.kdf.r, p: header.kdf.p, maxmem: header.kdf.maxmem
  });
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(header.cipher.nonce, 'base64'));
  decipher.setAAD(Buffer.concat([data.subarray(0, 12), headerBytes]), { plaintextLength: data.length - 12 - headerLength - 16 });
  decipher.setAuthTag(data.subarray(data.length - 16));
  const zipBytes = Buffer.concat([decipher.update(data.subarray(12 + headerLength, data.length - 16)), decipher.final()]);
  return { header, key, zipBytes };
}

function rewriteBackup(source: string, target: string, mutate: (zipBytes: Buffer) => Buffer): void {
  const { header, key, zipBytes } = decryptForRewrite(source);
  const changedZip = mutate(zipBytes);
  header.payload.plaintextBytes = changedZip.length;
  header.payload.plaintextSha256 = sha(changedZip);
  header.cipher.nonce = randomBytes(12).toString('base64');
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const prefix = Buffer.alloc(12);
  Buffer.from('LHLOG001', 'ascii').copy(prefix);
  prefix.writeUInt32BE(headerBytes.length, 8);
  const cipher = createCipheriv('aes-256-gcm', key, Buffer.from(header.cipher.nonce, 'base64'));
  cipher.setAAD(Buffer.concat([prefix, headerBytes]), { plaintextLength: changedZip.length });
  const encrypted = Buffer.concat([cipher.update(changedZip), cipher.final()]);
  fs.writeFileSync(target, Buffer.concat([prefix, headerBytes, encrypted, cipher.getAuthTag()]), { mode: 0o600 });
}

function duplicateManifestZip(zipBytes: Buffer): Buffer {
  const entries = unzipSync(zipBytes);
  const output: Buffer[] = [];
  let streamError: Error | null = null;
  const writer = new Zip((error, chunk) => {
    if (error) streamError = error;
    else output.push(Buffer.from(chunk));
  });
  const add = (name: string, bytes: Uint8Array) => {
    const file = new ZipPassThrough(name);
    writer.add(file);
    file.push(bytes, true);
  };
  add('manifest.json', entries['manifest.json']);
  for (const [name, bytes] of Object.entries(entries)) {
    if (name !== 'manifest.json') add(name, bytes);
  }
  add('manifest.json', entries['manifest.json']);
  writer.end();
  if (streamError) throw streamError;
  return Buffer.concat(output);
}

function mutateManifest(zipBytes: Buffer, mutate: (manifest: any) => void): Buffer {
  const entries = unzipSync(zipBytes);
  const manifest = JSON.parse(strFromU8(entries['manifest.json']));
  mutate(manifest);
  entries['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
  return Buffer.from(zipSync(entries, { level: 6 }));
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof LogBackupError, String(error));
    assert.equal(error.code, code);
    return true;
  });
}

test('私有正式日志逐字保留空白/CRLF，完整版本、删除、来源、计数和排除摘要均可独立回读', async () => {
  const destination = directory('destination');
  const snapshot = baseSnapshot();
  const { service, ledger, isolationRoot } = serviceFor(snapshot);
  const input = request(destination);
  const queued = await service.start(input);
  assert.equal(queued.state, 'queued');
  const final = await service.waitForJob(queued.jobId);
  assert.equal(final.state, 'verified');
  assert.ok(final.result);
  assert.equal(final.backupId, final.result.backupId);
  assert.deepEqual(ledger.history.map(item => item.state), ['queued', 'running', 'running', 'verifying', 'verified']);
  assert.equal(final.counts?.logCount, 2);
  assert.equal(final.counts?.versionCount, 4);
  assert.equal(final.counts?.deletedLogCount, 1);
  assert.equal(final.counts?.deletedVersionCount, 1);
  assert.equal(final.counts?.excludedCount, 5);
  assert.ok(!JSON.stringify(ledger.listJobs()).includes(PASSWORD));
  assert.ok(!JSON.stringify(ledger.listJobs()).includes('第一行含前导空白'));
  assert.match(final.result.fileName, /^log-backup-[a-f0-9-]+\.lhb$/);
  assert.ok(!final.result.fileName.includes('case') && !final.result.fileName.includes(PASSWORD));
  assertPrivateFile(final.result.filePath, destination);
  const encrypted = fs.readFileSync(final.result.filePath);
  assert.ok(!encrypted.includes(Buffer.from(snapshot.logs[0].versions[0].content as string)));
  assert.ok(!encrypted.includes(Buffer.from(PASSWORD)));

  const result = await verify(final.result.filePath);
  assert.equal(result.manifest.formatVersion, 1);
  assert.equal(result.source, 'private');
  assert.equal(result.subjectId, 'subject-001');
  assert.deepEqual(result.caseIds, ['case-001']);
  assert.deepEqual(result.unassignedLogIds, []);
  assert.equal(result.logs[0].versions[0].content, snapshot.logs[0].versions[0].content);
  assert.equal(result.logs[0].versions[1].content, snapshot.logs[0].versions[1].content);
  assert.equal(result.logs[1].versions[1].deleted, true);
  assert.equal(result.logs[1].versions[1].content, null);
  assert.equal(result.logs[1].deleted, true);
  assert.equal(result.logs[0].versions[0].sourceRef.id, 'log-001-v1');
  assert.ok(result.logs.every(log => /^[a-f0-9]{64}$/.test(log.logSha256)));
  assert.ok(result.logs.every(log => log.versions.every(version => /^[a-f0-9]{64}$/.test(version.versionSha256))));
  assert.equal(result.excludedByKind.credential, 1);
  assert.ok(!JSON.stringify(result.manifest).includes('credential-must-not-leak'));
  assert.ok(!JSON.stringify(result.manifest).includes('绝不能入包'));
  assert.deepEqual(fs.readdirSync(isolationRoot), [], '正式 reader 必须清理空白隔离目录');
});

test('同 operationId 同指纹幂等，异范围或异恢复凭据返回 409，连点只留一个成品', async () => {
  const destination = directory('destination');
  const { service } = serviceFor(baseSnapshot());
  const input = request(destination);
  const [first, second, third] = await Promise.all([service.start(input), service.start(input), service.start(input)]);
  assert.equal(first.jobId, second.jobId);
  assert.equal(second.jobId, third.jobId);
  const final = await service.waitForJob(first.jobId);
  assert.equal(final.state, 'verified');
  const again = await service.start(input);
  assert.equal(again.result?.fileSha256, final.result?.fileSha256);
  assert.equal(fs.readdirSync(destination).filter(name => name.endsWith(LOG_BACKUP_FILE_SUFFIX)).length, 1);
  await expectCode(service.start({ ...input, caseIds: ['case-other'] }), 'IDEMPOTENCY_MISMATCH');
  await expectCode(service.start({ ...input, password: OTHER_PASSWORD }), 'IDEMPOTENCY_MISMATCH');
});

test('同目标、主体、来源、范围与版本摘要复用旧包，但重新验包并记录原生成时间与本次复验时间', async () => {
  const destination = directory('destination');
  const { service } = serviceFor(baseSnapshot());
  const first = await createBackup(service, request(destination));
  const second = await createBackup(service, request(destination));
  assert.equal(second.result?.reused, true);
  assert.equal(second.result?.backupId, first.result?.backupId);
  assert.equal(second.result?.filePath, first.result?.filePath);
  assert.equal(second.result?.originalGeneratedAt, first.result?.originalGeneratedAt);
  assert.notEqual(second.result?.verifiedAt, first.result?.verifiedAt);
  assert.equal(fs.readdirSync(destination).filter(name => name.endsWith(LOG_BACKUP_FILE_SUFFIX)).length, 1);
});

test('发布后结果落盘失败不宣称成功；原 operationId 复验唯一成品并补记台账', async () => {
  const destination = directory('destination');
  const { service, ledger, provider, isolationRoot } = serviceFor(baseSnapshot());
  const input = request(destination);
  const queued = await service.start(input);
  ledger.failNextVerifiedSave = true;
  const interrupted = await service.waitForJob(queued.jobId);
  assert.equal(interrupted.state, 'failed');
  assert.equal(interrupted.errorCode, 'RESULT_PENDING_CONFIRMATION');
  assert.equal(interrupted.result, undefined);
  const artifact = verifiedFilePath(destination);
  const original = await verify(artifact);

  const restarted = new LogBackupService(provider, ledger, { isolationRoot, now: clock() });
  const retry = await restarted.start(input);
  assert.equal(retry.jobId, queued.jobId);
  const recovered = await restarted.waitForJob(retry.jobId);
  assert.equal(recovered.state, 'verified', recovered.failureReason);
  assert.equal(recovered.result?.backupId, original.backupId);
  assert.equal(recovered.result?.originalGeneratedAt, original.generatedAt);
  assert.equal(recovered.result?.reused, false);
  assert.ok(ledger.history.some(item => item.state === 'failed' && item.code === 'RESULT_PENDING_CONFIRMATION'));
  assert.equal(fs.readdirSync(destination).filter(name => name.endsWith(LOG_BACKUP_FILE_SUFFIX)).length, 1);
});

test('独立 reader 拒绝错密钥、密文篡改、截断、未知格式和展开条目上限', async () => {
  const destination = directory('destination');
  const { service } = serviceFor(baseSnapshot());
  const final = await createBackup(service, request(destination));
  const original = final.result!.filePath;
  await expectCode(verify(original, OTHER_PASSWORD), 'BACKUP_AUTHENTICATION_FAILED');

  const tampered = path.join(destination, 'tampered.lhb');
  const bytes = fs.readFileSync(original);
  bytes[bytes.length - 1] ^= 1;
  fs.writeFileSync(tampered, bytes);
  await expectCode(verify(tampered), 'BACKUP_AUTHENTICATION_FAILED');

  const truncated = path.join(destination, 'truncated.lhb');
  fs.writeFileSync(truncated, bytes.subarray(0, bytes.length - 9));
  await expectCode(verify(truncated), 'TRUNCATED_BACKUP');

  const unknown = path.join(destination, 'unknown.lhb');
  const unknownBytes = fs.readFileSync(original);
  const headerLength = unknownBytes.readUInt32BE(8);
  const header = JSON.parse(unknownBytes.subarray(12, 12 + headerLength).toString('utf8'));
  header.formatVersion = 999;
  const newHeader = Buffer.from(JSON.stringify(header));
  const prefix = Buffer.alloc(12);
  Buffer.from('LHLOG001').copy(prefix);
  prefix.writeUInt32BE(newHeader.length, 8);
  fs.writeFileSync(unknown, Buffer.concat([prefix, newHeader, unknownBytes.subarray(12 + headerLength)]));
  await expectCode(verify(unknown), 'UNKNOWN_BACKUP_FORMAT');

  await expectCode(verifyBackupFile({
    filePath: original, password: PASSWORD, approved: true,
    isolationRoot: directory('verify'), limits: { maxEntries: 1 }
  }), 'BACKUP_ENTRY_LIMIT');
});

test('认证有效的恶意包仍拒绝越界路径、ZIP 重复项、重复日志、缺链与逐项摘要不符', async () => {
  const destination = directory('destination');
  const { service } = serviceFor(baseSnapshot());
  const final = await createBackup(service, request(destination));
  const original = final.result!.filePath;

  const traversal = path.join(destination, 'traversal.lhb');
  rewriteBackup(original, traversal, zipBytes => {
    const entries = unzipSync(zipBytes);
    entries['../escape.txt'] = strToU8('合成越界内容');
    return Buffer.from(zipSync(entries));
  });
  await expectCode(verify(traversal), 'UNSAFE_ARCHIVE_PATH');
  assert.equal(fs.existsSync(path.join(path.dirname(destination), 'escape.txt')), false);

  const duplicate = path.join(destination, 'duplicate.lhb');
  rewriteBackup(original, duplicate, duplicateManifestZip);
  await expectCode(verify(duplicate), 'DUPLICATE_ARCHIVE_ENTRY');

  const duplicateLog = path.join(destination, 'duplicate-log.lhb');
  rewriteBackup(original, duplicateLog, zipBytes => mutateManifest(zipBytes, (manifest: LogBackupManifest) => {
    manifest.logs.push(structuredClone(manifest.logs[0]));
  }));
  await expectCode(verify(duplicateLog), 'DUPLICATE_LOG');

  const missingVersion = path.join(destination, 'missing-version.lhb');
  rewriteBackup(original, missingVersion, zipBytes => mutateManifest(zipBytes, (manifest: LogBackupManifest) => {
    manifest.logs[0].versions = [manifest.logs[0].versions[1]];
  }));
  await expectCode(verify(missingVersion), 'INCOMPLETE_VERSION_CHAIN');

  const badDigest = path.join(destination, 'bad-digest.lhb');
  rewriteBackup(original, badDigest, zipBytes => {
    const entries = unzipSync(zipBytes);
    const versionName = 'content/000001/1.json';
    const body = JSON.parse(strFromU8(entries[versionName]));
    body.content = `${body.content}篡改`;
    entries[versionName] = strToU8(JSON.stringify(body));
    return Buffer.from(zipSync(entries));
  });
  await expectCode(verify(badDigest), 'VERSION_DIGEST_MISMATCH');
});

test('生成前缺链或无合格条目均失败且不发布；未委托日志只能逐条明确选择', async () => {
  const brokenDestination = directory('destination');
  const broken = baseSnapshot();
  broken.logs[0].versions = [{ ...broken.logs[0].versions[1], revision: 3 }];
  const brokenService = serviceFor(broken).service;
  const queuedBroken = await brokenService.start(request(brokenDestination));
  const failedBroken = await brokenService.waitForJob(queuedBroken.jobId);
  assert.equal(failedBroken.state, 'failed');
  assert.equal(failedBroken.errorCode, 'INCOMPLETE_VERSION_CHAIN');
  assert.deepEqual(fs.readdirSync(brokenDestination), []);

  const emptyDestination = directory('destination');
  const empty = baseSnapshot();
  empty.logs = [];
  const emptyService = serviceFor(empty).service;
  const queuedEmpty = await emptyService.start(request(emptyDestination));
  const failedEmpty = await emptyService.waitForJob(queuedEmpty.jobId);
  assert.equal(failedEmpty.state, 'failed');
  assert.equal(failedEmpty.errorCode, 'EMPTY_BACKUP');
  assert.deepEqual(fs.readdirSync(emptyDestination), []);

  await expectCode(serviceFor(baseSnapshot()).service.start(request(directory('destination'), {
    caseIds: ['case-001'], unassignedLogIds: ['unassigned-001']
  })), 'MIXED_BACKUP_SCOPE');

  const unassignedDestination = directory('destination');
  const unassigned = baseSnapshot();
  unassigned.scope = { caseIds: [], unassignedLogIds: ['unassigned-001'] };
  unassigned.logs = [{
    logId: 'unassigned-001', caseId: null, sourceRef: sourceRef('unassigned-001'),
    versions: [{
      revision: 1, date: '2026-12-24', deleted: false, content: '未委托正式日志\n保留原文',
      author: '合成作者', operator: '合成操作者', createdAt: '2026-12-24T01:00:00.000Z',
      sourceRef: sourceRef('unassigned-v1')
    }]
  }];
  const unassignedService = serviceFor(unassigned).service;
  const final = await createBackup(unassignedService, request(unassignedDestination, {
    caseIds: [], unassignedLogIds: ['unassigned-001']
  }));
  const verified = await verify(final.result!.filePath);
  assert.deepEqual(verified.caseIds, []);
  assert.deepEqual(verified.unassignedLogIds, ['unassigned-001']);
  assert.equal(verified.logs[0].caseId, null);
});

test('团队 manifest 固定 workspace/epoch/authzVersion/H，展示正文前强制当前授权复验', async () => {
  const destination = directory('destination');
  const team = baseSnapshot();
  team.source = 'team';
  team.scope = { caseIds: ['case-001'], unassignedLogIds: [] };
  team.team = { workspaceId: 'workspace-001', epoch: 2, authzVersion: 7, H: 100 };
  team.logs = [structuredClone(team.logs[0])];
  team.logs[0].versions[0].sequence = 90;
  team.logs[0].versions[1].sequence = 100;
  const { service } = serviceFor(team);
  const final = await createBackup(service, request(destination, { source: 'team' }));
  await expectCode(verify(final.result!.filePath), 'TEAM_AUTHORIZATION_REQUIRED');
  let authorized: LogBackupManifest | undefined;
  const result = await verifyBackupFile({
    filePath: final.result!.filePath, password: PASSWORD, approved: true,
    isolationRoot: directory('verify'), now: clock(),
    authorizeTeam: manifest => {
      authorized = manifest;
      assert.equal(manifest.team?.H, 100);
    }
  });
  assert.equal(result.team?.workspaceId, 'workspace-001');
  assert.equal(result.team?.epoch, 2);
  assert.equal(result.team?.authzVersion, 7);
  assert.equal(result.team?.H, 100);
  assert.equal(result.logs[0].versions[1].sequence, 100);
  assert.equal(authorized?.backupId, final.backupId);
});

test('拒绝坚果云、仓库/案卷与符号链接目标，且不自动创建目录', dirLinkSkip(), async () => {
  const nutstoreRoot = path.join(tmp, unique('Nutstore Files'));
  fs.mkdirSync(nutstoreRoot, { recursive: true });
  const service = new LogBackupService(providerFor(baseSnapshot()), new MemoryLedger(), {
    nutstoreRoots: [nutstoreRoot], isolationRoot: directory('isolation'), now: clock()
  });
  await expectCode(service.start(request(nutstoreRoot)), 'NUTSTORE_DESTINATION_REJECTED');

  const caseRoot = directory('synthetic-case-root');
  const guarded = new LogBackupService(providerFor(baseSnapshot()), new MemoryLedger(), {
    caseStorageRoots: [caseRoot], isolationRoot: directory('isolation'), now: clock()
  });
  await expectCode(guarded.start(request(caseRoot)), 'FORBIDDEN_DESTINATION');
  await expectCode(guarded.start(request(path.join(tmp, unique('missing')))), 'DESTINATION_NOT_FOUND');

  await expectCode(Promise.resolve().then(() => validateLogBackupDestination({
    destinationId: 'destination-001', directory: process.cwd(), approved: true
  })), 'FORBIDDEN_DESTINATION');

  const target = directory('real-target');
  const link = path.join(tmp, unique('destination-link'));
  makeDirLink(target, link);
  await expectCode(service.start(request(link)), 'SYMLINK_REJECTED');
  assert.deepEqual(fs.readdirSync(target), []);
});
