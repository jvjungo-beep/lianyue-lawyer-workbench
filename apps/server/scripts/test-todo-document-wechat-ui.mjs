import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';

// Run after pnpm build. The server, browser and WeChat dependencies are isolated.
const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-todo-wechat-ui-'));
const privateRoot = path.join(storage, 'wechat');
process.env.CASE_STORAGE_ROOT = path.join(storage, 'cases');
process.env.WECHAT_CHANNEL_DATA_ROOT = privateRoot;
process.env.KINGLEX_DATA_ROOT = path.join(storage, 'kinglex');
process.env.NODE_ENV = 'test';
const headers = { 'x-litigation-workbench': '1' };
const caseName = '测试甲与测试乙买卖合同纠纷';
const fileName = '验收传票.pdf';
const creds = { botToken: 'mock', ilinkBotId: 'mock', ilinkUserId: 'mock', baseUrl: 'https://example.invalid', boundAt: '' };
const message = { message_id: 192, from_user_id: 'test-chat', item_list: [{ text_item: { text: '测试微信记录全文' } }] };
let app;
let browser;
try {
  const { createApp } = await import('../dist/index.js');
  const { saveWechatConversation } = await import('../dist/wechatChannel/conversation.js');
  const { runDocumentIntake } = await import('../dist/wechatChannel/documentIntake.js');
  const { processWechatUpdateBatch } = await import('../dist/wechatChannel/service.js');
  const { getCaseRow, getDb } = await import('../dist/db.js');
  app = await createApp();
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const created = await app.inject({ method: 'POST', url: '/api/cases', headers, payload: { caseName } });
  assert.equal(created.statusCode, 200, created.body);
  const caseId = created.json().profile.caseId;
  const caseRoot = getCaseRow(caseId).rootPath;
  fs.mkdirSync(path.join(caseRoot, '法院文件'), { recursive: true });
  fs.mkdirSync(path.join(privateRoot, 'wechat-inbox', 'confirmed'), { recursive: true });
  const filePath = path.join(privateRoot, 'wechat-inbox', 'confirmed', fileName);
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Original summons fixture');
  fs.writeFileSync(filePath, await pdf.save());
  const result = await runDocumentIntake({
    fileName, filePath, sourceUrl: 'https://example.invalid/court-test', from: 'test-chat', creds,
    trackDecision: true, ensureProcessingTodo: true, cases: [],
    extractText: async () => ({ text: '测试传票，定于 2026-12-20 09:30 开庭', usedOcr: false }),
    extractStructure: async () => ({
      isCourtDocument: true, docType: '开庭传票', summary: '测试材料的庭期摘要', caseNumber: '（2026）粤01民初456号',
      court: null, parties: [],
      hearing: { date: '2026-12-20', time: '09:30', quote: '定于 2026-12-20 09:30 开庭' },
      preservation: { explicitExpiryDate: null }, relationAnalysis: '隔离测试'
    })
  });
  assert.equal(result.ok, true, result.text);
  const hearingTodo = (await app.inject('/api/standalone-todos')).json().items.find(item => item.title.startsWith('开庭'));
  const base = `/api/standalone-todos/${hearingTodo.id}`;
  assert.equal((await app.inject(`${base}/original`)).headers['content-type'], 'application/pdf');
  assert.match((await app.inject(`${base}/original?download=1`)).headers['content-disposition'], /^attachment/);
  assert.equal((await app.inject({ method: 'POST', url: `${base}/archive`, headers, payload: { caseId, folderPath: '../其他案件' } })).statusCode, 409);
  const recommendation = (await app.inject(`${base}/document?caseId=${caseId}`)).json().archive.folderPath;
  assert.match(recommendation, /^(法院文件|04_法院程序文件\/01_立案与传票通知)$/);

  for (let n = 1; n <= 55; n += 1) {
    saveWechatConversation({ key: `old-${n}`, at: new Date().toISOString(),
      direction: 'incoming', sender: 'older-thread', text: `可翻页的历史消息 ${n}`, status: 'processed' });
  }
  let resolveCommand;
  let commands = 0;
  const delayed = new Promise(resolve => { resolveCommand = resolve; });
  const batch = { msgs: [message, { message_id: 193, from_user_id: 'test-chat', item_list: [{ type: 2 }] }], getUpdatesBuf: 'mock-cursor' };
  const command = processWechatUpdateBatch(batch, creds, {
    handleCommand: async () => { commands += 1; return delayed; },
    sendText: async ({ text }) => { if (text.startsWith('测试写入')) throw new Error('模拟微信发送失败'); }
  });
  // The pending command becomes visible before its first reply.
  const pending = (await app.inject('/api/wechat/conversations')).json().entries;
  assert.ok(pending.some(entry => entry.text === '测试微信记录全文' && entry.status === 'processing'));
  resolveCommand({ text: '测试写入完成后的完整回复' });
  await assert.rejects(command, /模拟微信发送失败/);
  await processWechatUpdateBatch(batch, creds, { sendText: async () => {}, handleCommand: async () => { commands += 1; } });
  assert.equal(commands, 1);
  const alienOrigin = await app.inject({ url: '/api/wechat/conversations', headers: { origin: 'https://example.invalid' } });
  assert.equal(alienOrigin.statusCode, 403);

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(12000);
  await page.goto(address);
  const start = page.getByRole('button', { name: /^(开始使用|保留数据并继续)$/ });
  const openHistory = page.getByRole('button', { name: '微信 Bot 记录' });
  await start.or(openHistory).first().waitFor();
  if (await start.isVisible()) await start.click();
  await openHistory.click();
  const history = page.getByRole('dialog', { name: '微信 Bot 沟通记录' });
  await history.getByText('测试微信记录全文', { exact: true }).waitFor();
  await history.getByText('模拟微信发送失败', { exact: true }).waitFor();
  await history.getByText('微信接口已接收', { exact: true }).first().waitFor();
  await history.getByText('非文本消息', { exact: true }).waitFor();
  await history.getByRole('button', { name: '加载更早记录' }).click();
  await history.getByText('可翻页的历史消息 1', { exact: true }).waitFor();
  const query = history.getByRole('searchbox');
  await query.fill('测试写入完成后的完整回复');
  await history.getByText('测试写入完成后的完整回复', { exact: true }).first().waitFor();
  await history.getByRole('button', { name: '关闭' }).click();

  const dashboard = (await app.inject('/api/dashboard')).json();
  assert.ok(dashboard.standaloneTodos.some(todo => todo.id === hearingTodo.id));
  const row = page.locator('#standalone-todos .divide-y > div').filter({ hasText: hearingTodo.title });
  await row.getByRole('button', { name: '查看原件并归档' }).click();
  const original = page.getByRole('dialog', { name: '未立项待办原件' });
  await original.locator('iframe[title="原件预览"]').waitFor();
  const select = original.getByRole('combobox');
  await select.fill(caseName);
  await original.getByRole('option', { name: new RegExp(caseName) }).click();
  await original.getByText(recommendation, { exact: true }).waitFor();
  assert.equal(fs.existsSync(path.join(caseRoot, recommendation, fileName)), false);
  await original.getByRole('button', { name: '确认归档并转入待办' }).click();
  await original.getByText('已归档并转入案件待办', { exact: true }).waitFor();
  assert.deepEqual(fs.readFileSync(path.join(caseRoot, recommendation, fileName)), fs.readFileSync(filePath));
  const caseHearing = getDb().prepare("SELECT event_time, source_doc_id FROM deadlines WHERE case_id=? AND event_type='开庭'").get(caseId);
  assert.equal(caseHearing.event_time, '09:30');
  assert.ok(caseHearing.source_doc_id);
  assert.equal((await app.inject('/api/standalone-todos')).json().items.length, 0);
  console.log('微信历史、原件预览、实际入卷和待办转入验收通过');
} finally {
  await browser?.close();
  await app?.close();
  fs.rmSync(storage, { recursive: true, force: true });
}
