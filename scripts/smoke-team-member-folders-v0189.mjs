import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const { chromium } = require('playwright-core');
const SHOTS = process.env.UX_SHOTS_DIR || path.join(os.tmpdir(), 'lianyue-ux-shots-v0189');
fs.mkdirSync(SHOTS, { recursive: true });

const REAL_MEMBERS = ['张律师', '李律师'];
const NON_MEMBERS = ['模板', '03案件库', '待办事项', '归档日志', 'obsidian用法研究笔记'];
const ALL_FOLDERS = [...REAL_MEMBERS, ...NON_MEMBERS];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-member-folders-ux-v0189-'));
const storage = path.join(tmp, 'storage');
const todoRoot = path.join(tmp, 'shared-todos');
const workLogRoot = path.join(tmp, 'work-logs');
const privateRoot = path.join(tmp, 'private');
for (const d of [storage, todoRoot, workLogRoot, privateRoot, ...ALL_FOLDERS.map((name) => path.join(workLogRoot, name))]) {
  fs.mkdirSync(d, { recursive: true });
}
process.env.CASE_STORAGE_ROOT = storage;
process.env.TEAM_TODO_DATA_ROOT = privateRoot;
process.env.KINGLEX_DATA_ROOT = path.join(tmp, 'kinglex');
process.env.NODE_ENV = 'test';

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
  if (!condition) throw new Error(`CHECK_FAILED ${name}: ${detail}`);
}

let app;
let browser;
const taskContent = `排除非成员文件夹验收任务-${Date.now().toString(36)}`;
try {
  const { createApp } = await import(pathToFileURL(path.join(ROOT, 'apps/server/dist/index.js')).href);
  const { getWorkbenchBootstrapTicketForLauncher } = await import(pathToFileURL(path.join(ROOT, 'apps/server/dist/workbenchSession.js')).href);
  app = await createApp();
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const H = { 'content-type': 'application/json', 'x-litigation-workbench': '1' };
  async function api(pathname, options = {}) {
    const res = await fetch(address + pathname, { ...options, headers: { ...H, ...(options.headers || {}) } });
    const text = await res.text();
    let body; try { body = JSON.parse(text); } catch { body = text; }
    return { status: res.status, body };
  }

  const roots = await api('/api/team-todos/config', { method: 'PATCH', body: JSON.stringify({ todoRoot, workLogRoot }) });
  check('roots configured', roots.status === 200, JSON.stringify(roots.body).slice(0, 200));
  let cfg = (await api('/api/team-todos/config')).body;
  check('default discovers all 7 folders as candidates',
    (cfg.memberFolderCandidates || []).length === 7 && cfg.memberFolderCandidates.every((c) => !c.excluded),
    JSON.stringify(cfg.memberFolderCandidates));
  check('default members include real and non-member folders',
    ALL_FOLDERS.every((name) => (cfg.members || []).some((m) => m.name === name && m.available)),
    JSON.stringify((cfg.members || []).map((m) => m.name)));
  const zhang = cfg.members.find((m) => m.name === '张律师');
  const li = cfg.members.find((m) => m.name === '李律师');
  check('real members found', Boolean(zhang && li));
  const operatorRes = await api('/api/team-todos/config', { method: 'PATCH', body: JSON.stringify({ currentOperatorPersonKey: zhang.personKey }) });
  check('operator saved', operatorRes.status === 200 && operatorRes.body.currentOperatorPersonKey === zhang.personKey);
  const createdTodo = await api('/api/team-todos', { method: 'POST', body: JSON.stringify({
    content: taskContent, recordedByPersonKey: zhang.personKey, assigneePersonKey: li.personKey,
    operationId: `member-folder-smoke-${Date.now().toString(36)}`, source: 'workbench'
  }) });
  check('synthetic task created', createdTodo.status >= 200 && createdTodo.status < 300, JSON.stringify(createdTodo.body).slice(0, 200));

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  const page = await context.newPage();
  page.on('dialog', async (dialog) => { await dialog.accept(); });
  const ticket = getWorkbenchBootstrapTicketForLauncher();
  await page.goto(`${address}/#wb_bootstrap=${encodeURIComponent(ticket)}`, { waitUntil: 'load' });
  await page.waitForTimeout(1000);
  const start = page.getByRole('button', { name: '开始使用', exact: true });
  if (await start.isVisible().catch(() => false)) await start.click();
  await page.waitForTimeout(800);
  const onboard = page.getByRole('button', { name: /保留数据并继续|^开始使用$/ }).last();
  if (await onboard.isVisible().catch(() => false)) await onboard.click();
  await page.waitForTimeout(1400);

  // 1) 打开团队任务面板：初始 7 个文件夹都被识别为成员列。
  await page.getByRole('button', { name: /查看详情/ }).first().click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: /团队任务设置/ }).click();
  await page.waitForTimeout(1000);
  let panel = page.locator('[role=dialog]').first();
  let columnNames = await panel.locator('section h3').allInnerTexts();
  check('initial panel shows all 7 member columns',
    ALL_FOLDERS.every((name) => columnNames.includes(name)),
    JSON.stringify(columnNames));
  await page.screenshot({ path: path.join(SHOTS, 'v0189-01-panel-all-folders.png') });

  // 2) 进入设置：看到全部候选文件夹与「作为团队成员」复选框。
  await panel.getByRole('button', { name: '任务设置', exact: true }).click();
  await page.waitForTimeout(1200);
  const settingsText = await page.locator('.modal-backdrop').last().innerText();
  check('settings shows member folder section and no-file-move notice',
    settingsText.includes('成员文件夹') && settingsText.includes('只影响本机成员识别；不会移动或删除任何文件'),
    settingsText.slice(0, 300));
  const candidateBoxes = page.locator('input[type=checkbox][aria-label$="作为团队成员"]');
  check('settings renders 7 candidate checkboxes', (await candidateBoxes.count()) === 7, String(await candidateBoxes.count()));
  for (const name of ALL_FOLDERS) {
    const box = page.getByLabel(`${name} 作为团队成员`, { exact: true });
    check(`candidate ${name} initially checked`, (await box.count()) === 1 && (await box.isChecked()), `${await box.count()}`);
  }
  await page.screenshot({ path: path.join(SHOTS, 'v0189-02-settings-all-checked.png') });

  // 3) 取消勾选 5 个非成员目录并保存。
  for (const name of NON_MEMBERS) {
    await page.getByLabel(`${name} 作为团队成员`, { exact: true }).uncheck();
  }
  await page.screenshot({ path: path.join(SHOTS, 'v0189-03-settings-nonmembers-unchecked.png') });
  await page.getByRole('button', { name: '保存目录与操作人' }).click();
  await page.waitForTimeout(1800);

  const afterCfg = (await api('/api/team-todos/config')).body;
  check('excludedMemberFolders persisted via API',
    JSON.stringify([...(afterCfg.excludedMemberFolders || [])].sort()) === JSON.stringify([...NON_MEMBERS].sort()),
    JSON.stringify(afterCfg.excludedMemberFolders));
  check('only real members remain available',
    JSON.stringify((afterCfg.members || []).filter((m) => m.available).map((m) => m.name).sort()) === JSON.stringify([...REAL_MEMBERS].sort()),
    JSON.stringify((afterCfg.members || []).map((m) => [m.name, m.available])));
  check('current operator remains valid after excluding other folders',
    afterCfg.currentOperatorPersonKey === zhang.personKey, String(afterCfg.currentOperatorPersonKey));
  const stored = JSON.parse(fs.readFileSync(path.join(privateRoot, 'team-todos.json'), 'utf8'));
  check('excluded list stored in private config',
    JSON.stringify([...(stored.excludedMemberFolders || [])].sort()) === JSON.stringify([...NON_MEMBERS].sort()),
    JSON.stringify(stored.excludedMemberFolders));
  const overview = (await api('/api/team-todos')).body;
  check('overview hides excluded folders from members',
    JSON.stringify((overview.members || []).filter((m) => m.available).map((m) => m.name).sort()) === JSON.stringify([...REAL_MEMBERS].sort()),
    JSON.stringify((overview.members || []).map((m) => m.name)));
  check('overview current operator remains valid', overview.currentOperator?.personKey === zhang.personKey);

  // 设置页保存后立即反映：勾选状态、成员 chips、当前操作人下拉。
  for (const name of NON_MEMBERS) {
    const box = page.getByLabel(`${name} 作为团队成员`, { exact: true });
    check(`excluded folder ${name} remains visible unchecked for restore`,
      (await box.count()) === 1 && !(await box.isChecked())
      && (await box.locator('..').innerText()).includes('已排除'),
      await box.locator('..').innerText().catch(() => 'missing'));
  }
  const chipNames = await page.locator('[data-member-chip]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-member-chip')));
  check('member chips only contain real members',
    JSON.stringify([...chipNames].sort()) === JSON.stringify([...REAL_MEMBERS].sort()), JSON.stringify(chipNames));
  const operatorSelect = page.getByLabel('当前团队任务操作人');
  const operatorOptions = await operatorSelect.locator('option').allInnerTexts();
  check('operator dropdown only contains real members',
    operatorOptions.includes('张律师') && operatorOptions.includes('李律师')
    && NON_MEMBERS.every((name) => !operatorOptions.includes(name)),
    JSON.stringify(operatorOptions));
  check('operator dropdown keeps 张律师 selected', (await operatorSelect.inputValue()) === zhang.personKey, await operatorSelect.inputValue());
  const zhangRow = await page.getByLabel('张律师 作为团队成员', { exact: true }).locator('..').innerText();
  check('settings marks current operator folder', zhangRow.includes('已纳入') && zhangRow.includes('当前操作人'), zhangRow);
  await page.screenshot({ path: path.join(SHOTS, 'v0189-04-settings-after-exclude.png') });

  // 4) 关闭后重进面板与设置：排除仍保持，面板成员列/操作人下拉只剩真人成员。
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: /团队任务设置/ }).click();
  await page.waitForTimeout(1000);
  panel = page.locator('[role=dialog]').first();
  columnNames = await panel.locator('section h3').allInnerTexts();
  check('panel columns only contain real members after save',
    JSON.stringify([...columnNames].sort()) === JSON.stringify([...REAL_MEMBERS].sort()), JSON.stringify(columnNames));
  const quickOptions = await panel.getByLabel('快速切换当前操作人').locator('option').allInnerTexts();
  check('panel quick operator options only contain real members',
    JSON.stringify([...quickOptions].sort()) === JSON.stringify([...REAL_MEMBERS].sort()), JSON.stringify(quickOptions));
  await page.screenshot({ path: path.join(SHOTS, 'v0189-05-panel-after-exclude.png') });

  await panel.getByRole('button', { name: '任务设置', exact: true }).click();
  await page.waitForTimeout(1200);
  const reopenedText = await page.locator('.modal-backdrop').last().innerText();
  check('reopened settings still shows excluded state for non-members',
    NON_MEMBERS.every((name) => reopenedText.includes(name)) && reopenedText.includes('已排除'),
    reopenedText.slice(0, 400));
  for (const name of NON_MEMBERS) {
    const box = page.getByLabel(`${name} 作为团队成员`, { exact: true });
    check(`reopened settings keeps ${name} unchecked`, !(await box.isChecked()));
  }
  check('reopened settings still keeps real member folders checked',
    (await page.getByLabel('张律师 作为团队成员', { exact: true }).isChecked())
    && (await page.getByLabel('李律师 作为团队成员', { exact: true }).isChecked()));
  await page.screenshot({ path: path.join(SHOTS, 'v0189-06-settings-reopened.png') });

  // 5) 重新勾选恢复：模板恢复为成员且沿用原身份，其余排除保持。
  await page.getByLabel('模板 作为团队成员', { exact: true }).check();
  await page.getByRole('button', { name: '保存目录与操作人' }).click();
  await page.waitForTimeout(1800);
  const restoredCfg = (await api('/api/team-todos/config')).body;
  const remainingExcluded = NON_MEMBERS.filter((name) => name !== '模板');
  check('restored folder removed from excluded list',
    JSON.stringify([...(restoredCfg.excludedMemberFolders || [])].sort()) === JSON.stringify([...remainingExcluded].sort()),
    JSON.stringify(restoredCfg.excludedMemberFolders));
  check('restored folder available again with 3 members',
    JSON.stringify((restoredCfg.members || []).filter((m) => m.available).map((m) => m.name).sort()) === JSON.stringify(['张律师', '李律师', '模板'].sort()),
    JSON.stringify((restoredCfg.members || []).map((m) => [m.name, m.available])));
  check('restored identity matches original candidate personKey',
    restoredCfg.memberFolderCandidates.find((c) => c.name === '模板')?.excluded === false
    && Boolean(restoredCfg.members.find((m) => m.name === '模板' && m.available)),
    JSON.stringify(restoredCfg.memberFolderCandidates.find((c) => c.name === '模板')));
  check('operator stays valid after restore', restoredCfg.currentOperatorPersonKey === zhang.personKey);
  const restoredRow = await page.getByLabel('模板 作为团队成员', { exact: true }).locator('..').innerText();
  check('restored folder UI shows 已纳入', restoredRow.includes('已纳入') && !restoredRow.includes('已排除'), restoredRow);
  const restoredChips = await page.locator('[data-member-chip]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-member-chip')));
  check('member chips include restored folder',
    JSON.stringify([...restoredChips].sort()) === JSON.stringify(['张律师', '李律师', '模板'].sort()), JSON.stringify(restoredChips));
  await page.screenshot({ path: path.join(SHOTS, 'v0189-07-settings-restored-template.png') });

  console.log(JSON.stringify({ ok: true, shots: SHOTS, checks: results }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ ok: false, shots: SHOTS, checks: results, error: error?.stack || String(error) }, null, 2));
  process.exitCode = 1;
} finally {
  try { await browser?.close(); } catch {}
  try { await app?.close(); } catch {}
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}
