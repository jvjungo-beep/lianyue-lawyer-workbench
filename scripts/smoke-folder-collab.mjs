import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-folder-collab-smoke-'));
const storage = path.join(tmp, 'storage');
const privateRoot = path.join(tmp, 'private');
const collabRoot = path.join(tmp, 'collab');
const kinglexRoot = path.join(tmp, 'kinglex');
const caseRoot = path.join(tmp, 'cases', '甲案');
const isolatedHome = path.join(tmp, 'isolated-home');
const isolatedNutstoreRoot = path.join(tmp, 'isolated-nutstore-root');
const isolatedNutstoreDb = path.join(tmp, 'isolated-nutstore.db');
for (const dir of [storage, privateRoot, collabRoot, kinglexRoot, caseRoot, isolatedHome, isolatedNutstoreRoot]) fs.mkdirSync(dir, { recursive: true });
{
  const nutstoreDb = new DatabaseSync(isolatedNutstoreDb);
  try {
    nutstoreDb.exec('CREATE TABLE IF NOT EXISTS sndconfigcafebabe (key TEXT PRIMARY KEY, value TEXT)');
    nutstoreDb.prepare('INSERT OR REPLACE INTO sndconfigcafebabe(key,value) VALUES(?,?)')
      .run('sandbox_name', JSON.stringify({ absPath: isolatedNutstoreRoot }));
  } finally {
    nutstoreDb.close();
  }
}
const caseId = 'smoke-folder-collab-case';
const portableId = 'case_abcdef0123456789';
const caseName = '甲案';
const authorName = '张律师';

// 在加载应用模块前隔离 HOME、配置与坚果云根发现，避免读取真实用户目录或外置卷。
process.env.HOME = isolatedHome;
process.env.USERPROFILE = isolatedHome;
process.env.XDG_CONFIG_HOME = path.join(isolatedHome, '.config');
process.env.LOCAL_SKILL_DIRS = path.join(isolatedHome, 'skills');
process.env.NUTSTORE_DB_PATH = isolatedNutstoreDb;
process.env.CASE_STORAGE_ROOT = storage;
process.env.TEAM_TODO_DATA_ROOT = privateRoot;
process.env.TEAM_COLLAB_DATA_ROOT = collabRoot;
process.env.KINGLEX_DATA_ROOT = kinglexRoot;
process.env.NODE_ENV = 'test';

const { chromium } = require('playwright-core');

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
  if (!condition) throw new Error(`CHECK_FAILED ${name}: ${detail}`);
}

let app;
let browser;
try {
  const { createApp } = await import(pathToFileURL(path.join(ROOT, 'apps/server/dist/index.js')).href);
  const { getWorkbenchBootstrapTicketForLauncher } = await import(pathToFileURL(path.join(ROOT, 'apps/server/dist/workbenchSession.js')).href);
  const { saveCaseRow, updateCaseRootPath } = await import(pathToFileURL(path.join(ROOT, 'apps/server/dist/db.js')).href);
  const { bindCaseIdentity } = await import(pathToFileURL(path.join(ROOT, 'apps/server/dist/caseIdentity.js')).href);
  const { createLawyer } = await import(pathToFileURL(path.join(ROOT, 'apps/server/dist/lawyerService.js')).href);
  const { discoverNutstoreSyncRoots } = await import(pathToFileURL(path.join(ROOT, 'apps/server/dist/nutstoreRoots.js')).href);
  const discovered = discoverNutstoreSyncRoots({ forceRefresh: true });
  check('nutstore root discovery isolated to temp sandbox',
    discovered.roots.every((root) => path.resolve(root.path).startsWith(path.resolve(tmp))),
    JSON.stringify(discovered.roots.map((root) => root.path)));
  check('HOME isolated to temp sandbox', path.resolve(process.env.HOME || '') === path.resolve(isolatedHome), String(process.env.HOME));

  app = await createApp();
  saveCaseRow({
    caseId,
    caseName,
    caseNumber: '（2026）合成冒烟1号',
    court: '',
    causeOfAction: '',
    stage: '一审',
    ourPosition: 'plaintiff',
    ourParties: [],
    opponentParties: [],
    thirdParties: [],
    templateKey: 'civil_first',
    autoArchiveThreshold: 0.85,
    updatedAt: ''
  }, caseRoot, true);
  bindCaseIdentity(caseId, portableId);
  const lawyer = createLawyer({ name: authorName, isDefault: true });
  const address = await app.listen({ port: 0, host: '127.0.0.1' });

  const noSession = await fetch(`${address}/api/cases/${caseId}/folder-collab`);
  check('no-session GET rejected 403', noSession.status === 403, String(noSession.status));

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  await context.addInitScript(({ id, name }) => {
    try { window.localStorage.setItem('litigation.work-author.v1', JSON.stringify({ id, name })); } catch { /* ignore */ }
  }, { id: lawyer.id, name: authorName });
  const page = await context.newPage();
  const dialogMessages = [];
  page.on('dialog', async (dialog) => { dialogMessages.push(dialog.message()); await dialog.accept(); });
  const ticket = getWorkbenchBootstrapTicketForLauncher();
  await page.goto(`${address}/#wb_bootstrap=${encodeURIComponent(ticket)}`, { waitUntil: 'load' });
  await page.waitForTimeout(1000);
  const start = page.getByRole('button', { name: '开始使用', exact: true });
  if (await start.isVisible().catch(() => false)) await start.click();
  await page.waitForTimeout(800);
  const onboard = page.getByRole('button', { name: /保留数据并继续|^开始使用$/ }).last();
  if (await onboard.isVisible().catch(() => false)) await onboard.click();
  await page.waitForTimeout(1400);

  await page.getByLabel(`进入案件 ${caseName}`).click();
  await page.waitForTimeout(1200);
  await page.getByRole('tab', { name: '待办事项' }).click();
  await page.waitForTimeout(500);
  const openButton = page.getByRole('button', { name: '文件夹协作', exact: true }).first();
  await openButton.waitFor({ state: 'visible', timeout: 6000 });
  await openButton.click();
  const dialog = page.getByRole('dialog', { name: '文件夹协作' });
  await dialog.waitFor({ state: 'visible', timeout: 6000 });
  await page.waitForTimeout(700);

  const initialText = await dialog.innerText();
  check('panel shows persistent notice', initialText.includes('保存到本案文件夹。现在和以后同步此文件夹的人都能看到全部记录。'));
  check('panel shows case name and current author', initialText.includes(caseName) && initialText.includes(authorName), initialText.slice(0, 240));
  check('empty panel has no degraded warning', !initialText.includes('已停止写入'), initialText.slice(0, 240));

  // P1-2: 换目录版本后隔离草稿与重试，重新确认后才能再次提交
  await dialog.getByLabel('任务内容').fill('根目录变化前草稿');
  const movedCaseRoot = path.join(tmp, 'cases', '甲案-移动中');
  fs.renameSync(caseRoot, movedCaseRoot);
  updateCaseRootPath(caseId, movedCaseRoot);
  await dialog.getByRole('button', { name: '刷新', exact: true }).click();
  await dialog.getByText('案件目录版本已变化').waitFor({ state: 'visible', timeout: 6000 });
  check('root revision change isolates draft',
    (await dialog.getByLabel('任务内容').inputValue()) === '' && (await dialog.getByText('案件目录版本已变化').count()) > 0,
    await dialog.getByLabel('任务内容').inputValue());
  fs.renameSync(movedCaseRoot, caseRoot);
  updateCaseRootPath(caseId, caseRoot);
  await dialog.getByRole('button', { name: '刷新', exact: true }).click();
  await page.waitForTimeout(700);

  const taskContent = `冒烟协作任务-${Date.now().toString(36)}`;
  await dialog.getByLabel('任务内容').fill(taskContent);
  await dialog.getByRole('button', { name: '新建任务' }).click();
  await dialog.getByText('已写入本案文件夹').waitFor({ state: 'visible', timeout: 6000 });
  await dialog.getByText(taskContent).waitFor({ state: 'visible', timeout: 6000 });
  check('task visible after create', true);

  const pendingSection = dialog.locator('section[aria-label="待办任务"]');
  await pendingSection.getByText(taskContent).waitFor({ state: 'visible', timeout: 4000 });
  const taskCardText = await pendingSection.locator('article', { hasText: taskContent }).innerText();
  check('task card shows name and UUID short code', /张律师 · [a-f0-9]{8}/.test(taskCardText), taskCardText);
  await pendingSection.locator('article', { hasText: taskContent }).getByRole('button', { name: '办结' }).click();
  await dialog.locator('section[aria-label="已办任务"]').getByText(taskContent).waitFor({ state: 'visible', timeout: 6000 });
  check('task completed via UI', true);
  check('confirm dialog lists action/object/assignee with UUID short code',
    dialogMessages.some((message) => message.includes('确认办结该任务') && message.includes('负责人：张律师 · ') && /[a-f0-9]{8}/.test(message)),
    JSON.stringify(dialogMessages));
  await dialog.locator('section[aria-label="已办任务"]').locator('article', { hasText: taskContent }).getByRole('button', { name: '展开详情' }).click();
  const completedText = await dialog.locator('section[aria-label="已办任务"]').innerText();
  check('completed task shows operator/event detail', completedText.includes('完成待办') && completedText.includes(authorName), completedText.slice(0, 300));

  await dialog.locator('section[aria-label="已办任务"]').locator('article', { hasText: taskContent }).getByRole('button', { name: '重新打开' }).click();
  await dialog.locator('section[aria-label="待办任务"]').getByText(taskContent).waitFor({ state: 'visible', timeout: 6000 });
  check('task reopened via UI', true);

  await dialog.getByRole('tab', { name: /日志/ }).click();
  await page.waitForTimeout(300);
  const logContent = `冒烟协作日志-${Date.now().toString(36)}`;
  await dialog.getByLabel('日志正文').fill(logContent);
  await dialog.getByRole('button', { name: '写入日志' }).click();
  await dialog.getByText(logContent).waitFor({ state: 'visible', timeout: 6000 });
  const logText = await dialog.innerText();
  check('log visible after create', logText.includes(logContent));
  check('log tab has no edit/delete/withdraw buttons', !(await dialog.getByRole('button').allInnerTexts()).some((text) => /^(编辑|删除|撤回)/.test(text.trim())));

  // 落盘核验：共享树只有协议文件，私有映射不进入共享树
  const base = path.join(caseRoot, '协作记录', '工作台', 'v1', 'data');
  const walkFiles = (dir) => {
    if (!fs.existsSync(dir)) return [];
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walkFiles(full));
      else out.push(full);
    }
    return out;
  };
  const sharedFiles = walkFiles(base);
  check('shared protocol files created', sharedFiles.some((file) => /tasks\/items\/todo_[a-f0-9-]+\.json$/.test(file))
    && sharedFiles.some((file) => /authors\/[a-f0-9-]+\/logs\/\d{4}-\d{2}\/\d{4}-\d{2}-\d{2}_log_.+\.md$/.test(file)), JSON.stringify(sharedFiles));
  const contents = sharedFiles.map((file) => fs.readFileSync(file, 'utf8')).join('\n');
  check('task and log content persisted', contents.includes(taskContent) && contents.includes(logContent));
  check('shared files contain no absolute local path', !contents.includes(tmp) && !contents.includes(storage) && !contents.includes(caseRoot));
  check('shared tree has no sqlite/wal/shm/mapping', !sharedFiles.some((file) => /\.db$|-wal$|-shm$|folder-collab-authors\.json$/.test(file)));
  check('private author mapping exists outside case tree', fs.existsSync(path.join(privateRoot, 'folder-collab-authors.json')));
  const mappingText = fs.readFileSync(path.join(privateRoot, 'folder-collab-authors.json'), 'utf8');
  check('author mapping has one uuid', /"memberUuid":"[a-f0-9-]{36}"/.test(mappingText), mappingText);

  await dialog.getByRole('button', { name: '关闭文件夹协作' }).click();
  await page.waitForTimeout(300);
  check('dialog closed', await dialog.isHidden());

  console.log(JSON.stringify({ ok: true, checks: results }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ ok: false, checks: results, error: error?.stack || String(error) }, null, 2));
  process.exitCode = 1;
} finally {
  try { await browser?.close(); } catch { /* ignore */ }
  try { await app?.close(); } catch { /* ignore */ }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
}
