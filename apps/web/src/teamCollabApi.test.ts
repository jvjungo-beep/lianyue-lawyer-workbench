import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from './api';

interface SeenRequest {
  url: string;
  method: string;
  body?: unknown;
  headers: Record<string, string>;
}

async function withFetch(
  respond: (request: SeenRequest) => unknown,
  run: () => Promise<void>
): Promise<SeenRequest[]> {
  const original = globalThis.fetch;
  const seen: SeenRequest[] = [];
  globalThis.fetch = async (input, init) => {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(init?.headers || {})) headers[key] = String(value);
    const request: SeenRequest = {
      url: String(input),
      method: init?.method || 'GET',
      ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) } : {}),
      headers
    };
    seen.push(request);
    return new Response(JSON.stringify(respond(request)), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try { await run(); } finally { globalThis.fetch = original; }
  return seen;
}

test('日志新增、编辑、每日原文只判空不改写，DELETE 携带固定版本与操作号', async () => {
  const raw = '  第一行\r\n第二行  ';
  const seen = await withFetch((request) => request.method === 'PATCH'
    ? { log: { id: 'log-a' } }
    : request.method === 'DELETE' ? { id: 'log-a', caseId: 'case-a', deleted: true } : {}, async () => {
    await api.addCaseLog('case-a', { date: '2026-12-24', content: raw, operationId: 'create-op', authorId: 'author-a', clientVisible: false });
    await api.updateCaseLog('case-a', 'log/a', {
      content: raw, expectedRevision: 3, operationId: 'update-op', reason: '纠正原文', scope: 'team'
    });
    await api.deleteCaseLog('case-a', 'log/a', {
      expectedRevision: 4, operationId: 'delete-op', confirmationId: 'confirmation-a', reason: '误录'
    });
    await api.recordDailyCaseLog({ date: '2026-12-24', text: raw, operationId: 'daily-op', authorId: 'author-a' });
  });
  assert.equal(seen[0].body && (seen[0].body as { content: string }).content, raw);
  assert.equal((seen[0].body as { clientVisible?: boolean }).clientVisible, false, '内部日志新增必须传 clientVisible:false');
  assert.deepEqual(seen[1].body, { content: raw, expectedRevision: 3, operationId: 'update-op', reason: '纠正原文', scope: 'team' });
  assert.equal(seen[1].url, '/api/cases/case-a/logs/log%2Fa');
  assert.equal(seen[1].method, 'PATCH');
  assert.deepEqual(seen[2].body, { expectedRevision: 4, operationId: 'delete-op', confirmationId: 'confirmation-a', reason: '误录' });
  assert.equal(seen[2].method, 'DELETE');
  assert.equal(seen[2].headers['X-Litigation-Direct-User'], '1');
  assert.equal(seen[3].body && (seen[3].body as { text: string }).text, raw);
});

test('草稿 GET/PUT、受控版本清理、版本/已删/恢复与操作回查路径完整', async () => {
  const raw = '草稿\r\n  ';
  const seen = await withFetch((request) => {
    if (request.url.includes('/drafts')) return { draft: { draftId: 'draft-a', version: 2 }, drafts: [], ok: true };
    if (request.url.includes('/versions')) return { versions: [], scope: 'team' };
    if (request.url.includes('/deleted')) return { logs: [], scope: 'team' };
    if (request.url.includes('/restore-preview')) return { preview: { previewId: 'preview-a' } };
    if (request.url.endsWith('/confirmations')) return { confirmation: { confirmationId: 'confirm-a' } };
    if (request.url.includes('/restore')) return { state: 'committed', scope: 'team', operationId: 'restore-op' };
    return { operationId: 'update-op', state: 'unknown' };
  }, async () => {
    await api.getCollabStatus();
    await api.listLogDrafts({ ownerKey: 'author-a', caseId: null });
    await api.getLogDraft('draft/a', 'author-a');
    await api.saveLogDraft('draft/a', {
      ownerKey: 'author-a', scope: 'private', caseId: 'case-a', logId: 'log-a', baseRevision: 2,
      date: '2026-12-24', content: raw, expectedVersion: 1
    });
    await api.discardLogDraft('draft/a', { ownerKey: 'author-a', expectedVersion: 2, operationId: 'update-op' });
    await api.listCaseLogVersions('case-a', 'log-a', 'team');
    await api.listDeletedCaseLogs('case-a', 'private');
    await api.createLogRestorePreview('case-a', 'log-a', { sourceRevision: 1, expectedRevision: 3, scope: 'team' });
    await api.createCollabConfirmation({ previewId: 'preview-a', operationId: 'restore-op', reason: '误改', userConfirmed: true });
    await api.restoreCaseLog('case-a', 'log-a', {
      previewId: 'preview-a', operationId: 'restore-op', sourceRevision: 1, expectedRevision: 3, reason: '误改', confirmationId: 'confirm-a'
    });
    await api.getCollabOperation('update/op');
  });
  assert.equal(seen[0].url, '/api/team-collab/status');
  assert.equal(seen[1].url, '/api/team-collab/drafts?ownerKey=author-a', 'NULL 每日草稿不能变成 caseId= 空字符串查询');
  assert.equal(seen[2].url, '/api/team-collab/drafts/draft%2Fa?ownerKey=author-a');
  assert.equal(seen[3].method, 'PUT');
  assert.deepEqual(seen[3].body, {
    ownerKey: 'author-a', scope: 'private', caseId: 'case-a', logId: 'log-a', baseRevision: 2,
    date: '2026-12-24', content: raw, expectedVersion: 1
  });
  assert.equal(seen[4].method, 'DELETE');
  assert.deepEqual(seen[4].body, { ownerKey: 'author-a', expectedVersion: 2, operationId: 'update-op' });
  assert.equal(seen[5].url, '/api/cases/case-a/logs/log-a/versions?scope=team');
  assert.equal(seen[6].url, '/api/cases/case-a/logs/deleted?scope=private');
  assert.equal(seen[7].method, 'POST');
  assert.equal(seen[8].method, 'POST');
  assert.deepEqual(seen[8].body, { previewId: 'preview-a', operationId: 'restore-op', reason: '误改', userConfirmed: true });
  assert.equal(seen[9].method, 'POST');
  assert.equal(seen[10].url, '/api/team-collab/operations/update%2Fop');
});

test('客户版先取 plan，备份创建/查询和本机验包接口不集中上传文件', async () => {
  const seen = await withFetch((request) => {
    if (request.url.endsWith('/log-export-preview')) return {
      planId: 'plan-a', scope: 'private', purpose: 'client_report', caseIds: ['case-a'], destinationId: 'dest-a'
    };
    if (request.url.endsWith('/log-backups/verify')) return { backupId: 'backup-a', verifiedAt: '2026-12-24T00:00:00Z' };
    if (request.url.includes('/log-backups/')) return { job: { jobId: 'job-a', state: 'verifying' } };
    if (request.url.endsWith('/log-backups')) return { jobId: 'job-a', state: 'queued' };
    return { wordDocument: { id: 'doc-a' }, timelineDocument: null, entryCount: 1 };
  }, async () => {
    await api.createLogExportPreview({ scope: 'private', purpose: 'client_report', caseIds: ['case-a'], destinationId: 'dest-a' });
    await api.exportCaseWorkLogs('case-a', {
      operationId: 'export-op', planId: 'plan-a', confirmedManifestDigest: 'digest-a',
      confirmedEntries: [{ logId: 'log-a', included: true }]
    });
    await api.createLogBackup({ operationId: 'backup-op', planId: 'plan-a', scope: 'private', caseIds: ['case-a'], destinationId: 'dest-a', password: 'recovery-password' });
    await api.getLogBackup('job/a');
    await api.verifyLogBackup({ approved: true, filePath: '/private/backup-a.lhb', password: 'not-uploaded-content' });
  });
  assert.equal(seen[0].url, '/api/team-collab/log-export-preview');
  assert.equal(seen[1].url, '/api/cases/case-a/logs/export');
  assert.deepEqual(seen[1].body, {
    operationId: 'export-op', planId: 'plan-a', confirmedManifestDigest: 'digest-a',
    confirmedEntries: [{ logId: 'log-a', included: true }]
  });
  assert.equal(seen[2].url, '/api/team-collab/log-backups');
  assert.deepEqual(seen[2].body, { operationId: 'backup-op', planId: 'plan-a', scope: 'private', caseIds: ['case-a'], destinationId: 'dest-a', password: 'recovery-password' });
  assert.equal(seen[3].url, '/api/team-collab/log-backups/job%2Fa');
  assert.equal(seen[4].url, '/api/team-collab/log-backups/verify');
  assert.deepEqual(seen[4].body, { approved: true, filePath: '/private/backup-a.lhb', password: 'not-uploaded-content' });
  assert.equal(typeof seen[4].body, 'object');
  assert.ok(!(seen[4].body instanceof FormData));
});

test('旧删除调用仍兼容，导出不允许无计划调用，新接口错误原样由 ApiError 暴露', async () => {
  const seen = await withFetch(() => ({ id: 'log-a', caseId: 'case-a', deleted: true }), async () => {
    await api.deleteCaseLog('case-a', 'log-a');
  });
  assert.deepEqual(seen[0].body, {});
  assert.equal(seen[0].method, 'DELETE');

  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ code: 'REVISION_CONFLICT', error: '版本冲突' }), { status: 409 });
  try {
    await assert.rejects(api.updateCaseLog('case-a', 'log-a', { content: '原稿' }), (error: unknown) => {
      const typed = error as { status?: number; code?: string; message?: string };
      return typed.status === 409 && typed.code === 'REVISION_CONFLICT' && typed.message === '版本冲突';
    });
  } finally {
    globalThis.fetch = original;
  }
});
