import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';
import { after, test } from 'node:test';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-document-intake-test-'));
process.env.WECHAT_CHANNEL_DATA_ROOT = tmpRoot;
process.env.CASE_STORAGE_ROOT = path.join(tmpRoot, 'cases');

import type { DocumentStructure } from '../wechatChannel/documentIntake.js';
const { runDocumentIntake, verifyExplicitDate } = await import(
  '../wechatChannel/documentIntake.js'
);
const { readState, writeState } = await import('../wechatChannel/store.js');

const creds = {
  botToken: 'token',
  ilinkBotId: 'bot',
  baseUrl: 'https://example.invalid',
  ilinkUserId: 'user',
  boundAt: new Date().toISOString()
};
const CASE_NUMBER = '（2025）粤01民初123号';
const caseRows = [{ id: 'case-1', name: '张三诉李四', caseNumber: CASE_NUMBER }];

function structure(patch: Partial<DocumentStructure>): DocumentStructure {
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

async function intake(options: {
  text: string;
  usedOcr?: boolean;
  extractionError?: string;
  fileName?: string;
  doc: DocumentStructure | null;
  cases?: Array<{ id: string; name: string; caseNumber?: string }>;
  sent: string[];
  calls: Array<Record<string, unknown>>;
}) {
  const filePath = path.join(tmpRoot, 'document.pdf');
  const fileName = options.fileName || 'document.pdf';
  fs.writeFileSync(filePath, '%PDF-1.7');
  return runDocumentIntake({
    filePath,
    fileName,
    from: 'wx-document-test',
    creds,
    deferDelivery: false,
    sourceUrl: 'https://example.invalid/doc.pdf',
    extractText: async () => ({
      text: options.text,
      usedOcr: options.usedOcr ?? false,
      error: options.extractionError
    }),
    extractStructure: async () => options.doc,
    cases: options.cases ?? caseRows,
    createDeadlineFn: ((input: Record<string, unknown>) => {
      options.calls.push(input);
      return { id: `todo_${options.calls.length}` } as never;
    }) as never,
    send: (async (args: { text: string }) => {
      options.sent.push(args.text);
    }) as never
  });
}

after(async () => {
  await removeTempDir(tmpRoot);
});

test('明示到期日校验：正文出现才接受，缺失/推算一律拒绝', () => {
  assert.equal(verifyExplicitDate('2027-06-30', '保全期限至 2027年6月30日'), '2027-06-30');
  assert.equal(verifyExplicitDate('2027-06-30', '保全期限至 2027/6/30'), '2027-06-30');
  assert.equal(
    verifyExplicitDate('2025-12-16', '应到时间 2025 年 12 月 16 日 14 时 30 分'),
    '2025-12-16'
  );
  assert.equal(verifyExplicitDate('2027-06-30', '查封之日起三年，未写明到期日'), null);
  assert.equal(verifyExplicitDate(null, '保全期限至 2027-06-30'), null);
  assert.equal(verifyExplicitDate('三年', '保全期限三年'), null);
});

test('开庭传票：明示庭期 + 唯一案件 → 自动登记开庭待办', async () => {
  const sent: string[] = [];
  const calls: Array<Record<string, unknown>> = [];
  const result = await intake({
    text: `开庭传票 案号${CASE_NUMBER} 定于 2026-12-20 09:30 在第二法庭开庭`,
    doc: structure({
      docType: '开庭传票',
      hearing: {
        date: '2026-12-20',
        time: '09:30',
        place: '第二法庭',
        quote: '定于 2026-12-20 09:30 在第二法庭开庭'
      },
      summary: '开庭传票：2026-12-20 09:30 第二法庭'
    }),
    sent,
    calls
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].eventType, '开庭');
  assert.equal(calls[0].eventDate, '2026-12-20');
  assert.equal(calls[0].eventTime, '09:30');
  assert.match(sent[0], /已自动登记待办/);
  assert.match(sent[0], /开庭 2026-12-20/);
});

test('开庭传票庭期缺失或未通过正文校验 → 明确待确认，不静默跳过', async () => {
  const sent: string[] = [];
  const calls: Array<Record<string, unknown>> = [];
  const result = await intake({
    text: `开庭传票 案号${CASE_NUMBER} 开庭时间另行通知`,
    doc: structure({
      docType: '开庭传票',
      hearing: { date: '2026-12-20', time: null, place: null, quote: null }
    }),
    sent,
    calls
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 0);
  assert.match(sent[0], /庭期未通过原文引句校验|庭期未通过正文校验/);
  assert.equal(result.analysis?.pendingNotes.length, 1);
});

test('保全结果告知书：文书明示到期日 → 自动登记保全到期待办', async () => {
  const sent: string[] = [];
  const calls: Array<Record<string, unknown>> = [];
  const result = await intake({
    text: `财产保全结果告知书 案号${CASE_NUMBER} 保全银行账户存款，保全期限至 2027-06-30`,
    doc: structure({
      docType: '财产保全结果告知书',
      preservation: {
        explicitExpiryDate: '2027-06-30',
        propertyType: '银行账户',
        propertySummary: '银行账户存款',
        court: '广州市天河区人民法院',
        notes: '冻结存款',
        quote: '保全期限至 2027-06-30'
      },
      summary: '财产保全结果告知书：保全期限至 2027-06-30'
    }),
    sent,
    calls
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].eventType, '保全到期');
  assert.equal(calls[0].eventDate, '2027-06-30');
  assert.match(String(calls[0].notes || ''), /2027-06-30/);
  assert.match(String(calls[0].propertySummary || ''), /银行账户/);
  assert.match(sent[0], /保全到期 2027-06-30/);
  assert.equal(result.analysis?.expirySource, 'explicit');
});

test('保全文书未写明到期日（只有「三年」）→ 不落待办、不推算', async () => {
  const sent: string[] = [];
  const calls: Array<Record<string, unknown>> = [];
  const result = await intake({
    text: `查封保全通知书 案号${CASE_NUMBER} 查封不动产，查封期限三年，未写明到期日`,
    doc: structure({
      docType: '查封保全通知书',
      preservation: {
        // 模型幻觉出一个正文里没有的日期
        explicitExpiryDate: '2029-01-01',
        propertyType: '不动产',
        propertySummary: '某房产',
        court: '广州市天河区人民法院',
        notes: '查封期限三年',
        quote: '查封期限三年，未写明到期日'
      },
      summary: '查封保全通知书：不动产查封三年'
    }),
    sent,
    calls
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 0, '未明示到期日绝不落待办');
  assert.match(sent[0], /未写明保全到期日/);
  assert.match(sent[0], /待律师确认/);
  assert.equal(result.analysis?.expirySource, 'missing');
});

test('台账案号为空：最长当事人名唯一命中案件名 → 自动关联并登记开庭待办', async () => {
  const sent: string[] = [];
  const calls: Array<Record<string, unknown>> = [];
  const result = await intake({
    text: '开庭传票 案号（2025）粤0307民初50070号 定于 2026-12-20 14:30 开庭',
    doc: structure({
      docType: '开庭传票',
      caseNumber: '（2025）粤0307民初50070号',
      parties: ['黄伟俊', '王路'],
      hearing: {
        date: '2026-12-20',
        time: '14:30',
        place: '第二十七审判庭',
        quote: '定于 2026-12-20 14:30 开庭'
      }
    }),
    cases: [
      { id: 'case-huang', name: '黄伟俊诉王路民间借贷纠纷' },
      { id: 'case-other', name: '黄伟康诉某公司劳动争议' }
    ],
    sent,
    calls
  });
  assert.equal(result.ok, true);
  assert.equal(result.analysis?.matchedCaseId, 'case-huang');
  assert.equal(result.analysis?.matchedCaseName, '黄伟俊诉王路民间借贷纠纷');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].caseId, 'case-huang');
  assert.match(sent[0], /黄伟俊诉王路民间借贷纠纷/);
});

test('案号匹配到多个案件 → 不猜，待办不自动登记', async () => {
  const sent: string[] = [];
  const calls: Array<Record<string, unknown>> = [];
  const result = await intake({
    text: `开庭传票 案号${CASE_NUMBER} 定于 2026-12-20 开庭`,
    doc: structure({
      docType: '开庭传票',
      hearing: { date: '2026-12-20', time: null, place: null, quote: '定于 2026-12-20 开庭' }
    }),
    cases: [
      { id: 'case-1', name: '张三诉李四', caseNumber: CASE_NUMBER },
      { id: 'case-2', name: '王五诉赵六', caseNumber: CASE_NUMBER }
    ],
    sent,
    calls
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 0);
  assert.match(sent[0], /匹配到多个案件/);
});

test('扫描件走远程 OCR 时标注来源，且识别结果写入状态', async () => {
  const sent: string[] = [];
  const calls: Array<Record<string, unknown>> = [];
  const state = readState();
  state.downloadedFiles = [
    {
      id: 'file-1',
      fileName: 'document.pdf',
      filePath: path.join(tmpRoot, 'document.pdf'),
      size: 10,
      downloadedAt: new Date().toISOString(),
      sourceUrl: ''
    }
  ];
  writeState(state);

  const result = await intake({
    text: `财产保全结果告知书 案号${CASE_NUMBER} 保全期限至 2027-06-30`,
    usedOcr: true,
    doc: structure({
      docType: '财产保全结果告知书',
      preservation: {
        explicitExpiryDate: '2027-06-30',
        propertyType: '股权',
        propertySummary: '某公司股权',
        court: '法院',
        notes: '',
        quote: '保全期限至 2027-06-30'
      }
    }),
    sent,
    calls
  });
  assert.equal(result.ok, true);
  assert.match(sent[0], /远程 OCR/);
  const persisted = readState().downloadedFiles.find((item) => item.id === 'file-1');
  assert.equal(persisted?.documentAnalysis?.docType, '财产保全结果告知书');
  assert.equal(persisted?.documentAnalysis?.usedOcr, true);
  assert.equal(persisted?.documentAnalysis?.todoIds.length, 1);
});

test('OCR 失败：原始错误写入微信回执和工作台状态，不再空等', async () => {
  const sent: string[] = [];
  const calls: Array<Record<string, unknown>> = [];
  const fileName = 'ocr-failure.pdf';
  const state = readState();
  state.downloadedFiles = [
    {
      id: 'file-ocr-failure',
      fileName,
      filePath: path.join(tmpRoot, fileName),
      size: 10,
      downloadedAt: new Date().toISOString(),
      sourceUrl: ''
    }
  ];
  writeState(state);

  const result = await intake({
    text: '',
    fileName,
    extractionError: '远程 OCR 失败：upstream_invalid_api_key',
    doc: structure({}),
    sent,
    calls
  });
  assert.equal(result.ok, false);
  assert.match(sent[0], /upstream_invalid_api_key/);
  const persisted = readState().downloadedFiles.find((item) => item.id === 'file-ocr-failure');
  assert.equal(persisted?.documentAnalysis?.docType, '识别未完成');
  assert.deepEqual(persisted?.documentAnalysis?.todoIds, []);
  assert.match(persisted?.documentAnalysis?.pendingNotes[0] || '', /upstream_invalid_api_key/);
  assert.equal(calls.length, 0);
});
