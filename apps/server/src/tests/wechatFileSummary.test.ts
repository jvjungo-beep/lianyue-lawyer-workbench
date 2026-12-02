import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-file-summary-test-'));
process.env.WECHAT_CHANNEL_DATA_ROOT = tmpRoot;

const { buildFileSummary } = await import('../wechatChannel/fileSummary.js');
const { confirmArchive, handleWechatCommand } = await import('../wechatChannel/commandAdapter.js');

const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');

after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

test('模型可用时返回结构化摘要', async () => {
  const summary = await buildFileSummary('/any/invoice.pdf', 'invoice.pdf', {
    extractText: async () => '电子发票 发票号码 12345 价税合计 100 元 '.repeat(40),
    summarizeWithModel: async () => '发票号码：12345\n价税合计：100 元\n开票日期：2026-11-27'
  });
  assert.match(summary, /发票号码：12345/);
  assert.match(summary, /价税合计/);
  assert.ok(summary.length <= 600);
});

test('模型失败时降级为本地正文摘录，不把内容发往云端', async () => {
  const summary = await buildFileSummary('/any/invoice.pdf', 'invoice.pdf', {
    extractText: async () => '甲'.repeat(900),
    summarizeWithModel: async () => {
      throw new Error('隐私模式禁止云端模型');
    }
  });
  assert.match(summary, /文件内容摘录/);
  assert.match(summary, /内容过长已截断/);
  assert.ok(summary.length < 700);
});

test('正文为空时返回空字符串，不阻断下载', async () => {
  const summary = await buildFileSummary('/any/x.bin', 'x.bin', {
    extractText: async () => ''
  });
  assert.equal(summary, '');
});

test('下载回执附带摘要，并把摘要存入待确认归档', async () => {
  const filePath = path.join(tmpRoot, 'invoice.pdf');
  fs.writeFileSync(filePath, PDF);
  const result = await handleWechatCommand('/归档 https://example.invalid/f.pdf', {
    confirmArchive: true,
    sender: { fromUserId: 'wx-summary-test' },
    teamTodoGateway: {
      resolveWechatUser: () => ({ personKey: 'person-summary-test', name: '测试成员' }),
      getTeamTodoOverview: async () => ({}),
      createTeamTodo: async () => ({})
    },
    downloader: async () => ({ fileName: 'invoice.pdf', filePath, size: PDF.length }),
    summarizer: async () => '发票号码：TEST123\n价税合计：￥318191.00'
  });
  assert.match(result.text, /【文件内容摘要】/);
  assert.match(result.text, /TEST123/);
  assert.equal(result.pendingArchive?.summary, '发票号码：TEST123\n价税合计：￥318191.00');
});

test('确认回执与登记文件都保留摘要', () => {
  const filePath = path.join(tmpRoot, 'invoice2.pdf');
  fs.writeFileSync(filePath, PDF);
  const confirmed = confirmArchive({
    fileName: 'invoice2.pdf',
    filePath,
    url: 'https://example.invalid/f.pdf',
    size: PDF.length,
    summary: '发票号码：TEST456'
  });
  assert.match(confirmed.text, /【文件内容摘要】/);
  assert.equal(confirmed.file.summary, '发票号码：TEST456');
  assert.ok(fs.existsSync(confirmed.file.filePath));
});
