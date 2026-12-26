/**
 * 改进项 07：文件落地与每一项提醒各有回执。
 * 覆盖 07-A（缺送达日登记为待核实、重复原件复用且只一条提醒）、
 * 07-B（部分提醒失败逐项可见、单步补办不重复成功项，重复补两次仍一条）、
 * 07-C（文件写入失败不建关联提醒；共享总控结果不明只核对）。
 */
import test, { after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'intake-commit-steps-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'storage');

const { runtimeConfig } = await import('../config.js');
const { closeDb, getDb } = await import('../db.js');
const { computeSha256, createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const {
  commitIntakeAssignments,
  getIntakeCommitOperation,
  retryIntakeCommitStep
} = await import('../intakeEngine.js');

beforeEach(async () => {
  await closeAllCaseWatchers();
  mock.restoreAll();
  closeDb();
  runtimeConfig.caseStorageRoot = fs.mkdtempSync(path.join(sandbox, 'fixture-'));
  fs.mkdirSync(runtimeConfig.caseStorageRoot, { recursive: true });
  getDb();
});

after(async () => {
  await closeAllCaseWatchers();
  mock.restoreAll();
  closeDb();
  await removeTempDir(sandbox);
});

const JUDGMENT_TEXT = '广东省深圳市龙岗区人民法院民事判决书。判决如下：被告于十日内支付货款。如不服本判决，可以在判决书送达之日起十五日内向本院递交上诉状。';
const RAW = Buffer.from('%PDF-1.7\nsynthetic judgment body\n%%EOF');

function seedJudgmentBundle(intakeId: string, caseId: string, caseName: string): void {
  const stagingDir = path.join(runtimeConfig.caseStorageRoot, '.intake_staging', intakeId);
  fs.mkdirSync(stagingDir, { recursive: true });
  fs.writeFileSync(path.join(stagingDir, '合成判决书.pdf'), RAW);
  const bundle = {
    item: {
      intakeId,
      originalFileName: '合成判决书.pdf',
      ext: '.pdf',
      sizeBytes: RAW.length,
      pageCount: 1,
      parseStatus: 'ready',
      docType: '民事一审判决书',
      docDate: '2026-12-01',
      summary: '合成判决书',
      suggestedFileName: '合成判决书.pdf',
      targetFolderPath: '04_法院程序文件/03_裁定书与判决书',
      matchConfidence: 1,
      matchReason: '合成测试',
      matchedCaseId: caseId,
      matchedCaseName: caseName,
      matchMethod: 'manual',
      extractedCaseNumber: '',
      extractedCourt: '',
      extractedParties: [],
      extractedCauseOfAction: '',
      status: 'staged',
      hearing: {
        eventType: '开庭', title: '一审开庭', eventDate: '2027-01-10', eventTime: '09:30', place: '第一法庭',
        sourcePage: 1, quote: '开庭时间', candidateId: 'hearing_fixed_1'
      },
      preservationExpiries: [
        { eventDate: '2027-05-27', quote: '冻结银行存款到期日', sourcePage: 1, propertySummary: '银行存款', candidateId: 'pres_fixed_1' },
        { eventDate: '2027-05-27', quote: '查封房产到期日', sourcePage: 1, propertySummary: '房产', candidateId: 'pres_fixed_2' }
      ]
    },
    rawFileName: '合成判决书.pdf',
    mimeType: 'application/pdf',
    sha256: computeSha256(RAW),
    pages: [{ pageNumber: 1, text: JUDGMENT_TEXT }]
  };
  fs.writeFileSync(path.join(stagingDir, 'bundle.json'), JSON.stringify(bundle));
}

test('07-A 缺实际送达日登记为待核实；重复原件复用且只保留一份提醒', async () => {
  const { profile } = createNewCase({ caseName: '送达日待核实合成案' });
  seedJudgmentBundle('intake_judgment_a', profile.caseId, profile.caseName);
  const deadlineRows = () => getDb().prepare('SELECT event_type, title, event_date, operation_id, property_summary FROM deadlines WHERE case_id=? ORDER BY created_at')
    .all(profile.caseId) as Array<Record<string, unknown>>;
  const first = await commitIntakeAssignments([{
    intakeId: 'intake_judgment_a',
    caseId: profile.caseId,
    targetFolderPath: '04_法院程序文件/03_裁定书与判决书',
    fileName: '合成判决书.pdf',
    confirmHearing: true,
    confirmPreservation: true,
    operationId: 'op-judgment-1'
  }]);
  const result = first.results[0];
  assert.equal(result.ok, true, result.error);
  assert.equal(result.fileState, 'committed');
  assert.equal(result.operationId, 'op-judgment-1');
  const appealStep = result.steps?.find((step) => step.kind === 'appeal');
  assert.equal(appealStep?.state, 'committed');
  assert.equal(appealStep?.dateStatus, 'needs_review', '缺少实际送达日标记为待核实');
  assert.match(appealStep?.title || '', /待确认送达日/);
  assert.doesNotMatch(appealStep?.title || '', /2026-12-01/, '未用落款日或文书日期代填');
  // 同日两项不同对象保全分别登记，不合并。
  const preservationSteps = result.steps?.filter((step) => step.kind === 'preservation') || [];
  assert.equal(preservationSteps.length, 2);
  assert.notEqual(preservationSteps[0].candidateId, preservationSteps[1].candidateId);
  assert.deepEqual(preservationSteps.map((step) => step.state), ['committed', 'committed']);
  const rows = deadlineRows();
  assert.equal(rows.filter((row) => row.event_type === '保全到期').length, 2, '同日不同对象两项保全分别登记');
  assert.equal(rows.filter((row) => row.event_type === '开庭').length, 1);
  assert.equal(rows.filter((row) => row.event_type === '上诉').length, 1);

  // 再次提交重复原件：复用同一 docId，提醒全部 already_exists，不新增。
  seedJudgmentBundle('intake_judgment_a2', profile.caseId, profile.caseName);
  const second = await commitIntakeAssignments([{
    intakeId: 'intake_judgment_a2',
    caseId: profile.caseId,
    targetFolderPath: '04_法院程序文件/03_裁定书与判决书',
    fileName: '合成判决书.pdf',
    confirmHearing: true,
    confirmPreservation: true,
    operationId: 'op-judgment-2'
  }]);
  const dup = second.results[0];
  assert.equal(dup.ok, true, dup.error);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.fileState, 'reused');
  assert.equal(dup.docId, result.docId, '复用同一原件 ID');
  assert.equal(deadlineRows().length, rows.length, '重复原件不新增提醒');
  assert.ok((dup.steps || []).filter((step) => step.kind !== 'file').every((step) => step.state === 'already_exists'));
});

test('07-B 两项提醒失败逐项可见，单步补办只重做失败项，补两次仍只新增一条', async () => {
  const { profile } = createNewCase({ caseName: '部分失败补办合成案' });
  seedJudgmentBundle('intake_steps_1', profile.caseId, profile.caseName);
  let failEnabled = true;
  const written: Array<Record<string, unknown>> = [];
  const flakyWriter = (input: Record<string, unknown>) => {
    if (failEnabled && (input.eventType === '上诉' || input.propertySummary === '房产')) {
      throw new Error('模拟提醒写入失败');
    }
    written.push(input);
    return { id: `dl_${written.length}` };
  };
  const first = await commitIntakeAssignments([{
    intakeId: 'intake_steps_1',
    caseId: profile.caseId,
    targetFolderPath: '04_法院程序文件/03_裁定书与判决书',
    fileName: '合成判决书.pdf',
    confirmHearing: true,
    confirmPreservation: true,
    operationId: 'op-steps-1'
  }], flakyWriter as never);
  const result = first.results[0];
  assert.equal(result.ok, true, '文件与开庭成功不因提醒失败变成整体失败');
  assert.equal(result.state, 'partial');
  assert.equal(result.fileState, 'committed');
  const stepOf = (kind: string, candidateId?: string) => result.steps?.find((step) =>
    step.kind === kind && (!candidateId || step.candidateId === candidateId));
  assert.equal(stepOf('file')?.state, 'committed');
  assert.equal(stepOf('hearing')?.state, 'committed');
  assert.equal(stepOf('preservation', 'pres_fixed_1')?.state, 'committed');
  assert.equal(stepOf('preservation', 'pres_fixed_2')?.state, 'not_applied');
  assert.equal(stepOf('appeal')?.state, 'not_applied');
  assert.match(result.preservationError || '', /房产/);
  assert.match(result.appealError || '', /上诉/);
  const docIdBefore = result.docId;
  const originalLogCount = written.length;
  assert.equal(originalLogCount, 2);

  // 关闭重开：冻结计划可从操作记录读回。
  const record = getIntakeCommitOperation('op-steps-1');
  assert.ok(record, '应保存 docId、来源、提醒计划与结果');
  assert.equal(record?.docId, docIdBefore);
  assert.equal(record?.steps.filter((step) => step.state === 'not_applied').length, 2);

  failEnabled = false;
  // 各补两次：第一次成功，第二次只返回已有结果，不重复写入。
  const retryPres1 = await retryIntakeCommitStep('op-steps-1', 'preservation-2', flakyWriter as never);
  assert.equal(retryPres1?.ok, true);
  assert.equal(retryPres1?.state, 'committed');
  const retryPres2 = await retryIntakeCommitStep('op-steps-1', 'preservation-2', flakyWriter as never);
  assert.equal(retryPres2?.state, 'committed');
  const retryAppeal1 = await retryIntakeCommitStep('op-steps-1', 'appeal-1', flakyWriter as never);
  assert.equal(retryAppeal1?.ok, true);
  const retryAppeal2 = await retryIntakeCommitStep('op-steps-1', 'appeal-1', flakyWriter as never);
  assert.equal(retryAppeal2?.state, 'committed');
  // 已成功的步骤再补办不重做。
  const retryHearing = await retryIntakeCommitStep('op-steps-1', 'hearing-1', flakyWriter as never);
  assert.equal(retryHearing?.ok, true);
  assert.equal(retryHearing?.step?.state, 'committed');
  assert.equal(written.length, originalLogCount + 2, '只新增失败的两条提醒');
  assert.equal(written.filter((item) => item.eventType === '上诉').length, 1);
  assert.equal(written.filter((item) => item.propertySummary === '房产').length, 1);
  assert.equal(getIntakeCommitOperation('op-steps-1')?.docId, docIdBefore, '原件 ID 始终一致');
});

test('07-C 文件写入失败不建关联提醒；共享总控结果不明由调用方只提供核对', async () => {
  const { profile } = createNewCase({ caseName: '文件失败零提醒合成案' });
  seedJudgmentBundle('intake_fail_file', profile.caseId, profile.caseName);
  const written: unknown[] = [];
  const originalOpenSync = fs.openSync;
  mock.method(fs, 'openSync', (target: fs.PathLike, ...args: unknown[]) => {
    if (String(target).includes('合成判决书') && String(target).includes('.intake_staging') === false) {
      throw new Error('模拟磁盘写入失败');
    }
    return Reflect.apply(originalOpenSync, fs, [target, ...args]);
  });
  const failed = await commitIntakeAssignments([{
    intakeId: 'intake_fail_file',
    caseId: profile.caseId,
    targetFolderPath: '04_法院程序文件/03_裁定书与判决书',
    fileName: '合成判决书.pdf',
    confirmHearing: true,
    confirmPreservation: true,
    operationId: 'op-fail-file'
  }], ((input: unknown) => { written.push(input); return { id: 'must-not-write' }; }) as never);
  mock.restoreAll();
  const result = failed.results[0];
  assert.equal(result.ok, false);
  assert.equal(result.fileState, 'not_applied');
  assert.equal(result.state, 'not_applied');
  assert.equal(written.length, 0, '文件未落地不得建立任何关联提醒');
  const deadlineCount = (getDb().prepare('SELECT COUNT(*) AS n FROM deadlines WHERE case_id=?').get(profile.caseId) as { n: number }).n;
  assert.equal(deadlineCount, 0);
  const failedRecord = getIntakeCommitOperation('op-fail-file');
  assert.ok(failedRecord, '文件写入前先登记原操作，故障后可回查');
  assert.equal(failedRecord?.steps.find((step) => step.kind === 'file')?.state, 'not_applied');
  assert.equal(failedRecord?.result, undefined);

  // 同操作号换目标必须拒绝，避免重试写入错误案件。
  const other = createNewCase({ caseName: '另一目标案' });
  const mismatch = await commitIntakeAssignments([{
    intakeId: 'intake_fail_file', caseId: other.profile.caseId,
    targetFolderPath: '04_法院程序文件/03_裁定书与判决书',
    fileName: '合成判决书.pdf', confirmHearing: true, operationId: 'op-fail-file'
  }]);
  assert.equal(mismatch.results[0].ok, false);
  assert.match(mismatch.results[0].error || '', /操作号|另一次/);
});

test('P0-07 定位写入结果未知只保留核对不重发；原件指纹变化阻止补办', async () => {
  const { profile } = createNewCase({ caseName: '未知写入与指纹合成案' });
  seedJudgmentBundle('intake_pending_checks', profile.caseId, profile.caseName);
  let appealAttempts = 0;
  const writer = (input: Record<string, unknown>) => {
    if (input.eventType === '上诉') {
      appealAttempts += 1;
      throw Object.assign(new Error('共享总控请求超时，结果不明'), { statusCode: 503, code: 'ETIMEDOUT' });
    }
    return { id: `dl_${String(input.eventType)}` };
  };
  const first = await commitIntakeAssignments([{
    intakeId: 'intake_pending_checks', caseId: profile.caseId,
    targetFolderPath: '04_法院程序文件/03_裁定书与判决书', fileName: '合成判决书.pdf',
    confirmHearing: true, confirmPreservation: true, operationId: 'op-unknown-step'
  }], writer as never);
  const appealStep = first.results[0].steps?.find((step) => step.kind === 'appeal');
  assert.equal(appealStep?.state, 'unknown', '超时/5xx 归为结果未知而非确定未执行');
  const record = getIntakeCommitOperation('op-unknown-step');
  assert.equal(record?.steps.find((step) => step.kind === 'file')?.state, 'committed');
  assert.equal(record?.steps.filter((step) => step.state === 'committed').length, 4, '成功步骤已逐项持久化');

  // 未知步骤补办只返回核对，不调用写入器。
  const retryUnknown = await retryIntakeCommitStep('op-unknown-step', 'appeal-1', writer as never);
  assert.equal(retryUnknown?.ok, false);
  assert.equal(retryUnknown?.state, 'unknown');
  assert.equal(appealAttempts, 1, '未知结果不得自动重发');

  // 确定未生效的步骤，若原件随后被篡改，补办必须停止。
  const second = createNewCase({ caseName: '指纹变化补办案' });
  seedJudgmentBundle('intake_tamper_check', second.profile.caseId, second.profile.caseName);
  let tamperWriterCalls = 0;
  const definiteFailWriter = (input: Record<string, unknown>) => {
    if (input.eventType === '上诉') {
      tamperWriterCalls += 1;
      throw Object.assign(new Error('参数校验失败（确定未写入）'), { statusCode: 400 });
    }
    return { id: `dl2_${String(input.eventType)}` };
  };
  const secondCommit = await commitIntakeAssignments([{
    intakeId: 'intake_tamper_check', caseId: second.profile.caseId,
    targetFolderPath: '04_法院程序文件/03_裁定书与判决书', fileName: '合成判决书.pdf',
    confirmHearing: true, confirmPreservation: true, operationId: 'op-tamper-step'
  }], definiteFailWriter as never);
  const appealNotApplied = secondCommit.results[0].steps?.find((step) => step.kind === 'appeal');
  assert.equal(appealNotApplied?.state, 'not_applied');
  const tamperRecord = getIntakeCommitOperation('op-tamper-step')!;
  const { getDocument, getCaseRow } = await import('../db.js');
  const doc = getDocument(tamperRecord.docId);
  assert.ok(doc);
  const diskPath = path.join(getCaseRow(second.profile.caseId)!.rootPath, ...doc!.relPath.split('/'));
  fs.writeFileSync(diskPath, Buffer.from('%PDF-1.7\ntampered\n%%EOF'));
  const tampered = await retryIntakeCommitStep('op-tamper-step', 'appeal-1', definiteFailWriter as never);
  assert.equal(tampered?.ok, false);
  assert.equal(tampered?.state, 'needs_review');
  assert.equal(tamperWriterCalls, 1, '原件指纹变化后不得再写入提醒');
});

test('P0-05/P0-07 文件步骤崩溃后可只读核验恢复并展开提醒；并发补办不跨 await 持锁', async () => {
  const { profile } = createNewCase({ caseName: '文件恢复与并发补办合成案' });
  seedJudgmentBundle('intake_recover_1', profile.caseId, profile.caseName);
  const first = await commitIntakeAssignments([{
    intakeId: 'intake_recover_1',
    caseId: profile.caseId,
    targetFolderPath: '04_法院程序文件/03_裁定书与判决书',
    fileName: '合成判决书.pdf',
    confirmHearing: true,
    confirmPreservation: true,
    operationId: 'op-recover-1'
  }]);
  assert.equal(first.results[0].ok, true, first.results[0].error);

  // 模拟崩溃停在文件已入卷、提醒尚未展开的状态。
  const record = getIntakeCommitOperation('op-recover-1')!;
  const fileStep = record.steps.find((step) => step.stepId === 'file-1')!;
  record.steps = [{ ...fileStep, state: 'unknown', actions: ['retry_file_verify'] }];
  delete record.result;
  const { saveCommitOperationRecord } = await import('../intakeEngine.js');
  saveCommitOperationRecord(record);

  const recovered = await retryIntakeCommitStep('op-recover-1', 'file-1');
  assert.equal(recovered?.ok, true);
  assert.equal(recovered?.state, 'committed');
  const expanded = recovered?.steps || [];
  assert.ok(expanded.some((step) => step.kind === 'hearing' && step.state === 'not_applied'));
  assert.ok(expanded.some((step) => step.kind === 'preservation'));
  assert.ok(expanded.some((step) => step.kind === 'appeal'));

  // 同一操作/步骤并发补办：进程内互斥，不共用外层写事务，不会触发事务内嵌套错误。
  const { profile: asyncProfile } = createNewCase({ caseName: '并发补办合成案' });
  seedJudgmentBundle('intake_concurrent_1', asyncProfile.caseId, asyncProfile.caseName);
  const { createDeadline } = await import('../workflowService.js');
  let created = 0;
  const asyncWriter = async (input: Parameters<typeof createDeadline>[0]) => {
    await new Promise((resolve) => setTimeout(resolve, 15));
    created += 1;
    return createDeadline(input);
  };
  const committed = await commitIntakeAssignments([{
    intakeId: 'intake_concurrent_1',
    caseId: asyncProfile.caseId,
    targetFolderPath: '04_法院程序文件/03_裁定书与判决书',
    fileName: '合成判决书.pdf',
    confirmHearing: true,
    confirmPreservation: false,
    operationId: 'op-concurrent-1'
  }], asyncWriter);
  const hearingStep = committed.results[0].steps?.find((step) => step.kind === 'hearing');
  assert.equal(hearingStep?.state, 'committed');
  const record2 = getIntakeCommitOperation('op-concurrent-1')!;
  const hearingIndex = record2.steps.findIndex((step) => step.stepId === 'hearing-1');
  record2.steps[hearingIndex] = { ...record2.steps[hearingIndex], state: 'not_applied', message: '模拟失败' };
  // 删除已登记开庭提醒，模拟确实未生效。
  const existingDeadline = record2.reminders.find((item) => item.stepId === 'hearing-1')!;
  getDb().prepare('DELETE FROM deadlines WHERE case_id=? AND operation_id=?').run(asyncProfile.caseId, existingDeadline.operationId);
  saveCommitOperationRecord(record2);
  const beforeCount = created;
  const [a, b] = await Promise.all([
    retryIntakeCommitStep('op-concurrent-1', 'hearing-1', asyncWriter),
    retryIntakeCommitStep('op-concurrent-1', 'hearing-1', asyncWriter)
  ]);
  assert.equal(a?.ok, true);
  assert.equal(b?.ok, true);
  assert.ok(created - beforeCount <= 2, '并发补办最多由幂等键收敛为一条提醒');
  const rows = getDb().prepare('SELECT COUNT(*) AS n FROM deadlines WHERE case_id=? AND event_type=?')
    .get(asyncProfile.caseId, '开庭') as { n: number };
  assert.equal(rows.n, 1, '并发补办只产生一条开庭提醒');
});

test('B2 归档成功且暂存已清理后，同操作号重试直接返回原回执而不误报过期', async () => {
  const { profile } = createNewCase({ caseName: '回包丢失重放合成案' });
  seedJudgmentBundle('intake_replay_1', profile.caseId, profile.caseName);
  const assignment = {
    intakeId: 'intake_replay_1',
    caseId: profile.caseId,
    targetFolderPath: '04_法院程序文件/03_裁定书与判决书',
    fileName: '合成判决书.pdf',
    confirmHearing: true,
    confirmPreservation: true,
    operationId: 'op-replay-after-cleanup'
  };
  const first = await commitIntakeAssignments([assignment]);
  assert.equal(first.results[0].ok, true, first.results[0].error);
  assert.equal(fs.existsSync(path.join(runtimeConfig.caseStorageRoot, '.intake_staging', 'intake_replay_1')), false);
  const replay = await commitIntakeAssignments([assignment]);
  assert.equal(replay.results[0].ok, true, replay.results[0].error);
  assert.equal(replay.results[0].docId, first.results[0].docId);
  assert.equal(replay.results[0].operationId, 'op-replay-after-cleanup');
});
