import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const { chromium } = require('playwright-core');
const SHOTS = process.env.UX_SHOTS_DIR || path.join(os.tmpdir(), 'lianyue-ux-shots-v0186');
fs.mkdirSync(SHOTS, { recursive: true });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-task-ux-v0186-'));
const storage = path.join(tmp, 'storage');
const todoRoot = path.join(tmp, 'shared-todos');
const workLogRoot = path.join(tmp, 'work-logs');
const privateRoot = path.join(tmp, 'private');
for (const d of [storage, todoRoot, workLogRoot, privateRoot, path.join(workLogRoot, '张律师'), path.join(workLogRoot, '李律师')]) {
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
const taskContent = `整理甲案补充证据目录并核对签收页码-${Date.now().toString(36)}`;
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
  await api('/api/team-todos/config', { method: 'PATCH', body: JSON.stringify({ todoRoot, workLogRoot }) });
  const cfg = (await api('/api/team-todos/config')).body;
  const zhang = (cfg.members || []).find((m) => m.name === '张律师');
  const li = (cfg.members || []).find((m) => m.name === '李律师');
  check('members discovered', Boolean(zhang && li), JSON.stringify((cfg.members || []).map((m) => m.name)));
  await api('/api/team-todos/config', { method: 'PATCH', body: JSON.stringify({ currentOperatorPersonKey: zhang.personKey }) });
  const caseRes = await api('/api/cases', { method: 'POST', body: JSON.stringify({ caseName: '验收甲案' }) });
  check('case created', caseRes.status >= 200 && caseRes.status < 300, JSON.stringify(caseRes.body).slice(0, 200));

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  const page = await context.newPage();
  const dialogs = [];
  let nextDialogAction = 'accept';
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.message());
    if (nextDialogAction === 'dismiss') await dialog.dismiss();
    else await dialog.accept();
  });
  const ticket = getWorkbenchBootstrapTicketForLauncher();
  await page.goto(`${address}/#wb_bootstrap=${encodeURIComponent(ticket)}`, { waitUntil: 'load' });
  await page.waitForTimeout(1000);
  const start = page.getByRole('button', { name: '开始使用', exact: true });
  if (await start.isVisible().catch(() => false)) await start.click();
  await page.waitForTimeout(800);
  const onboard = page.getByRole('button', { name: /保留数据并继续|^开始使用$/ }).last();
  if (await onboard.isVisible().catch(() => false)) await onboard.click();
  await page.waitForTimeout(1400);

  // 1) Create task on schedule as 张律师, assigned to 李律师
  await page.getByRole('button', { name: /查看详情/ }).first().click();
  await page.waitForTimeout(800);
  check('key milestones wording', (await page.getByText('开庭与保全关键节点').count()) > 0, 'missing 开庭与保全关键节点');
  await page.getByRole('button', { name: '新增任务', exact: true }).click();
  await page.waitForTimeout(400);
  await page.getByLabel('负责人').selectOption({ label: '李律师' });
  const due = new Date(); due.setDate(due.getDate() + 2);
  await page.getByLabel(/截止日期/).fill(due.toISOString().slice(0, 10));
  const caseSel = page.getByLabel('关联案件（可选）');
  const opts = await caseSel.locator('option').allInnerTexts();
  if (opts.some((o) => o.includes('验收甲案'))) await caseSel.selectOption({ label: '验收甲案' });
  await page.locator('textarea').last().fill(taskContent);
  await page.getByRole('button', { name: '创建任务', exact: true }).click();
  await page.waitForTimeout(1300);
  let card = page.locator('article').filter({ hasText: taskContent }).first();
  let cardText = await card.innerText();
  check('card shows 待接手 badge', cardText.includes('待接手'), cardText);
  check('non-assignee has no direct 确认接手 button', (await card.getByRole('button', { name: '确认接手', exact: true }).count()) === 0, cardText);
  check('card exposes 改派 button', (await card.getByRole('button', { name: '改派', exact: true }).count()) === 1, cardText);
  await page.screenshot({ path: path.join(SHOTS, 'v0186-01-schedule-pending.png') });

  // 2) Stay on schedule page, open team task panel via 团队任务设置, switch operator -> event auto-refresh (P2-A)
  check('non-assignee schedule card starts with 代为办结', cardText.includes('代为办结'), cardText);
  await page.getByRole('button', { name: /团队任务设置/ }).click();
  await page.waitForTimeout(1000);
  const quick = page.getByLabel('快速切换当前操作人');
  check('quick operator switcher present', (await quick.count()) === 1);
  await quick.selectOption(li.personKey);
  await page.waitForTimeout(1200);
  const panelText = await page.locator('[role=dialog]').first().innerText();
  check('quick switch saved and refreshed', panelText.includes('当前操作人已切换为') && panelText.includes('李律师'), panelText.slice(0, 300));
  await page.screenshot({ path: path.join(SHOTS, 'v0186-02-quick-switch-li.png') });
  await page.getByRole('button', { name: '关闭团队任务' }).click();
  await page.waitForTimeout(800);
  await page.waitForFunction((content) => {
    const articles = Array.from(document.querySelectorAll('article'));
    const found = articles.find((article) => article.textContent?.includes(content));
    return Boolean(found && found.textContent?.includes('确认接手') && found.textContent?.includes('办结')
      && !found.textContent?.includes('代为办结'));
  }, taskContent, { timeout: 5000 }).catch(() => undefined);
  card = page.locator('article').filter({ hasText: taskContent }).first();
  cardText = await card.innerText();
  check('P2-A settings event auto-refreshed schedule operator without manual refresh',
    cardText.includes('确认接手') && cardText.includes('办结') && !cardText.includes('代为办结'), cardText);

  // 3) Schedule as 李律师: direct accept on card -> 已接手 badge, no accept button
  check('assignee card shows 待接手 + 确认接手 button',
    (await card.innerText()).includes('待接手') && (await card.getByRole('button', { name: '确认接手', exact: true }).count()) === 1,
    await card.innerText());
  await card.getByRole('button', { name: '确认接手', exact: true }).click();
  await page.waitForTimeout(1200);
  card = page.locator('article').filter({ hasText: taskContent }).first();
  cardText = await card.innerText();
  check('after direct accept card shows 已接手 and no accept button',
    cardText.includes('已接手') && (await card.getByRole('button', { name: '确认接手', exact: true }).count()) === 0, cardText);
  let overview = (await api('/api/team-todos')).body;
  let item = (overview.activeItems || []).find((entry) => entry.content === taskContent);
  check('accepted event appended', Boolean(item && (item.events || []).some((event) => event.type === 'accepted')), JSON.stringify(item?.events?.map((e) => e.type)));
  await page.screenshot({ path: path.join(SHOTS, 'v0186-03-schedule-accepted.png') });

  // 4) Explicit 改派 button -> modal -> 张律师; badge returns to 待接手 and column moves
  await card.getByRole('button', { name: '改派', exact: true }).click();
  await page.waitForTimeout(400);
  check('reassign modal visible', (await page.getByRole('heading', { name: '改派任务' }).count()) === 1);
  await page.getByLabel('选择新负责人').selectOption(zhang.personKey);
  await page.getByRole('button', { name: '确认改派', exact: true }).click();
  await page.waitForTimeout(1300);
  const zhangColumn = page.locator('[data-member-key]').filter({ hasText: '张律师' }).first();
  const movedCard = zhangColumn.locator('article').filter({ hasText: taskContent }).first();
  check('card moved to new assignee column and shows 待接手',
    (await movedCard.count()) === 1 && (await movedCard.innerText()).includes('待接手'), await movedCard.innerText().catch(() => 'not found'));
  overview = (await api('/api/team-todos')).body;
  item = (overview.activeItems || []).find((entry) => entry.content === taskContent);
  check('reassigned event appended', Boolean(item && (item.events || []).some((event) => event.type === 'reassigned')), JSON.stringify(item?.events?.map((e) => e.type)));
  await page.screenshot({ path: path.join(SHOTS, 'v0186-04-schedule-reassigned.png') });

  // 5) Non-assignee acting completion light confirm (dismiss to keep task) as 李律师
  const actingBtn = movedCard.getByRole('button', { name: '代为办结', exact: true }).first();
  check('non-assignee button labelled 代为办结', (await actingBtn.count()) === 1);
  nextDialogAction = 'dismiss';
  await actingBtn.click();
  await page.waitForTimeout(400);
  check('acting completion confirm explains responsibility',
    dialogs.some((message) => message.includes('你不是当前负责人，将代为办结该任务')), JSON.stringify(dialogs));
  check('dismissed confirm did not complete task',
    Boolean((await api('/api/team-todos')).body.activeItems?.some((entry) => entry.content === taskContent)));

  // 6) Week / month view switch regression
  await page.getByRole('tab', { name: '本周时间轴' }).click();
  await page.waitForTimeout(500);
  check('week view switched', (await page.getByRole('button', { name: /下一周/ }).count()) === 1);
  await page.screenshot({ path: path.join(SHOTS, 'v0186-05-week-view.png') });
  await page.getByRole('tab', { name: '月历视图' }).click();
  await page.waitForTimeout(500);
  check('month view switched', (await page.getByRole('button', { name: /下月/ }).count()) === 1);
  await page.screenshot({ path: path.join(SHOTS, 'v0186-06-month-view.png') });

  // 7) Settings advanced sections folded
  await page.getByRole('button', { name: /团队任务设置/ }).click();
  await page.waitForTimeout(900);
  const settingsPanel = page.locator('[role=dialog]').first();
  const settingsBtn = settingsPanel.getByRole('button', { name: /任务设置/ }).first();
  if (await settingsBtn.count()) {
    await settingsBtn.click();
    await page.waitForTimeout(900);
  } else {
    await page.getByRole('button', { name: /设置/ }).first().click();
    await page.waitForTimeout(900);
  }
  const advancedBackup = page.locator('summary', { hasText: '高级设置：日志备份与恢复' });
  const advancedWechat = page.locator('summary', { hasText: '高级设置：微信署名绑定（可选）' });
  check('advanced settings summaries present and collapsed',
    (await advancedBackup.count()) === 1 && (await advancedWechat.count()) === 1
    && !(await advancedBackup.locator('xpath=..').evaluate((el) => el.open))
    && !(await advancedWechat.locator('xpath=..').evaluate((el) => el.open)),
    `backup=${await advancedBackup.count()} wechat=${await advancedWechat.count()}`);
  await page.screenshot({ path: path.join(SHOTS, 'v0186-07-settings-folded.png') });

  console.log(JSON.stringify({ ok: true, shots: SHOTS, checks: results }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ ok: false, shots: SHOTS, checks: results, error: error?.stack || String(error) }, null, 2));
  process.exitCode = 1;
} finally {
  try { await browser?.close(); } catch {}
  try { await app?.close(); } catch {}
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}
