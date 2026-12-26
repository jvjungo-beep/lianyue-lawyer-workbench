import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { DocumentStructure } from '../wechatChannel/documentIntake.js';
import type { PendingCourtIntakeBatch } from '../wechatChannel/store.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-court-recall-'));
process.env.WECHAT_CHANNEL_DATA_ROOT = tmpRoot;
process.env.CASE_STORAGE_ROOT = path.join(tmpRoot, 'cases');
process.env.DEEPSEEK_API_KEY = '';

const {
  cleanCaseNumberDisplay,
  extractCausesOfAction,
  extractCompanyShortName,
  recallCasesForCourtBatch
} = await import('../wechatChannel/courtCaseMatcher.js');
const {
  appendCourtIntakeBatch,
  finalizeCourtIntakeBatch,
  formatPendingCourtContextForAgent,
  handlePendingCourtIntakeReply,
  listPendingCourtIntakes,
  rememberWechatFocusedCase
} = await import('../wechatChannel/courtArchive.js');
const { runDocumentIntake } = await import('../wechatChannel/documentIntake.js');
const { buildWechatAgentPrompt } = await import('../wechatChannel/agentRuntime.js');
const { readState, writeState } = await import('../wechatChannel/store.js');
const { closeAllCaseWatchers } = await import('../caseManager.js');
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

function resetState(): void {
  const state = readState();
  state.pendingCourtIntakes = {};
  state.lastFocusedCases = {};
  writeState(state);
}

const REALISTIC_CASES = [
  {
    id: 'case_64022445',
    name: '康德vs梁建忠股权转让纠纷',
    caseNumber: '',
    rootPath: '/tmp/合作项目/梁建忠&恒丰润事务/康德vs梁建忠股权转让纠纷'
  },
  {
    id: 'case_4a91d4d2',
    name: '梁建忠诉陈惠玲离婚纠纷',
    caseNumber: '',
    rootPath: '/tmp/居君/梁建忠vs陈惠玲离婚纠纷'
  },
  {
    id: 'case_aed16237',
    name: '谢文凤诉恒丰润及梁建忠民间借贷纠纷案',
    caseNumber: '',
    rootPath: '/tmp/合作项目/梁建忠&恒丰润事务/谢文凤民间借贷纠纷'
  },
  {
    id: 'case_b18c22b4',
    name: '珠海金朝诉梁建忠等借款合同纠纷案',
    caseNumber: '',
    rootPath: '/tmp/合作项目/梁建忠&恒丰润事务/珠海金朝借款合同纠纷'
  },
  {
    id: 'case_e9078039',
    name: '恒丰润惠东别墅绿化合同纠纷案',
    caseNumber: '',
    rootPath: '/tmp/合作项目/梁建忠&恒丰润事务/惠东别墅绿化案'
  }
];

test('特征提取：规范案号空白、提取企业字号简称与案由', () => {
  assert.equal(cleanCaseNumberDisplay('（2026）粤民终 83 号'), '（2026）粤民终83号');
  assert.equal(extractCompanyShortName('深圳市恒丰润房地产开发有限公司'), '恒丰润');
  assert.equal(extractCompanyShortName('深圳康德投资控股有限公司'), '康德');
  assert.equal(extractCompanyShortName('深圳市房地产开发有限公司'), null, '纯泛行业词不作为字号');
  const causes = extractCausesOfAction(
    '广东省高级人民法院传票，案号（2026）粤民终83号，案由股权转让纠纷。被传唤人梁建忠。'
  );
  assert.ok(causes.includes('股权转让纠纷'));
});

test('多维召回：无案号多同名案件下，联合当事人+企业简称+案由将目标案排第 1', async () => {
  const result = await recallCasesForCourtBatch(
    {
      caseNumbers: ['（2026）粤民终83号'],
      parties: ['梁建忠', '深圳市恒丰润房地产开发有限公司'],
      summaries: [
        '广东省高级人民法院传票，案号（2026）粤民终83号，案由股权转让纠纷。被传唤人梁建忠。',
        '广东省高级人民法院传票，案号（2026）粤民终83号，案由股权转让纠纷。被传唤人深圳市恒丰润房地产开发有限公司。'
      ]
    },
    { cases: REALISTIC_CASES, verifyOnDisk: false }
  );
  assert.equal(result.exactCase, undefined, '非案号精确命中不自动直写');
  assert.ok(result.candidates.length >= 2);
  assert.equal(result.candidates[0].caseId, 'case_64022445');
  assert.equal(result.candidates[0].caseName, '康德vs梁建忠股权转让纠纷');
  assert.ok(result.candidates[0].reasons.some((r) => r.includes('股权转让纠纷')));
});

test('整批汇总输出编号候选建议，用户回复「1」即可一步归档', async () => {
  resetState();
  const batch: PendingCourtIntakeBatch = {
    id: 'batch-recall-1',
    createdAt: new Date().toISOString(),
    status: 'analyzing',
    items: [
      {
        id: 'i1',
        fileName: '传票（梁建忠）.pdf',
        filePath: path.join(tmpRoot, '1.pdf'),
        status: 'ready',
        docType: '开庭传票',
        summary: '案由股权转让纠纷，被传唤人梁建忠',
        caseNumber: '（2026）粤民终83号',
        parties: ['梁建忠'],
        causeOfAction: '股权转让纠纷',
        todoIds: [],
        todoTitles: []
      },
      {
        id: 'i2',
        fileName: '传票（深圳市恒丰润房地产开发有限公司）.pdf',
        filePath: path.join(tmpRoot, '2.pdf'),
        status: 'ready',
        docType: '开庭传票',
        summary: '案由股权转让纠纷，被传唤人深圳市恒丰润房地产开发有限公司',
        caseNumber: '（2026）粤民终83号',
        parties: ['深圳市恒丰润房地产开发有限公司'],
        causeOfAction: '股权转让纠纷',
        todoIds: [],
        todoTitles: []
      }
    ]
  };
  appendCourtIntakeBatch('u-recall', batch);
  const sent: string[] = [];
  await finalizeCourtIntakeBatch({
    from: 'u-recall',
    batchId: 'batch-recall-1',
    creds,
    send: (async (args: { text: string }) => {
      sent.push(args.text);
    }) as never,
    deliverPrompt: true,
    deps: { cases: REALISTIC_CASES }
  });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /1\. 康德vs梁建忠股权转让纠纷/);
  assert.match(sent[0], /回复编号（如「1」）/);

  // 同时验证主 Agent 上下文注入包含待归档批次信息
  const agentCtx = formatPendingCourtContextForAgent('u-recall');
  assert.ok(agentCtx && agentCtx.includes('传票（梁建忠）.pdf'));
  assert.ok(agentCtx && agentCtx.includes('康德vs梁建忠股权转让纠纷'));
  const prompt = buildWechatAgentPrompt('你自己找找', agentCtx);
  assert.ok(prompt.includes('当前待归档法院文书'));

  // 用户回复「1」一步归档整批 2 份
  const archived: Array<{ caseId: string; fileName?: string }> = [];
  const reply = await handlePendingCourtIntakeReply({
    text: '1',
    from: 'u-recall',
    deps: {
      cases: REALISTIC_CASES,
      archiveFile: (async (input: { caseId: string; fileName?: string }) => {
        archived.push(input);
        return { caseId: input.caseId, relPath: `法院文件/${input.fileName}` };
      }) as never,
      listCaseDirectoriesFn: () => ['法院文件']
    }
  });
  assert.equal(reply.handled, true);
  assert.equal(archived.length, 2);
  assert.equal(archived[0].caseId, 'case_64022445');
  assert.equal(listPendingCourtIntakes('u-recall').length, 0);
});

test('直接回复完整案件名（无「归档到」前缀）与「放到这个项目文件夹里去」指代消解', async () => {
  resetState();
  const makeBatch = (id: string): PendingCourtIntakeBatch => ({
    id,
    createdAt: new Date().toISOString(),
    status: 'awaiting_decision',
    items: [
      {
        id: 'x1',
        fileName: '传票（梁建忠）.pdf',
        filePath: path.join(tmpRoot, 'x1.pdf'),
        status: 'ready',
        docType: '开庭传票',
        todoIds: [],
        todoTitles: []
      }
    ]
  });

  // 场景 A：直接回复完整案件名
  appendCourtIntakeBatch('u-direct', makeBatch('b-direct'));
  const archivedA: string[] = [];
  const resA = await handlePendingCourtIntakeReply({
    text: '康德vs梁建忠股权转让纠纷',
    from: 'u-direct',
    deps: {
      cases: REALISTIC_CASES,
      archiveFile: (async (input: { caseId: string }) => {
        archivedA.push(input.caseId);
        return { caseId: input.caseId, relPath: '法院文件/传票.pdf' };
      }) as never,
      listCaseDirectoriesFn: () => ['法院文件']
    }
  });
  assert.equal(resA.handled, true);
  assert.deepEqual(archivedA, ['case_64022445']);

  // 场景 B：上一轮锁定了案件后，用户说「你把刚才收到的传票放到这个项目文件夹里去」
  appendCourtIntakeBatch('u-deictic', makeBatch('b-deictic'));
  rememberWechatFocusedCase('u-deictic', 'case_64022445', '康德vs梁建忠股权转让纠纷');
  const archivedB: string[] = [];
  const resB = await handlePendingCourtIntakeReply({
    text: '你把刚才收到的传票放到这个项目文件夹里去',
    from: 'u-deictic',
    deps: {
      cases: REALISTIC_CASES,
      archiveFile: (async (input: { caseId: string }) => {
        archivedB.push(input.caseId);
        return { caseId: input.caseId, relPath: '法院文件/传票.pdf' };
      }) as never,
      listCaseDirectoriesFn: () => ['法院文件']
    }
  });
  assert.equal(resB.handled, true);
  assert.deepEqual(archivedB, ['case_64022445']);

  // 场景 C：口语「你就放到康德vs梁建忠股权转让纠纷这个文件夹」直接剥离尾缀命中
  appendCourtIntakeBatch('u-tail', makeBatch('b-tail'));
  const archivedC: string[] = [];
  const resC = await handlePendingCourtIntakeReply({
    text: '你就放到康德vs梁建忠股权转让纠纷这个文件夹',
    from: 'u-tail',
    deps: {
      cases: REALISTIC_CASES,
      archiveFile: (async (input: { caseId: string }) => {
        archivedC.push(input.caseId);
        return { caseId: input.caseId, relPath: '法院文件/传票.pdf' };
      }) as never,
      listCaseDirectoriesFn: () => ['法院文件']
    }
  });
  assert.equal(resC.handled, true);
  assert.deepEqual(archivedC, ['case_64022445']);
});

test('同批两份同案号传票（含空白差异）共用批次级 operationId 去重待办', async () => {
  const f1 = path.join(tmpRoot, 'summons-1.pdf');
  const f2 = path.join(tmpRoot, 'summons-2.pdf');
  fs.writeFileSync(f1, '%PDF-1.7');
  fs.writeFileSync(f2, '%PDF-1.7');

  const standaloneByOp = new Map<string, Record<string, unknown>>();
  const createStandaloneTodoFn = ((input: Record<string, unknown>) => {
    const op = String(input.operationId || '');
    if (!standaloneByOp.has(op)) {
      standaloneByOp.set(op, input);
    }
    return { id: `st_${standaloneByOp.size}` } as never;
  }) as never;

  const makeDoc = (caseNumber: string, party: string): DocumentStructure => ({
    isCourtDocument: true,
    docType: '开庭传票',
    summary: `案号${caseNumber}，案由股权转让纠纷，被传唤人${party}`,
    caseNumber,
    court: '广东省高级人民法院',
    parties: [party],
    hearing: {
      date: '2027-01-05',
      time: '14:30',
      place: '第九法庭',
      quote: '应到时间 2027 年 01 月 05 日 14:30'
    },
    preservation: {
      explicitExpiryDate: null,
      propertyType: null,
      propertySummary: null,
      court: null,
      notes: null,
      quote: null
    },
    relationAnalysis: '二审开庭传票'
  });

  const r1 = await runDocumentIntake({
    filePath: f1,
    fileName: '传票（梁建忠）.pdf',
    from: 'u-dedupe',
    creds,
    deferDelivery: false,
    sourceUrl: 'https://zxfw.court.gov.cn/sms',
    batchId: 'batch-dedupe-83',
    trackDecision: true,
    ensureProcessingTodo: true,
    extractText: async () => ({ text: '应到时间 2027 年 01 月 05 日 14:30', usedOcr: false }),
    extractStructure: async () => makeDoc('（2026）粤民终 83 号', '梁建忠'),
    cases: REALISTIC_CASES,
    createStandaloneTodoFn
  });
  const r2 = await runDocumentIntake({
    filePath: f2,
    fileName: '传票（深圳市恒丰润房地产开发有限公司）.pdf',
    from: 'u-dedupe',
    creds,
    deferDelivery: false,
    sourceUrl: 'https://zxfw.court.gov.cn/sms',
    batchId: 'batch-dedupe-83',
    trackDecision: true,
    ensureProcessingTodo: true,
    extractText: async () => ({ text: '应到时间 2027 年 01 月 05 日 14:30', usedOcr: false }),
    extractStructure: async () => makeDoc('（2026）粤民终83号', '深圳市恒丰润房地产开发有限公司'),
    cases: REALISTIC_CASES,
    createStandaloneTodoFn
  });

  assert.equal(r1.tracked?.caseNumber, '（2026）粤民终83号');
  assert.equal(r2.tracked?.caseNumber, '（2026）粤民终83号');
  assert.equal(standaloneByOp.size, 2, '同批两份同案号传票应幂等去重为 1 条开庭 + 1 条处理待办，而非 4 条');
});
