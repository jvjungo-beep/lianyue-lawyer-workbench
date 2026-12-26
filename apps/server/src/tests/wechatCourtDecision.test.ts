import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { DocumentStructure } from '../wechatChannel/documentIntake.js';
import type { PendingCourtIntakeBatch } from '../wechatChannel/store.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-court-decision-'));
process.env.WECHAT_CHANNEL_DATA_ROOT = tmpRoot;
process.env.CASE_STORAGE_ROOT = path.join(tmpRoot, 'cases');
process.env.DEEPSEEK_API_KEY = '';

const {
  runDocumentIntake,
  verifyExplicitDateByQuote,
  verifyExplicitTimeByQuote
} = await import('../wechatChannel/documentIntake.js');
const {
  appendCourtIntakeBatch,
  archivePendingCourtIntakeFromWorkbench,
  finalizeCourtIntakeBatch,
  handlePendingCourtIntakeReply,
  listPendingCourtIntakes
} = await import('../wechatChannel/courtArchive.js');
const { readState, writeState, wechatInboxDir } = await import('../wechatChannel/store.js');
const { getWechatStatus, handleWechatIncomingMessage } = await import('../wechatChannel/service.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb } = await import('../db.js');
const { updateRuntimeSettings, getPublicSettings, isUnarchivedFolderPath } = await import('../config.js');
const { archiveWechatFileToCaseFolder, stageWechatFileToUnarchived } = await import(
  '../wechatChannel/fileDelivery.js'
);

const creds = {
  botToken: 'token',
  ilinkBotId: 'bot',
  baseUrl: 'https://example.invalid',
  ilinkUserId: 'user',
  boundAt: new Date().toISOString()
};
const CASE_NUMBER = '（2025）粤01民初123号';

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function structure(patch: Partial<DocumentStructure> = {}): DocumentStructure {
  return {
    isCourtDocument: true,
    docType: '其他法院文书',
    summary: '文书摘要',
    caseNumber: CASE_NUMBER,
    court: '广州市天河区人民法院',
    parties: ['张三', '李四'],
    hearing: { date: null, time: null, place: null, quote: null },
    preservation: {
      explicitExpiryDate: null,
      propertyType: null,
      propertySummary: null,
      court: null,
      notes: null,
      quote: null
    },
    relationAnalysis: '该文书与本案程序相关。',
    ...patch
  };
}

function resetPending(): void {
  const state = readState();
  state.pendingCourtIntakes = {};
  writeState(state);
}

function readyItem(overrides: Record<string, unknown> = {}) {
  return {
    id: `item_${Math.random().toString(36).slice(2, 8)}`,
    fileName: '传票.pdf',
    filePath: path.join(tmpRoot, `court-${Math.random().toString(36).slice(2, 8)}.pdf`),
    status: 'ready' as const,
    docType: '开庭传票',
    summary: '开庭传票',
    todoIds: ['todo_1'],
    todoTitles: ['处理法院文书：开庭传票'],
    ...overrides
  };
}

function batch(id: string, items: ReturnType<typeof readyItem>[], overrides: Partial<PendingCourtIntakeBatch> = {}): PendingCourtIntakeBatch {
  return {
    id,
    createdAt: new Date().toISOString(),
    status: 'awaiting_decision',
    items,
    ...overrides
  };
}

async function intake(options: {
  text: string;
  doc: DocumentStructure;
  cases?: Array<{ id: string; name: string; caseNumber?: string }>;
  ensureProcessingTodo?: boolean;
  fileName?: string;
}) {
  const filePath = path.join(tmpRoot, options.fileName || `doc-${Math.random().toString(36).slice(2, 8)}.pdf`);
  fs.writeFileSync(filePath, '%PDF-1.7');
  const sent: string[] = [];
  const deadlines: Array<Record<string, unknown>> = [];
  const standalones: Array<Record<string, unknown>> = [];
  const result = await runDocumentIntake({
    filePath,
    fileName: path.basename(filePath),
    from: 'wx-court-test',
    creds,
    deferDelivery: false,
    sourceUrl: 'https://zxfw.court.gov.cn/sms',
    batchId: 'batch-test',
    trackDecision: true,
    ensureProcessingTodo: options.ensureProcessingTodo === true,
    extractText: async () => ({ text: options.text, usedOcr: false }),
    extractStructure: async () => options.doc,
    cases: options.cases ?? [{ id: 'case-1', name: '张三诉李四', caseNumber: CASE_NUMBER }],
    createDeadlineFn: ((input: Record<string, unknown>) => {
      deadlines.push(input);
      return { id: `dl_${deadlines.length}` } as never;
    }) as never,
    createStandaloneTodoFn: ((input: Record<string, unknown>) => {
      standalones.push(input);
      return { id: `todo_${standalones.length}` } as never;
    }) as never,
    caseDirectoriesFn: () => ['法院文件'],
    send: (async (args: { text: string }) => {
      sent.push(args.text);
    }) as never
  });
  return { result, sent, deadlines, standalones };
}

test('AI 原文引句校验：日期和时间必须真的出现在引句里', () => {
  const text = '开庭传票：定于 2026-12-20 09:30 在第二法庭开庭。';
  assert.equal(
    verifyExplicitDateByQuote('2026-12-20', '定于 2026-12-20 09:30 在第二法庭开庭', text),
    '2026-12-20'
  );
  assert.equal(
    verifyExplicitTimeByQuote('09:30', '定于 2026-12-20 09:30 在第二法庭开庭'),
    '09:30'
  );
  assert.equal(
    verifyExplicitDateByQuote('2029-01-01', '查封期限三年，未写明到期日', text),
    null,
    '引句里没有的日期绝不接受'
  );
  assert.equal(
    verifyExplicitDateByQuote('2026-12-20', '这段引句不在正文里', text),
    null,
    '引句本身不在正文里也不接受'
  );
});

test('案号精确匹配：创建案件待办 + 当天处理待办，trackDecision 不逐份发微信', async () => {
  const { result, sent, deadlines, standalones } = await intake({
    text: `开庭传票 案号${CASE_NUMBER} 定于 2026-12-20 09:30 在第二法庭开庭`,
    doc: structure({
      docType: '开庭传票',
      hearing: {
        date: '2026-12-20',
        time: '09:30',
        place: '第二法庭',
        quote: '定于 2026-12-20 09:30 在第二法庭开庭'
      }
    }),
    ensureProcessingTodo: true
  });
  assert.equal(result.ok, true);
  assert.equal(sent.length, 0, '整批流程不逐份发微信');
  assert.equal(result.tracked?.caseNumberExact, true);
  assert.equal(result.tracked?.matchedCaseName, '张三诉李四');
  assert.equal(result.tracked?.suggestedFolderPath, '法院文件');
  assert.equal(deadlines.length, 2, '开庭待办 + 当天处理待办');
  assert.equal(deadlines.filter((item) => item.eventType === '法院文书').length, 1);
  assert.equal(standalones.length, 0);
  assert.equal(result.tracked?.todoTitles.length, 2);
});

test('未匹配案号：只登记未立项待办，tracked 明确 caseNumberExact=false', async () => {
  const { result, sent, deadlines, standalones } = await intake({
    text: '受理案件通知书 案号（2025）粤01民初999号',
    doc: structure({
      docType: '受理案件通知书',
      caseNumber: '（2025）粤01民初999号',
      parties: ['王五']
    }),
    cases: [],
    ensureProcessingTodo: true
  });
  assert.equal(result.ok, true);
  assert.equal(sent.length, 0);
  assert.equal(result.tracked?.caseNumberExact, false);
  assert.equal(deadlines.length, 0);
  assert.equal(standalones.length, 1, '当天处理待办');
  assert.match(String(standalones[0].title), /处理法院文书/);
  assert.equal(typeof result.tracked?.standaloneSourceId, 'string');
});

test('开庭日期没有原文引句支持：不落庭期待办，仅保留当天处理待办和待确认说明', async () => {
  const { result, deadlines, standalones } = await intake({
    text: `开庭传票 案号${CASE_NUMBER} 开庭时间另行通知`,
    doc: structure({
      docType: '开庭传票',
      hearing: { date: '2026-12-20', time: null, place: null, quote: '开庭时间另行通知' }
    }),
    ensureProcessingTodo: true
  });
  assert.equal(result.ok, true);
  assert.equal(deadlines.length, 1);
  assert.equal(deadlines[0].eventType, '法院文书');
  assert.equal(standalones.length, 0);
  assert.match(result.analysis?.pendingNotes.join('\n') || '', /庭期未通过原文引句校验/);
});

test('整批识别完成后只发一条汇总问题，并整批共享目标案件', async () => {
  resetPending();
  const items = [
    readyItem({
      id: 'item-a',
      fileName: '传票.pdf',
      matchedCaseId: 'case-1',
      matchedCaseName: '张三诉李四',
      caseNumberExact: true,
      suggestedFolderPath: '法院文件'
    }),
    readyItem({
      id: 'item-b',
      fileName: '裁定书.pdf',
      docType: '保全裁定书',
      suggestedStandardFolder: '法院文件'
    })
  ];
  appendCourtIntakeBatch('s1', batch('b1', items, { status: 'analyzing' }));
  const sent: string[] = [];
  await finalizeCourtIntakeBatch({
    from: 's1',
    batchId: 'b1',
    creds,
    send: (async (args: { text: string }) => { sent.push(args.text); }) as never,
    deliverPrompt: true,
    deps: { listCaseDirectoriesFn: () => ['法院文件'] }
  });
  assert.equal(sent.length, 1, '整批只发一条问题');
  assert.match(sent[0], /本批 2 份法院文书识别完成/);
  assert.match(sent[0], /张三诉李四/);
  assert.match(sent[0], /回复「归档」/);
  assert.match(sent[0], /回复「暂未归档」/);
  const pending = listPendingCourtIntakes('s1');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].targetCaseId, 'case-1');
  assert.equal(pending[0].status, 'awaiting_decision');
});

test('回复「暂未归档」：整批复制到暂存目录并清空待决策批次', async () => {
  resetPending();
  appendCourtIntakeBatch('s2', batch('b2', [readyItem({ id: 'a' }), readyItem({ id: 'b' })]));
  const staged: string[] = [];
  const result = await handlePendingCourtIntakeReply({
    text: '放到暂未归档',
    from: 's2',
    deps: {
      cases: [],
      stageFile: (input) => {
        staged.push(input.filePath);
        return { absPath: '/tmp/staged.pdf', relPath: '暂未归档/2026-12-03/staged.pdf' };
      }
    }
  });
  assert.equal(result.handled, true);
  assert.equal(staged.length, 2);
  assert.match(result.text || '', /暂未归档/);
  assert.equal(listPendingCourtIntakes('s2').length, 0);
});

test('回复「归档」：整批归档到目标案件，并把未立项待办转成案件待办', async () => {
  resetPending();
  appendCourtIntakeBatch('s3', batch('b3', [
    readyItem({
      id: 'a',
      standaloneSourceId: 'wechat-intake:abc',
      hearing: { date: '2026-12-20', time: '09:30', quote: '定于 2026-12-20 09:30 开庭' }
    })
  ], { targetCaseId: 'case-1', targetCaseName: '张三诉李四' }));
  const archived: Array<Record<string, unknown>> = [];
  const deadlines: Array<Record<string, unknown>> = [];
  const completed: string[] = [];
  const result = await handlePendingCourtIntakeReply({
    text: '归档',
    from: 's3',
    deps: {
      cases: [{ id: 'case-1', name: '张三诉李四', caseNumber: CASE_NUMBER }],
      archiveFile: (async (input: { filePath: string; caseId: string; folderPath: string }) => {
        archived.push(input as unknown as Record<string, unknown>);
        return { caseId: 'case-1', relPath: '法院文件/传票.pdf' };
      }) as never,
      createDeadlineFn: ((input: Record<string, unknown>) => {
        deadlines.push(input);
        return { id: `dl_${deadlines.length}` } as never;
      }) as never,
      completeStandaloneFn: ((sourceId: string) => {
        completed.push(sourceId);
        return 1;
      }) as never
    }
  });
  assert.equal(result.handled, true);
  assert.equal(archived.length, 1);
  assert.equal((archived[0] as { caseId?: string }).caseId, 'case-1');
  assert.equal(deadlines.filter((item) => item.eventType === '开庭').length, 1);
  assert.equal(deadlines.filter((item) => item.eventType === '法院文书').length, 1);
  assert.deepEqual(completed, ['wechat-intake:abc']);
  assert.equal(listPendingCourtIntakes('s3').length, 0);
});

test('回复「归档到某案」：未匹配批次按指定案件整批归档', async () => {
  resetPending();
  appendCourtIntakeBatch('s4', batch('b4', [readyItem({ id: 'a' })]));
  const archived: Array<Record<string, unknown>> = [];
  const result = await handlePendingCourtIntakeReply({
    text: '归档到王五案',
    from: 's4',
    deps: {
      cases: [{ id: 'case-9', name: '王五诉赵六', caseNumber: '（2025）粤01民初999号' }],
      archiveFile: (async (input: { filePath: string; caseId: string; folderPath: string }) => {
        archived.push(input as unknown as Record<string, unknown>);
        return { caseId: 'case-9', relPath: '法院文件/传票.pdf' };
      }) as never
    }
  });
  assert.equal(result.handled, true);
  assert.equal(archived.length, 1);
  assert.equal((archived[0] as { caseId?: string }).caseId, 'case-9');
  assert.equal(listPendingCourtIntakes('s4').length, 0);
});

test('待决策批次按发送人隔离', async () => {
  resetPending();
  appendCourtIntakeBatch('A', batch('a-batch', [readyItem({ id: 'a' })]));
  appendCourtIntakeBatch('B', batch('b-batch', [readyItem({ id: 'b' })]));
  await handlePendingCourtIntakeReply({
    text: '暂未归档',
    from: 'A',
    deps: { cases: [], stageFile: () => ({ absPath: '/tmp/a.pdf', relPath: '暂未归档/a.pdf' }) }
  });
  assert.equal(listPendingCourtIntakes('A').length, 0);
  assert.equal(listPendingCourtIntakes('B').length, 1, 'B 的批次不受 A 影响');
});

test('service 入口：同一批 deferred intake 只发一条汇总问题', async () => {
  resetPending();
  const sent: string[] = [];
  const tracked = {
    status: 'ready' as const,
    fileName: '传票.pdf',
    filePath: '/tmp/传票.pdf',
    docType: '开庭传票',
    summary: '开庭传票',
    caseNumber: CASE_NUMBER,
    matchedCaseId: 'case-1',
    matchedCaseName: '张三诉李四',
    caseNumberExact: true,
    suggestedStandardFolder: '法院文件',
    suggestedFolderPath: '法院文件',
    todoIds: ['todo_1'],
    todoTitles: ['处理法院文书：开庭传票'],
    standaloneSourceId: undefined,
    hearing: null,
    preservationExpiries: []
  };
  let intakeCalls = 0;
  await handleWechatIncomingMessage(
    {
      message_id: 9901,
      from_user_id: 'wx-service',
      message_type: 1,
      item_list: [{ type: 1, text_item: { text: '法院短信 ' + CASE_NUMBER } }]
    },
    creds,
    {
      sendText: (async (args: { text: string }) => { sent.push(args.text); }) as never,
      handleCommand: (async () => ({
        text: '已自动下载并保留 2 份 PDF，正在识别。',
        deferredIntakes: [
          { filePath: '/tmp/传票.pdf', fileName: '传票.pdf', url: 'https://zxfw.court.gov.cn/sms', batchId: 'batch-svc', trackDecision: true },
          { filePath: '/tmp/裁定书.pdf', fileName: '裁定书.pdf', url: 'https://zxfw.court.gov.cn/sms', batchId: 'batch-svc', trackDecision: true }
        ]
      })) as never,
      runIntake: (async () => {
        intakeCalls += 1;
        return { ok: true, text: '', tracked: { ...tracked, fileName: `doc-${intakeCalls}.pdf` } };
      }) as never
    }
  );
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && listPendingCourtIntakes('wx-service')[0]?.status !== 'awaiting_decision') {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(intakeCalls, 2);
  // P0-01 整改：后台识别完成不自动向联系人发送识别结果/提问，只落待决策批次，等待工作台预览确认。
  assert.equal(sent.filter((text) => text.includes('回复「归档」')).length, 0, '后台识别不得自动外发');
  const pending = listPendingCourtIntakes('wx-service');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].items.length, 2);
  assert.equal(pending[0].items.every((item) => item.status === 'ready'), true);
  assert.equal(pending[0].status, 'awaiting_decision');
});

test('真实落盘：归档到案件指定目录、暂存到设置目录并更新下载记录', async () => {
  const inbox = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(inbox, { recursive: true });
  const filePath = path.join(inbox, `court-${Date.now()}.pdf`);
  fs.writeFileSync(filePath, '%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');
  const state = readState();
  state.downloadedFiles = [{
    id: 'file-real',
    fileName: path.basename(filePath),
    filePath,
    size: fs.statSync(filePath).size,
    downloadedAt: new Date().toISOString(),
    sourceUrl: 'https://zxfw.court.gov.cn/sms'
  }];
  writeState(state);

  const created = createNewCase({
    caseName: '微信法院文书归档测试案',
    caseNumber: '（2025）粤01民初777号',
    ourPosition: 'plaintiff'
  });
  const archived = await archiveWechatFileToCaseFolder({
    filePath,
    caseId: created.profile.caseId,
    folderPath: '法院文件'
  });
  assert.equal(archived.caseId, created.profile.caseId);
  assert.match(archived.relPath, /^法院文件\//);
  assert.ok(fs.existsSync(path.join(created.rootPath, archived.relPath)));
  assert.equal(
    readState().downloadedFiles.find((item) => item.id === 'file-real')?.savedCaseId,
    created.profile.caseId
  );

  const configured = path.join(tmpRoot, 'configured-unarchived');
  updateRuntimeSettings({ unarchivedFolderPath: configured });
  assert.equal(getPublicSettings().unarchivedFolderPath, configured);
  assert.equal(getPublicSettings().unarchivedFolderConfigured, true);
  assert.equal(isUnarchivedFolderPath(path.join(configured, '2026-12-03')), true);
  assert.equal(isUnarchivedFolderPath(created.rootPath), false);
  assert.throws(
    () => updateRuntimeSettings({ unarchivedFolderPath: path.join(tmpRoot, 'cases') }),
    /不能是案卷根目录/
  );
  const staged = stageWechatFileToUnarchived({ filePath });
  assert.ok(staged.absPath.startsWith(configured));
  assert.ok(fs.existsSync(staged.absPath));
  const stagedRecord = readState().downloadedFiles.find((item) => item.id === 'file-real');
  assert.equal(stagedRecord?.savedCaseId, undefined);
  assert.equal(stagedRecord?.savedPath, staged.absPath);

  updateRuntimeSettings({ unarchivedFolderPath: '' });
  assert.equal(getPublicSettings().unarchivedFolderConfigured, false);
  assert.equal(
    getPublicSettings().unarchivedFolderPath,
    path.join(tmpRoot, 'cases', '.intake_staging', '暂未归档')
  );
});

test('微信材料归档成功但处理节点写入失败时保留原待办', async () => {
  resetPending();
  appendCourtIntakeBatch('sender_failed_todo', batch('failed_todo_batch', [
    readyItem({ id: 'pending', standaloneSourceId: 'wechat-intake:failed', hearing: undefined })
  ], { targetCaseId: 'case-1', targetCaseName: '仿真案件' }));
  let completed = 0;
  const result = await handlePendingCourtIntakeReply({
    text: '归档',
    from: 'sender_failed_todo',
    deps: {
      archiveFile: (async () => ({ caseId: 'case-1', relPath: '法院文件/传票.pdf' })) as never,
      createDeadlineFn: (() => { throw new Error('仿真处理节点写入失败'); }) as never,
      completeStandaloneFn: () => { completed++; return 1; }
    }
  });
  assert.equal(result.handled, true);
  assert.equal(completed, 0);
  assert.equal(listPendingCourtIntakes('sender_failed_todo').length, 0);
});

test('P0-01/P1-1 工作台待预览批次不吞普通聊天，显式归档时从识别结果补建期限待办', async () => {
  resetPending();
  appendCourtIntakeBatch('u-hidden-batch', batch('b-hidden', [readyItem({
    id: 'hidden-1',
    fileName: 'hidden.pdf',
    filePath: path.join(tmpRoot, 'hidden.pdf'),
    hearing: { date: '2027-02-01', time: '09:00', place: '第一法庭', quote: '定于2027年2月1日9时开庭' }
  })], {
    promptDelivered: false,
    targetCaseId: 'case-1',
    targetCaseName: '张三诉李四'
  }));
  const ordinary = await handlePendingCourtIntakeReply({ text: '好的', from: 'u-hidden-batch' });
  assert.equal(ordinary.handled, false, '未发过询问的批次不得拦截普通聊天');
  const createdDeadlines: Array<Record<string, unknown>> = [];
  const archived: string[] = [];
  const explicit = await handlePendingCourtIntakeReply({
    text: '归档',
    from: 'u-hidden-batch',
    deps: {
      cases: [{ id: 'case-1', name: '张三诉李四', caseNumber: CASE_NUMBER }],
      archiveFile: (async (input: { caseId: string; fileName?: string }) => {
        archived.push(input.caseId);
        return { caseId: input.caseId, relPath: `法院文件/${input.fileName}` };
      }) as never,
      createDeadlineFn: ((input: Record<string, unknown>) => {
        createdDeadlines.push(input);
        return { id: `dl_${createdDeadlines.length}` };
      }) as never,
      listCaseDirectoriesFn: () => ['法院文件']
    }
  });
  assert.equal(explicit.handled, true);
  assert.deepEqual(archived, ['case-1']);
  assert.equal(createdDeadlines.length, 1, '无未立项待办时仍须从冻结识别结果补建开庭提醒');
  assert.equal(createdDeadlines[0].eventType, '开庭');
  assert.equal(createdDeadlines[0].eventDate, '2027-02-01');
});


test('A4 工作台待确认批次暴露到微信状态，确认归档后补建期限提醒', async () => {
  resetPending();
  const created = createNewCase({ caseName: '工作台法院批次确认案' });
  const caseId = created.profile.caseId;
  appendCourtIntakeBatch('wx-workbench-user', batch('b-workbench', [readyItem({
    id: 'wb-1',
    fileName: 'wb.pdf',
    filePath: path.join(tmpRoot, 'wb.pdf'),
    status: 'ready',
    hearing: { date: '2027-03-01', time: '09:00', place: '第一法庭', quote: '定于2027年3月1日9时开庭' }
  })], {
    status: 'awaiting_decision',
    promptDelivered: false,
    targetCaseId: caseId,
    targetCaseName: created.profile.caseName
  }));
  const status = getWechatStatus();
  assert.ok(status.pendingCourtIntakes?.some((entry) => entry.id === 'b-workbench' && entry.promptDelivered === false));
  const createdDeadlines: Array<Record<string, unknown>> = [];
  const archived: string[] = [];
  const result = await archivePendingCourtIntakeFromWorkbench({ batchId: 'b-workbench' }, {
    archiveFile: (async (input: { caseId: string; fileName?: string }) => {
      archived.push(input.caseId);
      return { caseId: input.caseId, relPath: `法院文件/${input.fileName}` };
    }) as never,
    createDeadlineFn: ((input: Record<string, unknown>) => {
      createdDeadlines.push(input);
      return { id: `dl_${createdDeadlines.length}` };
    }) as never,
    listCaseDirectoriesFn: () => ['法院文件']
  });
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(archived, [caseId]);
  assert.equal(createdDeadlines.length, 1);
  assert.equal(createdDeadlines[0].eventType, '开庭');
  assert.equal(createdDeadlines[0].eventDate, '2027-03-01');
  assert.equal(listPendingCourtIntakes('wx-workbench-user').length, 0);
});
