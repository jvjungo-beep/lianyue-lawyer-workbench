/**
 * B1-1 真实模型手工冒烟（可重复执行；只使用临时存储与合成材料，不触碰真实案卷/主库）。
 *
 * 真实模型抽取 → 候选列表 → 驳回/恢复 → 手填冲突 409 → 显式覆盖采纳 →
 * 关闭并重启应用 → fieldManualEdits 与手填字段仍在。
 *
 * 运行前只需在环境中提供模型密钥（例如 LAW_FIRM_QWEN_API_KEY），脚本绝不打印密钥。
 * 用法：pnpm --filter @litigation/server exec tsx ../../scripts/b1-real-profile-smoke.ts
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-b1-real-smoke-')));
const privateRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-b1-real-smoke-private-')));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = privateRoot;

const { createApp } = await import('../apps/server/src/index.js');
const { createNewCase } = await import('../apps/server/src/caseManager.js');
const { readProfileFieldManualEdits } = await import('../apps/server/src/profileManualEdits.js');
const { registerCaseFile } = await import('../apps/server/src/wordEditor.js');
const { runtimeConfig } = await import('../apps/server/src/config.js');

const HEADERS = {
  'Content-Type': 'application/json',
  'X-Litigation-Workbench': '1',
  'X-Litigation-Direct-User': '1'
};
const reportPath = path.join(
  os.tmpdir(),
  `b1-real-profile-smoke-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
);
const report: Record<string, unknown> = {
  startedAt: new Date().toISOString(),
  mode: 'real-model + temp CASE_STORAGE_ROOT + synthetic material',
  storageRoot: root,
  steps: []
};
let app: Awaited<ReturnType<typeof createApp>> | null = null;
let exitCode = 0;

function addStep(name: string, detail: Record<string, unknown> = {}) {
  (report.steps as Array<Record<string, unknown>>).push({ name, ok: true, ...detail });
}

function fail(message: string): never {
  throw new Error(message);
}

try {
  app = await createApp();
  const createdAt = '2026-12-18';
  const created = createNewCase({
    caseName: '合成B1画像候选冒烟案',
    caseNumber: '（2026）粤0305民初00000号',
    court: '预置旧法院',
    causeOfAction: '买卖合同纠纷',
    ourPosition: 'plaintiff',
    businessCategory: 'civil',
    ourParties: [{ name: '星辰科技有限公司', aliases: [] }],
    opponentParties: [{ name: '合成贸易有限公司', aliases: [] }],
    stage: '一审'
  });
  const caseId = created.profile.caseId;
  const relPath = '06_待确认收件箱/待人工复核归档/合成冒烟-起诉状节选.md';
  const absPath = path.join(created.rootPath, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, [
    '广东省深圳市南山区人民法院',
    '民事判决书',
    '（2026）粤0305民初12345号',
    '原告：星辰科技有限公司，住所地深圳市南山区合成路1号。',
    '被告：合成贸易有限公司，住所地深圳市南山区合成路2号。',
    '案由：买卖合同纠纷',
    '本院查明：2026年1月1日，被告合成贸易有限公司向原告星辰科技有限公司购买设备，尚欠货款人民币100000元。',
    '如不服本判决，可在判决书送达之日起十五日内向本院递交上诉状。'
  ].join('\n'), 'utf-8');
  await registerCaseFile(caseId, relPath, { previewOnly: true });
  addStep('临时案件与合成材料已建立', { caseId, relPath, realCaseTouched: false });

  const extractionResponse = await app.inject({
    method: 'POST',
    url: `/api/cases/${encodeURIComponent(caseId)}/extract-profile`,
    headers: HEADERS,
    payload: {}
  });
  if (extractionResponse.statusCode !== 200) {
    fail(`真实模型抽取 HTTP ${extractionResponse.statusCode}：${extractionResponse.body}`);
  }
  const extraction = extractionResponse.json() as {
    candidates?: Array<{ id: string; field: string; value: string; status: string }>;
    conflicts?: Array<{ field: string }>;
    message?: string;
    updatedFields?: string[];
  };
  const candidates = extraction.candidates || [];
  addStep('真实模型抽取完成', {
    candidateCount: candidates.length,
    conflictCount: (extraction.conflicts || []).length,
    updatedFields: extraction.updatedFields || [],
    message: extraction.message,
    candidateFields: candidates.map((item) => item.field)
  });
  if (!candidates.length) {
    fail('真实模型返回了 0 条候选，无法继续验证候选采纳/驳回/手填冲突。请查看上面的 message 与合成材料内容。');
  }
  const target = candidates.find((item) => item.field === 'court') || candidates[0];

  const pending = await app.inject({ method: 'GET', url: `/api/cases/${encodeURIComponent(caseId)}/profile-candidates?status=pending`, headers: HEADERS });
  if (pending.statusCode !== 200 || !(pending.json() as { candidates?: unknown[] }).candidates?.some((item) => (item as { id: string }).id === target.id)) {
    fail('抽取后的待确认候选列表没有目标候选');
  }
  addStep('候选列表读取成功', { candidateCount: (pending.json() as { candidates: unknown[] }).candidates.length, target: target.id });

  const rejected = await app.inject({
    method: 'POST',
    url: `/api/cases/${encodeURIComponent(caseId)}/profile-candidates/${encodeURIComponent(target.id)}/reject`,
    headers: HEADERS,
    payload: { decidedBy: 'B1真实冒烟' }
  });
  if (rejected.statusCode !== 200 || (rejected.json() as { candidate?: { status?: string } }).candidate?.status !== 'rejected') {
    fail(`驳回候选失败：HTTP ${rejected.statusCode} ${rejected.body}`);
  }
  addStep('驳回候选成功', { candidateId: target.id, field: target.field });

  const reopened = await app.inject({
    method: 'POST',
    url: `/api/cases/${encodeURIComponent(caseId)}/profile-candidates/${encodeURIComponent(target.id)}/reopen`,
    headers: HEADERS,
    payload: {}
  });
  if (reopened.statusCode !== 200 || (reopened.json() as { candidate?: { status?: string } }).candidate?.status !== 'pending') {
    fail(`恢复候选失败：HTTP ${reopened.statusCode} ${reopened.body}`);
  }
  addStep('恢复候选成功', { candidateId: target.id, status: 'pending' });

  const manualValue = `冒烟手填确认法院-${Date.now()}`;
  const manualPatch = await app.inject({
    method: 'PATCH',
    url: `/api/cases/${encodeURIComponent(caseId)}/profile`,
    headers: HEADERS,
    payload: { court: manualValue }
  });
  if (manualPatch.statusCode !== 200) fail(`手填法庭值失败：HTTP ${manualPatch.statusCode} ${manualPatch.body}`);
  const beforeOverride = readProfileFieldManualEdits(caseId);
  if (beforeOverride.court?.value !== manualValue) fail('PATCH profile 后 fieldManualEdits 未登记手填值');
  addStep('手填 court 并登记 fieldManualEdits', { field: 'court', manualValueLength: manualValue.length });

  const conflict = await app.inject({
    method: 'POST',
    url: `/api/cases/${encodeURIComponent(caseId)}/profile-candidates/${encodeURIComponent(target.id)}/accept`,
    headers: HEADERS,
    payload: { decidedBy: 'B1真实冒烟' }
  });
  if (conflict.statusCode !== 409) fail(`手填冲突应返回 409，实际 HTTP ${conflict.statusCode}：${conflict.body}`);
  const conflictBody = conflict.json() as { code?: string; field?: string; error?: string };
  if (conflictBody.code !== 'PROFILE_FIELD_MANUALLY_EDITED') fail(`409 错误码不符：${JSON.stringify(conflictBody)}`);
  const profileAfterConflict = (await app.inject({ method: 'GET', url: `/api/cases/${encodeURIComponent(caseId)}`, headers: HEADERS })).json() as { profile: { court: string } };
  if (profileAfterConflict.profile.court !== manualValue) fail('409 后手填值被改动，违反零写入保护');
  addStep('未显式覆盖时手填冲突 409 且零写入', { code: conflictBody.code, field: conflictBody.field });

  const accept = await app.inject({
    method: 'POST',
    url: `/api/cases/${encodeURIComponent(caseId)}/profile-candidates/${encodeURIComponent(target.id)}/accept`,
    headers: HEADERS,
    payload: { overwriteManual: true, decidedBy: 'B1真实冒烟' }
  });
  if (accept.statusCode !== 200) fail(`显式覆盖采纳失败：HTTP ${accept.statusCode} ${accept.body}`);
  const acceptBody = accept.json() as { candidate?: { status?: string }; profile?: Record<string, string> };
  // 共享视图把落库 accepted 映射为 confirmed，两者同义（见 profileCandidates.toProfileCandidateView）。
  if (!['confirmed', 'accepted'].includes(acceptBody.candidate?.status || '') || acceptBody.profile?.[target.field] !== target.value) {
    fail('显式覆盖采纳后候选状态或案件字段未更新');
  }
  addStep('显式 overwriteManual 采纳成功', { candidateId: target.id, field: target.field, overwrittenManual: true });

  const persistedValue = `重启后仍保留的手填值-${Date.now()}`;
  const finalManual = await app.inject({
    method: 'PATCH',
    url: `/api/cases/${encodeURIComponent(caseId)}/profile`,
    headers: HEADERS,
    payload: { court: persistedValue }
  });
  if (finalManual.statusCode !== 200) fail(`写入手填持久化值失败：HTTP ${finalManual.statusCode}`);
  addStep('写入重启前手填值', { field: 'court' });

  await app.close();
  app = null;

  app = await createApp();
  const afterRestartCase = await app.inject({ method: 'GET', url: `/api/cases/${encodeURIComponent(caseId)}`, headers: HEADERS });
  if (afterRestartCase.statusCode !== 200) fail(`重启后读取案件失败：HTTP ${afterRestartCase.statusCode}`);
  const afterRestartProfile = (afterRestartCase.json() as { profile: { court: string } }).profile;
  const afterEdits = readProfileFieldManualEdits(caseId);
  if (afterRestartProfile.court !== persistedValue) fail('重启后案件概况的 court 未保留手填值');
  if (afterEdits.court?.value !== persistedValue) fail('重启后 fieldManualEdits.court 未保留');
  const finalCandidates = (await app.inject({
    method: 'GET', url: `/api/cases/${encodeURIComponent(caseId)}/profile-candidates?status=confirmed`, headers: HEADERS
  })).json() as { candidates: Array<{ id: string; status: string }> };
  if (!finalCandidates.candidates.some((item) => item.id === target.id && ['confirmed', 'accepted'].includes(item.status))) {
    fail('重启后已采纳候选记录未保留');
  }
  addStep('关闭并重启应用后手填账本、手填值与已采纳候选仍在', {
    fieldManualEditsKeys: Object.keys(afterEdits),
    persistedCourtMatches: afterRestartProfile.court === persistedValue,
    acceptedCandidateStillPresent: true
  });

  report.model = runtimeConfig.chatProvider;
  report.ok = true;
  report.finishedAt = new Date().toISOString();
} catch (error) {
  report.ok = false;
  report.error = error instanceof Error ? error.message : String(error);
  report.finishedAt = new Date().toISOString();
  exitCode = 1;
} finally {
  try { if (app) await app.close(); } catch { /* ignore */ }
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf-8');
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
  try { fs.rmSync(privateRoot, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(JSON.stringify({ ok: report.ok === true, reportPath, error: report.error, steps: report.steps, model: report.model }, null, 2));
process.exit(exitCode);
