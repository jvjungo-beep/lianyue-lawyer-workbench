import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

// Run after pnpm build. Uses a temporary ledger and the real registration API.
const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-scan-ui-'));
const roots = Array.from({ length: 40 }, (_, index) => path.join(storage, `模拟同步目录-${index + 1}`));
const timestamp = new Date().toISOString();
const candidates = ['浏览器验收模拟案件甲', '浏览器验收模拟案件乙', '浏览器验收模拟案件丙'].map((caseName, index) => ({
  id: `test-${index + 1}`, caseName, absPath: path.join(roots[0], caseName), relPath: caseName,
  category: 'civil', reason: '模拟扫描结果', confidence: 1, fileCount: 1,
  sourceRootPath: roots[0], discoveredAt: timestamp, updatedAt: timestamp
}));
const [first, broken, excludedFromSelection] = candidates;
let app;
let browser;
try {
  process.env.CASE_STORAGE_ROOT = storage;
  process.env.KINGLEX_DATA_ROOT = path.join(storage, 'kinglex');
  process.env.NODE_ENV = 'test';
  for (const root of roots) fs.mkdirSync(root);
  fs.mkdirSync(first.absPath);
  fs.mkdirSync(excludedFromSelection.absPath);
  fs.writeFileSync(broken.absPath, '模拟登记前目录变为普通文件');
  fs.writeFileSync(path.join(storage, '.incremental-case-scan.json'), JSON.stringify({
    config: { roots, enabled: false, intervalMinutes: 60 },
    candidates: Object.fromEntries(candidates.map(item => [item.id, { item, fingerprint: item.id }])),
    lastError: 'AI 目录分析失败：Connection error.'
  }));

  const { createApp } = await import('../dist/index.js');
  app = await createApp();
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 640 } });
  await page.goto(address);
  const start = page.getByRole('button', { name: '开始使用', exact: true });
  const openCandidates = page.getByRole('button', { name: '发现 3 个新增案件' });
  await start.or(openCandidates).first().waitFor();
  if (await start.isVisible()) await start.click();
  await openCandidates.click();

  const dialog = page.getByRole('dialog', { name: '新增案件检查' });
  const confirm = dialog.getByRole('button', { name: '确认纳入看板' });
  const checkbox = item => dialog.getByRole('checkbox', { name: `勾选 ${item.caseName}` });
  const assertOnScreen = async locator => {
    const box = await locator.boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= page.viewportSize().height, '控件需要完整显示在视口内');
    assert.ok(await locator.evaluate(button => {
      const rect = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }), '控件不得被裁切或遮挡');
  };
  await checkbox(first).waitFor();
  await assertOnScreen(confirm);
  await dialog.getByText('检查设置与手动扫描', { exact: true }).click();
  await dialog.getByRole('button', { name: '保存设置' }).waitFor();
  await assertOnScreen(confirm);
  await dialog.getByText('检查设置与手动扫描', { exact: true }).click();
  await dialog.getByText(/最近一次自动检查失败/).waitFor();

  await checkbox(excludedFromSelection).uncheck();
  const category = dialog.getByLabel(`修改 ${first.caseName} 业务类别`);
  await category.selectOption('retainer');
  await page.waitForResponse(response => new URL(response.url()).pathname === '/api/scan/incremental/candidates');
  assert.equal(await checkbox(excludedFromSelection).isChecked(), false);
  assert.equal(await category.inputValue(), 'retainer');
  const search = dialog.getByPlaceholder('筛选案名、父项目或 AI 依据');
  await search.fill(first.caseName);
  await dialog.getByText('已勾选 2 个案件，其中 1 个在当前筛选之外').waitFor();

  await confirm.click();
  await dialog.getByRole('status').filter({ hasText: '已纳入看板 1 个案件；1 个登记失败' }).waitFor();
  await search.clear();
  await dialog.getByText(/目录不存在或不可访问/).waitFor();
  assert.equal(await checkbox(broken).isChecked(), true);
  assert.equal(await checkbox(excludedFromSelection).isChecked(), false);

  fs.unlinkSync(broken.absPath);
  fs.mkdirSync(broken.absPath);
  await confirm.click();
  await dialog.getByRole('status').filter({ hasText: '已纳入看板 1 个案件' }).waitFor();
  await dialog.getByRole('button', { name: '返回看板' }).click();
  await page.getByRole('button', { name: `进入案件 ${first.caseName}` }).waitFor();
  await page.getByRole('button', { name: `进入案件 ${broken.caseName}` }).waitFor();
  assert.equal(await page.getByRole('button', { name: `进入案件 ${excludedFromSelection.caseName}` }).count(), 0);
  const { cases } = await (await page.request.get(`${address}/api/cases`)).json();
  assert.equal(cases.find(item => item.name === first.caseName)?.businessCategory, 'retainer');
  await page.getByRole('button', { name: '发现 1 个新增案件' }).waitFor();
  console.log('新增案件浏览器回归通过');
} finally {
  await browser?.close();
  await app?.close();
  fs.rmSync(storage, { recursive: true, force: true });
}
