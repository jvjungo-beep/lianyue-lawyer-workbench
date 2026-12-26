import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { DocumentStructure } from '../wechatChannel/documentIntake.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'appeal-candidate-test-'));
process.env.WECHAT_CHANNEL_DATA_ROOT = path.join(tmpRoot, 'wechat');
process.env.CASE_STORAGE_ROOT = path.join(tmpRoot, 'cases');
process.env.DEEPSEEK_API_KEY = '';

const {
  computeAppealDeadlineDate,
  extractExplicitReceiptDate,
  extractFirstInstanceAppealDeadline,
  isFinalOrAppealJudgmentDoc,
  isFirstInstanceJudgmentDoc,
  todayLocalIso
} = await import('../appealCandidate.js');
const { runDocumentIntake } = await import('../wechatChannel/documentIntake.js');
const { appendCourtIntakeBatch, finalizeCourtIntakeBatch, handlePendingCourtIntakeReply } = await import('../wechatChannel/courtArchive.js');
const { commitIntakeAssignments } = await import('../intakeEngine.js');
const { createDeadline } = await import('../workflowService.js');
const { createNewCase, computeSha256, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb } = await import('../db.js');

const creds = {
  botToken: 'token',
  ilinkBotId: 'bot',
  baseUrl: 'https://example.invalid',
  ilinkUserId: 'user',
  boundAt: new Date().toISOString()
};

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function makeJudgmentStructure(overrides: Partial<DocumentStructure> = {}): DocumentStructure {
  return {
    isCourtDocument: true,
    docType: '民事一审判决书',
    summary: '黄伟俊诉王路民间借贷纠纷一审判决',
    caseNumber: '（2025）粤0307民初50070号',
    court: '深圳市龙岗区人民法院',
    parties: ['黄伟俊', '王路'],
    hearing: { date: null, time: null, place: null, quote: null },
    preservation: {
      explicitExpiryDate: null,
      propertyType: null,
      propertySummary: null,
      court: null,
      notes: null,
      quote: null
    },
    relationAnalysis: '一审民事判决',
    ...overrides
  };
}

test('民事一审判决：仅明确收到/送达判决书日才计算 +15 日，缺失时返回待确认送达日提醒（绝不拿落款/起诉状日期起算）', () => {
  const explicit = extractFirstInstanceAppealDeadline(
    '2026年12月10日收到民事判决书，如不服本判决，可在判决书送达之日起十五日内递交上诉状。',
    { docType: '民事判决书', caseLabel: '黄伟俊诉王路' }
  );
  assert.ok(explicit);
  assert.equal(explicit.receiptDateConfirmed, true);
  assert.equal(explicit.baseDate, '2026-12-10');
  assert.equal(explicit.eventDate, '2026-12-25');
  assert.deepEqual(explicit.remindBeforeDays, [10, 5, 3, 1]);
  assert.match(explicit.notes, /非判决书落款日期/);

  const relativeToday = extractFirstInstanceAppealDeadline('今天收到一审判决，设置15日上诉期待办', {
    now: new Date('2026-12-19T10:00:00')
  });
  assert.ok(relativeToday);
  assert.equal(relativeToday.receiptDateConfirmed, true);
  assert.equal(relativeToday.baseDate, '2026-12-19');
  assert.equal(relativeToday.eventDate, '2027-01-03');

  // 真实判决书开头常见的「收到起诉状」日期绝不能被误认成送达日
  const complaintDateText =
    '本院于2026年10月15日收到原告起诉状。民事判决书。如不服本判决，可以在判决书送达之日起十五日内递交上诉状。';
  assert.equal(extractExplicitReceiptDate(complaintDateText), null);
  const unconfirmed = extractFirstInstanceAppealDeadline(complaintDateText, {
    fallbackBaseDate: '2026-12-19'
  });
  assert.ok(unconfirmed);
  assert.equal(unconfirmed.receiptDateConfirmed, false);
  assert.equal(unconfirmed.eventDate, '2026-12-19');
  assert.deepEqual(unconfirmed.remindBeforeDays, []);
  assert.match(unconfirmed.title, /待确认送达日/);
  assert.match(unconfirmed.notes, /落款日期/);

  // 缺少明确收到日的口语指令也不能偷偷按今天算出届满日
  const vague = extractFirstInstanceAppealDeadline('收到一审判决，设置15日上诉期待办', {
    fallbackBaseDate: '2026-12-19'
  });
  assert.ok(vague);
  assert.equal(vague.receiptDateConfirmed, false);
  assert.equal(vague.eventDate, '2026-12-19');
});

test('二审/终审/再审判决（含中院数字代字、PDF 空格与正文「本院二审」）及保全裁定一律拦截', () => {
  const blockedSamples = [
    '广东省高级人民法院民事判决书（2026）粤民终83号',
    '深圳市中级人民法院民事判决书（2026）粤03民终83号',
    '深圳市中级人民法院民事判决书（2026）粤 03 民终 83 号',
    '（2026）粤03民再12号民事判决书',
    '本院二审审理查明：一审判决认定事实清楚。民事判决书。',
    '本判决为终审判决',
    '民事裁定书，冻结被告银行账户',
    '开庭传票，应到时间2027年1月5日'
  ];
  for (const sample of blockedSamples) {
    assert.equal(isFirstInstanceJudgmentDoc(sample), false, `不应误判为一审判决：${sample}`);
    assert.equal(extractFirstInstanceAppealDeadline(sample), null, `不应生成上诉期：${sample}`);
  }
  assert.equal(isFinalOrAppealJudgmentDoc('深圳市中级人民法院民事判决书（2026）粤03民终83号'), true);
});

test('刑事（含附带民事）一审判决按法定 10 日计算，即使原话误写 15 日也强制 10 日', () => {
  const criminal = extractFirstInstanceAppealDeadline('2026年12月10日收到刑事一审判决，设置15日上诉期待办', {
    docType: '刑事一审判决书'
  });
  assert.ok(criminal);
  assert.equal(criminal.isCriminal, true);
  assert.equal(criminal.days, 10);
  assert.equal(criminal.eventDate, '2026-12-20');
  assert.deepEqual(criminal.remindBeforeDays, [7, 3, 1]);
  assert.match(criminal.notes, /230 条/);

  const collateral = extractFirstInstanceAppealDeadline('刑事附带民事判决书。如不服本判决，十日内上诉。', {
    fallbackBaseDate: '2026-12-19'
  });
  assert.ok(collateral);
  assert.equal(collateral.isCriminal, true);
  assert.equal(collateral.days, 10);
  assert.equal(collateral.receiptDateConfirmed, false);
});

test('workflowService 默认提醒节奏：刑事 10 日用 [7,3,1]，待确认送达日用 []，民事 15 日用 [10,5,3,1]', () => {
  const createdCase = createNewCase({
    caseName: '上诉提醒节奏测试案',
    caseNumber: '（2026）粤0307民初888号',
    ourPosition: 'plaintiff'
  });
  const civil = createDeadline({
    caseId: createdCase.profile.caseId,
    eventType: '上诉',
    title: '一审判决上诉期届满',
    eventDate: '2027-01-03'
  });
  assert.deepEqual(civil.remindBeforeDays, [10, 5, 3, 1]);

  const criminal = createDeadline({
    caseId: createdCase.profile.caseId,
    eventType: '上诉',
    title: '刑事上诉期届满（需核对送达日）',
    eventDate: '2026-12-29'
  });
  assert.deepEqual(criminal.remindBeforeDays, [7, 3, 1]);

  const pendingConfirm = createDeadline({
    caseId: createdCase.profile.caseId,
    eventType: '上诉',
    title: '【待确认送达日】核对一审判决收到日期并设置上诉期',
    eventDate: todayLocalIso()
  });
  assert.deepEqual(pendingConfirm.remindBeforeDays, []);
});

test('微信文书识别：一审判决缺收到日时登记「待确认送达日」并提示核对；中院二审判决（粤03民终）不登记', async () => {
  const f1 = path.join(tmpRoot, 'first-judgment.pdf');
  const f2 = path.join(tmpRoot, 'second-judgment.pdf');
  fs.writeFileSync(f1, '%PDF-1.7');
  fs.writeFileSync(f2, '%PDF-1.7');

  const createdDeadlines: Array<Record<string, unknown>> = [];
  const createDeadlineFn = ((input: Record<string, unknown>) => {
    createdDeadlines.push(input);
    return { id: `dl_${createdDeadlines.length}` } as never;
  }) as never;

  const cases = [
    { id: 'case_hwj', name: '黄伟俊诉王路民间借贷纠纷', caseNumber: '（2025）粤0307民初50070号' }
  ];

  const r1 = await runDocumentIntake({
    filePath: f1,
    fileName: '一审判决书.pdf',
    from: 'u-appeal',
    creds,
    deferDelivery: false,
    batchId: 'batch-appeal-1',
    trackDecision: true,
    ensureProcessingTodo: true,
    extractText: async () => ({
      text: '深圳市龙岗区人民法院民事判决书（2025）粤0307民初50070号。本院于2026年10月15日收到原告起诉状。如不服本判决，可以在判决书送达之日起十五日内递交上诉状。',
      usedOcr: false
    }),
    extractStructure: async () => makeJudgmentStructure(),
    cases,
    createDeadlineFn,
    caseDirectoriesFn: () => ['法院文件']
  });

  assert.equal(r1.ok, true);
  assert.equal(r1.tracked?.appealDeadline?.receiptDateConfirmed, false);
  assert.equal(r1.tracked?.appealDeadline?.eventDate, todayLocalIso());
  assert.match(r1.text, /落款日期往往不是收到日期/);
  const appealTodo = createdDeadlines.find((item) => item.eventType === '上诉');
  assert.ok(appealTodo, '一审判决应自动创建待确认送达日提醒');
  assert.equal(appealTodo.eventDate, todayLocalIso());
  assert.match(String(appealTodo.title), /待确认送达日/);

  // 整批汇总文案也必须提示确认实际收到日期
  appendCourtIntakeBatch('u-appeal-batch', {
    id: 'batch-appeal-1',
    createdAt: new Date().toISOString(),
    status: 'analyzing',
    items: [{ id: 'i1', ...r1.tracked!, status: 'ready' }]
  });
  const sent: string[] = [];
  await finalizeCourtIntakeBatch({
    from: 'u-appeal-batch',
    batchId: 'batch-appeal-1',
    creds,
    send: (async (args: { text: string }) => {
      sent.push(args.text);
    }) as never,
    deliverPrompt: true,
    deps: { cases, listCaseDirectoriesFn: () => ['法院文件'] }
  });
  assert.match(sent[0], /待确认送达日/);
  assert.match(sent[0], /落款日期/);

  createdDeadlines.length = 0;
  const r2 = await runDocumentIntake({
    filePath: f2,
    fileName: '二审判决书.pdf',
    from: 'u-appeal',
    creds,
    deferDelivery: false,
    batchId: 'batch-appeal-2',
    trackDecision: true,
    ensureProcessingTodo: true,
    extractText: async () => ({
      text: '深圳市中级人民法院民事判决书（2026）粤03民终83号。本判决为终审判决。',
      usedOcr: false
    }),
    extractStructure: async () =>
      makeJudgmentStructure({ docType: '民事二审判决书', caseNumber: '（2026）粤03民终83号' }),
    cases,
    createDeadlineFn,
    caseDirectoriesFn: () => ['法院文件']
  });

  assert.equal(r2.ok, true);
  assert.equal(r2.tracked?.appealDeadline, null);
  assert.equal(createdDeadlines.some((item) => item.eventType === '上诉'), false);
});

test('微信未精确匹配案件的一审判决归档时，将 appealDeadline 转入案件待办', async () => {
  const f = path.join(tmpRoot, 'unmatched-first.pdf');
  fs.writeFileSync(f, '%PDF-1.7');
  const expectedDate = computeAppealDeadlineDate('2026-12-10', 15);
  appendCourtIntakeBatch('u-appeal-archive', {
    id: 'batch-appeal-arch',
    createdAt: new Date().toISOString(),
    status: 'awaiting_decision',
    targetCaseId: 'case_hwj',
    targetCaseName: '黄伟俊诉王路民间借贷纠纷',
    items: [
      {
        id: 'i1',
        fileName: '一审判决书.pdf',
        filePath: f,
        status: 'ready',
        docType: '民事一审判决书',
        caseNumber: '（2025）粤0307民初50070号',
        todoIds: ['st_1'],
        todoTitles: ['一审判决上诉期届满'],
        standaloneSourceId: 'wechat-intake:abcdef123456',
        appealDeadline: {
          eventDate: expectedDate,
          baseDate: '2026-12-10',
          days: 15,
          receiptDateConfirmed: true,
          title: '一审判决上诉期届满：黄伟俊诉王路民间借贷纠纷',
          notes: '法定上诉期 15 日'
        }
      }
    ]
  });

  const movedDeadlines: Array<Record<string, unknown>> = [];
  const res = await handlePendingCourtIntakeReply({
    text: '归档',
    from: 'u-appeal-archive',
    deps: {
      cases: [{ id: 'case_hwj', name: '黄伟俊诉王路民间借贷纠纷', caseNumber: '（2025）粤0307民初50070号' }],
      archiveFile: (async (input: { caseId: string; fileName?: string }) => ({
        caseId: input.caseId,
        relPath: `法院文件/${input.fileName}`
      })) as never,
      listCaseDirectoriesFn: () => ['法院文件'],
      createDeadlineFn: ((input: Record<string, unknown>) => {
        movedDeadlines.push(input);
        return { id: `dl_${movedDeadlines.length}` } as never;
      }) as never,
      completeStandaloneFn: () => 1
    }
  });
  assert.equal(res.handled, true);
  const movedAppeal = movedDeadlines.find((item) => item.eventType === '上诉');
  assert.ok(movedAppeal);
  assert.equal(movedAppeal.eventDate, expectedDate);
});

test('跨案投递 commitIntakeAssignments：含起诉状收件日的一审判决只建「待确认送达日」提醒', async () => {
  const createdCase = createNewCase({
    caseName: '测试一审判决案',
    caseNumber: '（2026）粤0307民初999号',
    ourPosition: 'plaintiff'
  });
  const intakeId = 'intake-appeal-001';
  const stagingDir = path.join(process.env.CASE_STORAGE_ROOT!, '.intake_staging', intakeId);
  fs.mkdirSync(stagingDir, { recursive: true });
  const raw = Buffer.from('%PDF-1.7 test judgment');
  fs.writeFileSync(path.join(stagingDir, 'raw.pdf'), raw);
  const bundle = {
    rawFileName: 'raw.pdf',
    sha256: computeSha256(raw),
    mimeType: 'application/pdf',
    item: {
      intakeId,
      originalFileName: '（2026）粤0307民初999号民事判决书.pdf',
      ext: '.pdf',
      sizeBytes: raw.length,
      pageCount: 1,
      parseStatus: 'ready',
      docType: '民事一审判决书',
      suggestedFileName: '民事判决书.pdf',
      targetFolderPath: '04_法院程序文件/03_裁定书与判决书',
      matchConfidence: 1,
      matchReason: '案号精确匹配',
      preservationExpiries: []
    },
    pages: [
      {
        pageNumber: 1,
        text: '深圳市龙岗区人民法院民事判决书。本院于2026年10月15日收到原告起诉状。如不服本判决，可以在判决书送达之日起十五日内向本院递交上诉状。'
      }
    ]
  };
  fs.writeFileSync(path.join(stagingDir, 'bundle.json'), JSON.stringify(bundle));

  const written: Array<Record<string, unknown>> = [];
  const res = await commitIntakeAssignments(
    [
      {
        intakeId,
        caseId: createdCase.profile.caseId,
        targetFolderPath: '04_法院程序文件/03_裁定书与判决书',
        fileName: '民事判决书.pdf'
      }
    ],
    (input) => {
      written.push(input as unknown as Record<string, unknown>);
      return { id: `dl_${written.length}` };
    }
  );
  assert.equal(res.results[0].ok, true, res.results[0].error);
  assert.equal(res.results[0].appealError, undefined);
  assert.equal(written.length, 1);
  assert.equal(written[0].eventType, '上诉');
  assert.equal(written[0].eventDate, todayLocalIso());
  assert.match(String(written[0].title), /待确认送达日/);
  assert.deepEqual(written[0].remindBeforeDays, []);
});
