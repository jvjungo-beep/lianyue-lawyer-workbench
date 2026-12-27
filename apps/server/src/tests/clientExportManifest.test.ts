/**
 * 改进项 08：客户版必须预览实际清单，生成与发送分开，Word/JPG/登记分列回执。
 * 覆盖 08-A（预览逐条清单且不含内部字段）、08-B（无计划/清单变化/跨案/目录变化拒绝）、
 * 08-C（Word 成功 JPG 失败后单独补时间轴，不重复生成 Word，过期停止）。
 */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { removeTempDir } from './helpers/winCompat.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'client-export-manifest-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'storage');
process.env.COLLAB_MODE = 'local';

const { runtimeConfig } = await import('../config.js');
const { closeDb, getDb } = await import('../db.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { createLawyer } = await import('../lawyerService.js');
const { addCaseLog } = await import('../caseLogService.js');
const {
  createClientExportPlan,
  executeClientExport,
  retryClientExportTimeline
} = await import('../modules/teamCollab/clientExportService.js');
const { WORK_LOG_EXPORT_FOLDER } = await import('../caseLogExporter.js');

let caseId = '';
let rootPath = '';
let lawyerId = '';

beforeEach(async () => {
  await closeAllCaseWatchers();
  closeDb();
  runtimeConfig.caseStorageRoot = fs.mkdtempSync(path.join(sandbox, 'fixture-'));
  fs.mkdirSync(runtimeConfig.caseStorageRoot, { recursive: true });
  getDb();
  lawyerId = createLawyer({ name: '内部署名律师', phone: '', title: '律师', isDefault: true }).id;
  const created = createNewCase({ caseName: '甲案客户汇报合成', caseNumber: '（2026）合成2001号' });
  caseId = created.profile.caseId;
  rootPath = created.rootPath;
  addCaseLog(caseId, { date: '2026-12-20', content: '提交起诉材料并完成立案。', operationId: 'export-log-1', authorId: lawyerId });
  addCaseLog(caseId, { date: '2026-12-21', content: '与对方代理人核对付款金额。', operationId: 'export-log-2', authorId: lawyerId });
  addCaseLog(caseId, { date: '2026-12-21', content: '与对方代理人核对付款金额。', operationId: 'export-log-3', authorId: lawyerId });
});

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(sandbox);
});

function confirmedFromPlan(plan: { entries?: Array<{ logId: string; content: string }> }) {
  return (plan.entries || []).map((entry) => ({ logId: entry.logId, included: true, clientContent: entry.content }));
}

const rendererOk = async ({ outputPath, entries }: { outputPath: string; entries: Array<{ workDate: string; content: string }> }) => {
  assert.ok(entries.length > 0);
  fs.writeFileSync(outputPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
};

test('08-A 预览展示案名案号、来源、日期范围、逐条实际对客文本、排除项与疑似重复项', async () => {
  const plan = await createClientExportPlan({ caseId, scope: 'private', destinationId: `case-client-report:${caseId}` });
  assert.equal(plan.caseName, '甲案客户汇报合成');
  assert.equal(plan.caseNumber, '（2026）合成2001号');
  assert.equal(plan.source, 'local');
  assert.deepEqual(plan.dateRange, { from: '2026-12-20', to: '2026-12-21' });
  assert.deepEqual(plan.formats, ['docx', 'jpg']);
  assert.equal(plan.entries?.length, 3);
  assert.ok(plan.entries?.every((entry) => entry.date && entry.content && entry.logId));
  assert.ok(plan.entries?.every((entry) => !('authorName' in entry) && !('authorId' in entry)), '预览清单不含署名等内部字段');
  assert.ok(plan.shareScopeLabel && plan.destinationLabel);
  assert.equal(plan.suspectedDuplicates?.length, 1, '同日同内容疑似重复需提示');
  assert.equal(plan.suspectedDuplicates?.[0].logIds.length, 2);
  assert.ok(plan.exclusions.some((item) => item.code === 'private_scope'));
});

test('08-B 无确认清单、清单变化、跨案计划与目录变化均拒绝且不产文件', async () => {
  const plan = await createClientExportPlan({ caseId, scope: 'private', destinationId: `case-client-report:${caseId}` });
  const target = path.join(rootPath, WORK_LOG_EXPORT_FOLDER);

  await assert.rejects(
    () => executeClientExport({ caseId, planId: plan.planId, operationId: 'op-no-confirm', timelineRenderer: rendererOk }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 400 && error.code === 'EXPORT_MANIFEST_REQUIRED'
  );
  await assert.rejects(
    () => executeClientExport({ caseId, planId: plan.planId, operationId: 'op-bad-digest', confirmedManifestDigest: 'wrong', timelineRenderer: rendererOk }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'EXPORT_MANIFEST_CHANGED'
  );
  assert.equal(fs.existsSync(target), false, '拒绝路径不得产文件');

  // 跨案计划。
  const other = createNewCase({ caseName: '乙案其他案件' });
  await assert.rejects(
    () => executeClientExport({ caseId: other.profile.caseId, planId: plan.planId, operationId: 'op-cross', confirmedManifestDigest: plan.manifestDigest, timelineRenderer: rendererOk }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'EXPORT_SCOPE_CHANGED'
  );

  // 预览后日志内容变化：旧计划停止，不能混用新版。
  addCaseLog(caseId, { date: '2026-12-22', content: '新增工作内容。', operationId: 'export-log-new', authorId: lawyerId });
  await assert.rejects(
    () => executeClientExport({ caseId, planId: plan.planId, operationId: 'op-stale', confirmedManifestDigest: plan.manifestDigest, timelineRenderer: rendererOk }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'EXPORT_SNAPSHOT_CHANGED'
  );

  // 目录或挂载变化。
  const fresh = await createClientExportPlan({ caseId, scope: 'private', destinationId: `case-client-report:${caseId}` });
  fs.renameSync(rootPath, `${rootPath}-moved`);
  await assert.rejects(
    () => executeClientExport({ caseId, planId: fresh.planId, operationId: 'op-moved', confirmedManifestDigest: fresh.manifestDigest, timelineRenderer: rendererOk }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'EXPORT_DESTINATION_CHANGED'
  );
});

test('08-C Word 成功 JPG 失败后单独补时间轴，Word 只有一份且过期计划停止', async () => {
  const plan = await createClientExportPlan({ caseId, scope: 'private', destinationId: `case-client-report:${caseId}` });
  const failingJpg = async () => { throw new Error('模拟时间轴渲染失败'); };
  const first = await executeClientExport({
    caseId, planId: plan.planId, operationId: 'op-word-ok-jpg-fail',
    confirmedManifestDigest: plan.manifestDigest, confirmedEntries: confirmedFromPlan(plan), timelineRenderer: failingJpg
  });
  assert.equal(first.wordDocument.id.length > 0, true);
  assert.equal(first.timelineDocument, null);
  assert.match(first.warning || '', /Word 已生成/);
  assert.equal(first.state, 'partial');
  assert.equal(first.steps?.word?.state, 'committed');
  assert.equal(first.steps?.jpg?.state, 'not_applied');
  const target = path.join(rootPath, WORK_LOG_EXPORT_FOLDER);
  assert.equal(fs.readdirSync(target).filter((name) => name.endsWith('.docx')).length, 1);
  assert.equal(fs.readdirSync(target).filter((name) => name.endsWith('.jpg')).length, 0);

  // 回读实际 Word：包含对客文本，不含署名等内部字段。
  const docx = unzipSync(fs.readFileSync(path.join(target, first.wordDocument.fileName)));
  const xml = Buffer.from(docx['word/document.xml']).toString('utf8');
  assert.match(xml, /提交起诉材料并完成立案/);
  assert.match(xml, /与对方代理人核对付款金额/);
  assert.doesNotMatch(xml, /内部署名律师/);

  // 单独补时间轴：复用同一快照与原 Word，不生成第二份 Word。
  const retried = await retryClientExportTimeline({
    caseId, planId: plan.planId, operationId: 'op-word-ok-jpg-fail', timelineRenderer: rendererOk
  });
  assert.equal(retried.wordDocument.id, first.wordDocument.id, 'Word 摘要与原件未变');
  assert.ok(retried.timelineDocument);
  assert.equal(retried.steps?.jpg?.state, 'committed');
  assert.equal(fs.readdirSync(target).filter((name) => name.endsWith('.docx')).length, 1, '只有一份 Word');
  assert.equal(fs.readdirSync(target).filter((name) => name.endsWith('.jpg')).length, 1);

  // 再次补图：已有 JPG 直接返回，不重复生成。
  const again = await retryClientExportTimeline({
    caseId, planId: plan.planId, operationId: 'op-word-ok-jpg-fail', timelineRenderer: rendererOk
  });
  assert.equal(again.timelineDocument?.id, retried.timelineDocument?.id);

  // 计划过期：补图停止，不复用新版数据。
  const plan2 = await createClientExportPlan({ caseId, scope: 'private', destinationId: `case-client-report:${caseId}` });
  const failed2 = await executeClientExport({
    caseId, planId: plan2.planId, operationId: 'op-expired-timeline',
    confirmedManifestDigest: plan2.manifestDigest, confirmedEntries: confirmedFromPlan(plan2), timelineRenderer: failingJpg
  });
  assert.equal(failed2.timelineDocument, null);
  getDb().prepare("UPDATE collab_jobs SET plan_json=? WHERE job_id=?")
    .run(JSON.stringify({ ...JSON.parse((getDb().prepare('SELECT plan_json FROM collab_jobs WHERE job_id=?').get(plan2.planId) as { plan_json: string }).plan_json), expiresAt: new Date(Date.now() - 1000).toISOString() }), plan2.planId);
  await assert.rejects(
    () => retryClientExportTimeline({ caseId, planId: plan2.planId, operationId: 'op-expired-timeline', timelineRenderer: rendererOk }),
    /过期/
  );

  // 旧的无计划直出接口已关闭：路由层要求 operationId/planId/confirmedManifestDigest。
  const routeSource = fs.readFileSync(new URL('../routes/teamCollab.ts', import.meta.url), 'utf8');
  assert.match(routeSource, /EXPORT_PLAN_REQUIRED/);
  assert.doesNotMatch(routeSource, /: await exportCaseWorkLogs\(\{/);
});

test('P0-08 内部记录不进客户版；逐条确认/编辑对客文本；Word 凭据变化阻止补图', async () => {
  addCaseLog(caseId, {
    date: '2026-12-22', content: '内部判断：对方证据存在重大漏洞，下一步调整策略。',
    operationId: 'internal-log-1', authorId: lawyerId, clientVisible: false
  });
  addCaseLog(caseId, {
    date: '2026-12-22', content: '已与客户沟通。内部判断需进一步核实。',
    operationId: 'review-log-1', authorId: lawyerId
  });
  const internalLog = addCaseLog(caseId, {
    date: '2026-12-22', content: '隐蔽内部底稿', operationId: 'internal-log-2', authorId: lawyerId, clientVisible: false
  });
  const plan = await createClientExportPlan({ caseId, scope: 'private', destinationId: `case-client-report:${caseId}` });
  const ids = (plan.entries || []).map((entry) => entry.logId);
  assert.equal(plan.entries?.some((entry) => entry.content.includes('对方证据存在重大漏洞')), false, '内部记录不应出现在客户版清单');
  assert.ok(plan.exclusions.some((item) => item.code === 'internal_logs' && item.count === 2));
  const reviewEntry = plan.entries?.find((entry) => entry.content.includes('内部判断需进一步核实'));
  assert.equal(reviewEntry?.needsReview, true, '含内部表述的条目需逐条核实');
  const duplicateEntry = plan.entries?.find((entry) => entry.date === '2026-12-21');
  assert.equal(duplicateEntry?.needsReview, true, '疑似重复条目需逐条核实');
  // 计划外/内部条目即使被客户端强行指定也不能进入。
  await assert.rejects(
    () => executeClientExport({
      caseId, planId: plan.planId, operationId: 'op-internal-include',
      confirmedManifestDigest: plan.manifestDigest,
      confirmedEntries: [
        ...(plan.entries || []).map((entry) => ({ logId: entry.logId, included: false })),
        { logId: internalLog.id, included: true }
      ],
      timelineRenderer: rendererOk
    }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'EXPORT_INTERNAL_CONTENT_BLOCKED'
  );
  // 缺少逐条确认时报错。
  await assert.rejects(
    () => executeClientExport({
      caseId, planId: plan.planId, operationId: 'op-missing-confirm',
      confirmedManifestDigest: plan.manifestDigest, timelineRenderer: rendererOk
    }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 400 && error.code === 'EXPORT_CONFIRMATION_REQUIRED'
  );
  // 逐条确认：排除疑似重复项、编辑对客文本后生成，实际 Word 仅含确认内容。
  const confirmedEntries = (plan.entries || []).map((entry) => {
    if (entry.date === '2026-12-21') return { logId: entry.logId, included: false };
    if (entry.content.includes('内部判断需进一步核实')) {
      return { logId: entry.logId, included: true, clientContent: '已与客户沟通后续安排。' };
    }
    return { logId: entry.logId, included: true, clientContent: entry.content };
  });
  const result = await executeClientExport({
    caseId, planId: plan.planId, operationId: 'op-selected-export',
    confirmedManifestDigest: plan.manifestDigest, confirmedEntries, timelineRenderer: async () => { throw new Error('模拟时间轴渲染失败'); }
  });
  const target = path.join(rootPath, WORK_LOG_EXPORT_FOLDER);
  const wordXml = Buffer.from(unzipSync(fs.readFileSync(path.join(target, result.wordDocument.fileName)))['word/document.xml']).toString('utf8');
  assert.match(wordXml, /已与客户沟通后续安排/);
  assert.doesNotMatch(wordXml, /内部判断/);
  assert.doesNotMatch(wordXml, /对方证据存在重大漏洞/);
  assert.equal(ids.length > 0, true);

  // 原 Word 被移走：补图必须停止且不得重新生成 Word。
  fs.rmSync(path.join(target, result.wordDocument.fileName), { force: true });
  await assert.rejects(
    () => retryClientExportTimeline({
      caseId, planId: plan.planId, operationId: 'op-selected-export', timelineRenderer: rendererOk
    }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'WORD_CREDENTIAL_MISSING'
  );
  assert.equal(fs.readdirSync(target).filter((name) => name.endsWith('.docx')).some((name) => name.includes('op-selected-export')), false);
});

test('P0-06 补图不得回退未筛选日志清单；旧 JPG 存在也必须先核验原 Word', async () => {
  const plan = await createClientExportPlan({ caseId, scope: 'private', destinationId: `case-client-report:${caseId}` });
  const ok = await executeClientExport({
    caseId, planId: plan.planId, operationId: 'op-guard-timeline',
    confirmedManifestDigest: plan.manifestDigest, confirmedEntries: confirmedFromPlan(plan), timelineRenderer: rendererOk
  });
  assert.ok(ok.wordDocument && ok.timelineDocument);
  const target = path.join(rootPath, WORK_LOG_EXPORT_FOLDER);
  // 旧 JPG 仍在且摘要匹配，但原 Word 被移走：不得直接返回旧 JPG 成功。
  fs.rmSync(path.join(target, ok.wordDocument.fileName), { force: true });
  await assert.rejects(
    () => retryClientExportTimeline({ caseId, planId: plan.planId, operationId: 'op-guard-timeline', timelineRenderer: rendererOk }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'WORD_CREDENTIAL_MISSING'
  );
  // 历史任务缺少已确认的 selectedLogs：fail-closed，不得回退到 plan.logs（可能含内部记录）。
  const job = getDb().prepare("SELECT job_id, plan_json FROM collab_jobs WHERE operation_id=? AND kind='client-export'")
    .get('op-guard-timeline') as { job_id: string; plan_json: string };
  const jobPlan = JSON.parse(job.plan_json) as Record<string, unknown>;
  delete jobPlan.selectedLogs;
  getDb().prepare('UPDATE collab_jobs SET plan_json=? WHERE job_id=?').run(JSON.stringify(jobPlan), job.job_id);
  await assert.rejects(
    () => retryClientExportTimeline({ caseId, planId: plan.planId, operationId: 'op-guard-timeline', timelineRenderer: rendererOk }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'EXPORT_MANIFEST_MISSING'
  );
});


test('A3 案名含双引号与单引号时客户版 Word 导出回读仍通过', async () => {
  const quoted = createNewCase({ caseName: '甲"乙\'丙案件' });
  addCaseLog(quoted.profile.caseId, {
    date: '2026-12-20', content: '核对合同条款并提交法院。', operationId: 'quoted-log-1', authorId: lawyerId
  });
  const plan = await createClientExportPlan({
    caseId: quoted.profile.caseId, scope: 'private', destinationId: `case-client-report:${quoted.profile.caseId}`
  });
  const result = await executeClientExport({
    caseId: quoted.profile.caseId, planId: plan.planId, operationId: 'op-quoted-case',
    confirmedManifestDigest: plan.manifestDigest, confirmedEntries: confirmedFromPlan(plan), timelineRenderer: rendererOk
  });
  assert.ok(result.wordDocument);
  assert.equal(result.state, 'committed');
});


test('M2.4 V2 个人空间客户版：默认不对客内部标记零进入成品；改不可对客旧计划失效；目标置换拒绝；补图撤权拦截', async () => {
  const { WorkLogV2Simulator } = await import('./helpers/workLogV2Simulator.js');
  const { bindWorkLogProfileFromCentral, syncWorkLogProfileV2 } = await import('../modules/teamCollab/logSyncV2.js');
  const { upsertCaseLinkV2, getProfilePublicV2 } = await import('../modules/teamCollab/logLocalStoreV2.js');
  const { enqueueWorkLogUpdateV2 } = await import('../modules/teamCollab/logOutboxV2.js');
  const {
    createV2ClientExportPlan, executeV2ClientExport, retryV2ClientExportTimeline
  } = await import('../modules/teamCollab/clientExportService.js');
  const previousRoot = process.env.TEAM_COLLAB_DATA_ROOT;
  const v2Root = path.join(sandbox, `v2-collab-${Date.now()}`);
  process.env.TEAM_COLLAB_DATA_ROOT = v2Root;
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'export-sim' });
  const internalMarker = '内部测试标记-绝不出现在成品-A1';
  const visible1 = sim.seedLog({ portableCaseId: 'sim-export-case', logId: 'export-log-1', logDate: '2026-12-20', content: '对客合成正文-已完成立案', clientVisible: true });
  sim.seedLog({ portableCaseId: 'sim-export-case', logId: 'export-log-2', logDate: '2026-12-21', content: internalMarker, clientVisible: false });
  const visible3 = sim.seedLog({ portableCaseId: 'sim-export-case', logId: 'export-log-3', logDate: '2026-12-22', content: '对客合成正文-核对证据', clientVisible: true });
  await sim.start();
  try {
    const token = sim.addDevice('export-device');
    const bound = await bindWorkLogProfileFromCentral(getDb(), {
      baseUrl: sim.url, workspaceId: sim.workspaceId, token, deviceId: 'export-device'
    });
    const profileId = bound.profile.profileId;
    await syncWorkLogProfileV2(getDb(), profileId);
    upsertCaseLinkV2(getDb(), { profileId, localCaseId: caseId, portableCaseId: 'sim-export-case', confirmed: true });
    const target = path.join(rootPath, WORK_LOG_EXPORT_FOLDER);

    // 预览只含已批准对客记录；内部记录被中央排除且不计入正文。
    const plan1 = await createV2ClientExportPlan({ profileId, caseId, destinationId: `case-client-report:${caseId}` });
    assert.equal(plan1.entryCount, 2);
    assert.deepEqual(plan1.entries?.map((entry) => entry.logId).sort(), ['export-log-1', 'export-log-3']);
    assert.equal(JSON.stringify(plan1).includes(internalMarker), false, '预览清单不得泄露内部正文');
    assert.ok(plan1.exclusions.some((item) => item.code === 'internal_logs' && item.count === 1));

    const result = await executeV2ClientExport({
      profileId, caseId, planId: plan1.planId, operationId: 'v2-export-op-1',
      confirmedManifestDigest: plan1.manifestDigest, confirmedEntries: confirmedFromPlan(plan1), timelineRenderer: rendererOk
    });
    assert.equal(result.steps?.word?.state, 'committed');
    assert.equal(result.steps?.jpg?.state, 'committed');
    const docxFiles = fs.readdirSync(target).filter((name) => name.endsWith('.docx')).sort();
    const allXml = docxFiles.map((name) => Buffer.from(unzipSync(fs.readFileSync(path.join(target, name)))['word/document.xml']).toString('utf8')).join('\n');
    assert.match(allXml, /对客合成正文-已完成立案/);
    assert.match(allXml, /对客合成正文-核对证据/);
    assert.equal(allXml.includes(internalMarker), false, '内部测试标记在成品 Word 中命中数必须为零');

    // 旧导出入口对已接管 V2 案件封闭。
    await assert.rejects(
      () => createClientExportPlan({ caseId, scope: 'private', destinationId: `case-client-report:${caseId}` }),
      (error: { code?: string }) => error.code === 'V2_AGENT_DISABLED'
    );

    // 目标置换：确认清单夹带计划外条目必须拒绝。
    const plan2 = await createV2ClientExportPlan({ profileId, caseId, destinationId: `case-client-report:${caseId}` });
    const beforeFiles = fs.readdirSync(target).length;
    await assert.rejects(
      () => executeV2ClientExport({
        profileId, caseId, planId: plan2.planId, operationId: 'v2-export-swap',
        confirmedManifestDigest: plan2.manifestDigest,
        confirmedEntries: [...confirmedFromPlan(plan2), { logId: 'outside-log', included: true, clientContent: '越权条目' }],
        timelineRenderer: rendererOk
      }),
      (error: { code?: string }) => error.code === 'EXPORT_MANIFEST_CHANGED'
    );
    assert.equal(fs.readdirSync(target).length, beforeFiles, '目标置换拒绝后不得产文件');

    // 预览后改为不可对客：旧计划立即失效，不重新混用新版。
    await enqueueWorkLogUpdateV2(getDb(), profileId, {
      logId: 'export-log-1', expectedRevision: sim.getLog('export-log-1')!.revision,
      clientVisible: false, operationId: `v2-unmark-${Date.now()}`
    });
    await assert.rejects(
      () => executeV2ClientExport({
        profileId, caseId, planId: plan2.planId, operationId: 'v2-export-stale',
        confirmedManifestDigest: plan2.manifestDigest, confirmedEntries: confirmedFromPlan(plan2), timelineRenderer: rendererOk
      }),
      (error: { code?: string }) => error.code === 'EXPORT_INTERNAL_CONTENT_BLOCKED'
    );
    assert.equal(fs.readdirSync(target).length, beforeFiles, '内部标志变化后旧计划零生成');

    // 补图撤权：Word 已生成、JPG 失败后，日志改为不可对客，补图必须先失败且不重复生成 Word。
    const plan3 = await createV2ClientExportPlan({ profileId, caseId, destinationId: `case-client-report:${caseId}` });
    assert.deepEqual(plan3.entries?.map((entry) => entry.logId), ['export-log-3']);
    const failingJpg = async () => { throw new Error('模拟时间轴失败'); };
    const partial = await executeV2ClientExport({
      profileId, caseId, planId: plan3.planId, operationId: 'v2-export-op-partial',
      confirmedManifestDigest: plan3.manifestDigest, confirmedEntries: confirmedFromPlan(plan3), timelineRenderer: failingJpg
    });
    assert.equal(partial.state, 'partial');
    assert.ok(partial.wordDocument);
    const jpgBefore = fs.readdirSync(target).filter((name) => name.endsWith('.jpg')).length;
    const docxBefore = fs.readdirSync(target).filter((name) => name.endsWith('.docx')).length;
    await enqueueWorkLogUpdateV2(getDb(), profileId, {
      logId: 'export-log-3', expectedRevision: sim.getLog('export-log-3')!.revision,
      clientVisible: false, operationId: `v2-unmark-3-${Date.now()}`
    });
    await assert.rejects(
      () => retryV2ClientExportTimeline({ profileId, caseId, planId: plan3.planId, operationId: 'v2-export-op-partial', timelineRenderer: rendererOk }),
      (error: { code?: string }) => error.code === 'EXPORT_INTERNAL_CONTENT_BLOCKED'
    );
    assert.equal(fs.readdirSync(target).filter((name) => name.endsWith('.jpg')).length, jpgBefore, '撤权后不得补 JPG');
    assert.equal(fs.readdirSync(target).filter((name) => name.endsWith('.docx')).length, docxBefore, '不得重复生成 Word');
    void visible1;
    void visible3;
    void getProfilePublicV2;
  } finally {
    await sim.stop();
    process.env.TEAM_COLLAB_DATA_ROOT = previousRoot;
  }
});
