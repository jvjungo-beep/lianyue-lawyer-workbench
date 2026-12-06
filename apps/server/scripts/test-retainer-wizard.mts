import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mammoth from 'mammoth';
import type { RetainerGenerateResult } from '@litigation/shared';
import { chromium, type BrowserContext, type Page } from '../node_modules/playwright-core/index.mjs';

/**
 * 本地委托手续真实浏览器闭环。只接受显式、空的系统临时案卷仓；
 * 默认关闭金助理，不 mock 其业务成功，不访问正式 3090、真实案卷或官方站点。
 */
const EXPECTED_CASE_ROOT = process.env.EXPECTED_CASE_ROOT?.trim() || '';
if (!EXPECTED_CASE_ROOT || !path.isAbsolute(EXPECTED_CASE_ROOT)) throw new Error('必须显式提供绝对路径 EXPECTED_CASE_ROOT');
const expectedRoot = path.resolve(EXPECTED_CASE_ROOT);
const allowedRoots = [path.resolve(os.tmpdir()), '/private/tmp', '/tmp'];
if (!allowedRoots.some((root) => expectedRoot === root || expectedRoot.startsWith(`${root}/`))) {
  throw new Error('EXPECTED_CASE_ROOT 必须位于系统临时目录，拒绝真实案卷仓');
}
if (fs.existsSync(expectedRoot) && fs.readdirSync(expectedRoot).length) throw new Error('EXPECTED_CASE_ROOT 必须是空目录');
fs.mkdirSync(expectedRoot, { recursive: true });

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const serverEntry = path.join(workspace, 'apps/server/dist/index.js');
if (!fs.existsSync(serverEntry)) throw new Error('请先构建隔离服务端 apps/server/dist/index.js');
const chromePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!fs.existsSync(chromePath)) throw new Error(`未找到隔离测试 Chrome：${chromePath}`);

const port = 4300 + Math.floor(Math.random() * 500);
const baseUrl = `http://127.0.0.1:${port}`;
const privateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'retainer-e2e-private-'));
const browserProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'retainer-e2e-browser-'));
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'retainer-e2e-evidence-'));
const runId = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
const title = (suffix: string) => `隔离委托-${runId}-${suffix}`;
const apiHeaders = { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' };
const kinglexCalls: string[] = [];
const screenshots: string[] = [];
let officialTouched = false;
let downloadsVerified = 0;
let server: ChildProcess | null = null;
let browser: BrowserContext | null = null;
let serverLog = '';

function sha256(value: Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function waitForHealth(): Promise<void> {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) {
        const health = await response.json() as { storageRoot?: string };
        assert.notEqual(new URL(baseUrl).port, '3090');
        assert.equal(path.resolve(String(health.storageRoot || '')), expectedRoot, 'GUI 操作前必须核对 health.storageRoot');
        return;
      }
    } catch { /* 等待本轮随机端口隔离服务 */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`隔离服务未启动：${serverLog.slice(-1200)}`);
}

async function readApi<T>(page: Page, apiPath: string): Promise<T> {
  const response = await page.request.get(`${baseUrl}${apiPath}`, { headers: { 'X-Litigation-Workbench': '1' } });
  assert.equal(response.ok(), true, await response.text());
  return await response.json() as T;
}

async function writeApi<T>(page: Page, apiPath: string, body: unknown): Promise<T> {
  const response = await page.request.fetch(`${baseUrl}${apiPath}`, { method: 'POST', headers: apiHeaders, data: JSON.stringify(body) });
  assert.equal(response.ok(), true, await response.text());
  return await response.json() as T;
}

async function capture(page: Page, name: string): Promise<void> {
  const target = path.join(output, `${String(screenshots.length + 1).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: target, fullPage: true });
  screenshots.push(target);
}

async function installNetworkGuards(page: Page): Promise<void> {
  await page.route('**/api/kinglex/**', async (route) => {
    kinglexCalls.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'KINGLEX_DISABLED' }) });
  });
  await page.route('https://www.kinglex.cn/**', async (route) => {
    officialTouched = true;
    await route.abort('blockedbyclient');
  });
}

async function assertNoKinglexUi(page: Page): Promise<void> {
  assert.equal(await page.getByRole('button', { name: /金助理/ }).count(), 0);
  assert.equal(await page.getByText('③ 金助理立案', { exact: true }).count(), 0);
}

async function openNew(page: Page): Promise<void> {
  const close = page.getByRole('button', { name: '关闭', exact: true });
  if (await close.count() && await close.first().isVisible()) await close.first().click();
  await page.getByRole('button', { name: '连越专属律师工作台', exact: true }).click();
  await page.getByRole('button', { name: '添加案件', exact: true }).click();
  await page.getByRole('button', { name: '空白新建案件', exact: true }).click();
  await assertNoKinglexUi(page);
}

async function createCivil(page: Page, suffix: string, attorney: string): Promise<string> {
  await page.getByRole('textbox', { name: '案件名称', exact: true }).fill(title(suffix));
  await page.getByRole('combobox', { name: '业务类别', exact: true }).selectOption('civil');
  await page.getByLabel('办案机关', { exact: true }).fill('隔离市隔离区人民法院');
  await page.getByLabel('案由', { exact: true }).fill('服务合同纠纷');
  await page.getByLabel('当前阶段', { exact: true }).fill('一审');
  await page.getByLabel(/承办律师/).fill(attorney);
  await page.getByLabel('委托方（多人用顿号分隔）', { exact: true }).fill(`${title(suffix)}-委托方甲`);
  await page.getByLabel('对方当事人（可多人）', { exact: true }).fill(`${title(suffix)}-对方乙`);
  await page.getByRole('button', { name: '建立案件并初始化目录 →', exact: true }).click();
  await page.getByRole('button', { name: '确认保存到上述位置并生成', exact: true }).waitFor();
  const cases = await readApi<{ cases: Array<{ id: string; name: string }> }>(page, '/api/cases');
  const created = cases.cases.find((item) => item.name === title(suffix));
  assert.ok(created, '新建案件必须能在隔离索引中唯一找回');
  return created.id;
}

async function generate(page: Page, caseId: string, expectedCount: number, letterOnly = false): Promise<RetainerGenerateResult> {
  const buttonName = letterOnly ? '生成所函 Word' : '确认保存到上述位置并生成';
  const waiting = page.waitForResponse((response) => {
    return response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/cases/${caseId}/retainer/generate`;
  });
  await page.getByRole('button', { name: buttonName, exact: true }).click();
  const response = await waiting;
  const result = await response.json() as RetainerGenerateResult;
  assert.equal(response.ok(), true, JSON.stringify(result));
  assert.equal(result.success, true, result.errors.join('；'));
  assert.equal(result.files.length, expectedCount);
  await page.getByText(`已生成 ${expectedCount} 份文书`, { exact: true }).waitFor();
  return result;
}

async function verifyGeneratedFiles(page: Page, caseId: string, result: RetainerGenerateResult) {
  const detail = await readApi<{ rootPath: string }>(page, `/api/cases/${caseId}`);
  const hashes = new Map<string, string>();
  const texts: string[] = [];
  for (const file of result.files) {
    assert.ok(file.relPath, `${file.fileName} 默认目录必须登记案内 relPath`);
    assert.ok(file.downloadUrl, `${file.fileName} 必须返回真实下载 URL`);
    const absolute = path.join(detail.rootPath, file.relPath);
    const disk = fs.readFileSync(absolute);
    const response = await page.request.get(`${baseUrl}${file.downloadUrl}`, { headers: { 'X-Litigation-Workbench': '1' } });
    assert.equal(response.status(), 200, await response.text());
    const downloaded = await response.body();
    assert.equal(sha256(downloaded), sha256(disk), `${file.fileName} 下载字节必须与磁盘一致`);
    hashes.set(file.relPath, sha256(disk));
    const text = (await mammoth.extractRawText({ buffer: downloaded })).value;
    assert.doesNotMatch(text, /\{\{[^{}]+\}\}/, `${file.fileName} 不得残留模板占位符`);
    texts.push(text);
    downloadsVerified += 1;
  }
  return { combined: texts.join('\n'), hashes, rootPath: detail.rootPath };
}

async function listDocuments(page: Page, caseId: string) {
  return (await readApi<{ documents: Array<{ id: string; fileName: string; relPath: string }> }>(page, `/api/cases/${caseId}/documents`)).documents;
}

try {
  server = spawn(process.execPath, [serverEntry], {
    cwd: workspace,
    env: {
      ...process.env,
      PORT: String(port),
      CASE_STORAGE_ROOT: expectedRoot,
      KINGLEX_DATA_ROOT: privateRoot,
      KINGLEX_ENABLED: '0',
      NODE_ENV: 'test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout?.on('data', (chunk) => { serverLog = `${serverLog}${chunk}`.slice(-5000); });
  server.stderr?.on('data', (chunk) => { serverLog = `${serverLog}${chunk}`.slice(-5000); });
  await waitForHealth();

  browser = await chromium.launchPersistentContext(browserProfile, {
    executablePath: chromePath,
    headless: true,
    viewport: { width: 1440, height: 1050 }
  });
  const page = browser.pages()[0] || await browser.newPage();
  page.setDefaultTimeout(20000);
  await installNetworkGuards(page);

  const lawyer1 = await writeApi<{ id: string; name: string; phone: string }>(page, '/api/lawyers', {
    name: `隔离名册甲-${runId}`, phone: '10000000001', title: '律师', isDefault: true
  });
  const lawyer2 = await writeApi<{ id: string; name: string; phone: string }>(page, '/api/lawyers', {
    name: `隔离名册乙-${runId}`, phone: '10000000002', title: '律师', isDefault: false
  });
  const settings = await readApi<{ kinglexEnabled?: boolean }>(page, '/api/settings');
  assert.equal(settings.kinglexEnabled, false);

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  const start = page.getByRole('button', { name: '开始使用', exact: true });
  await page.getByRole('button', { name: /^(开始使用|添加案件)$/ }).waitFor();
  if (await start.count()) await start.click();
  await page.getByRole('button', { name: '添加案件', exact: true }).waitFor();
  const initialCases = (await readApi<{ cases: unknown[] }>(page, '/api/cases')).cases.length;

  // 第一轮：固定个人、防重复建案、真实下载、同输入再次生成及旧结果失效。
  await openNew(page);
  const fixedCaseId = await createCivil(page, '固定个人', lawyer1.name);
  await page.getByRole('button', { name: '上一步', exact: true }).click();
  await page.getByRole('button', { name: '继续办理委托手续 →', exact: true }).click();
  assert.equal((await readApi<{ cases: unknown[] }>(page, '/api/cases')).cases.length, initialCases + 1, '返回/继续不得重复建案');
  assert.equal(await page.getByRole('checkbox', { name: new RegExp(lawyer1.name) }).isChecked(), true);
  await page.getByLabel('主体类型', { exact: true }).selectOption('individual');
  await page.getByLabel('固定收费金额（元）', { exact: true }).fill('80000');
  const displayedTarget = await page.getByTestId('save-target-dir').innerText();
  assert.match(displayedTarget, /01_基础信息与代理手续\/01_委托合同与授权委托书$/);
  const fixed = await generate(page, fixedCaseId, 4);
  const fixedVerified = await verifyGeneratedFiles(page, fixedCaseId, fixed);
  assert.ok(fixedVerified.combined.includes(lawyer1.name) && fixedVerified.combined.includes(lawyer1.phone));
  assert.ok(fixedVerified.combined.includes('服务合同纠纷') && fixedVerified.combined.includes('80,000'));
  assert.equal((await listDocuments(page, fixedCaseId)).length, 4);
  await capture(page, 'fixed-four-docx');

  const repeated = await generate(page, fixedCaseId, 4);
  await verifyGeneratedFiles(page, fixedCaseId, repeated);
  assert.equal((await listDocuments(page, fixedCaseId)).length, 8);
  assert.ok(repeated.files.some((file) => file.fileName.includes('（2）')));
  for (const [relPath, hash] of fixedVerified.hashes) {
    assert.equal(sha256(fs.readFileSync(path.join(fixedVerified.rootPath, relPath))), hash, '再次生成不得覆盖首批文件');
  }
  await page.getByLabel('固定收费金额（元）', { exact: true }).fill('90000');
  assert.equal(await page.getByText('已生成 4 份文书', { exact: true }).count(), 0, '费用变化必须作废旧结果');
  await assertNoKinglexUi(page);

  // 单份所函：免收费、使用案件办案机关，并完成真实右栏 DOCX 预览。
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('tab', { name: '案件资料', exact: true }).click();
  await assertNoKinglexUi(page);
  await page.getByRole('button', { name: '生成律师事务所函', exact: true }).click();
  await page.getByLabel('主体类型', { exact: true }).selectOption('individual');
  const letter = await generate(page, fixedCaseId, 1, true);
  const letterVerified = await verifyGeneratedFiles(page, fixedCaseId, letter);
  assert.match(letterVerified.combined, /隔离市隔离区人民法院：/);
  assert.ok(letterVerified.combined.includes(lawyer1.name));
  await page.getByRole('button', { name: '完成并预览', exact: true }).click();
  await page.locator('.word-preview-host').getByText(/隔离市隔离区人民法院/).first().waitFor({ timeout: 30000 });
  await page.getByText(letter.files[0].fileName, { exact: true }).first().waitFor();
  await capture(page, 'letter-preview');

  // 第二轮：组织半风险双律师、律师变化失效、既有案件直接生成。
  await openNew(page);
  const riskCaseId = await createCivil(page, '组织半风险', lawyer1.name);
  await page.getByLabel('主体类型', { exact: true }).selectOption('organization');
  await page.getByText('签署前补充信息（可后补）', { exact: true }).click();
  await page.getByLabel('公司法定代表人', { exact: true }).fill('隔离法定代表人');
  await page.getByLabel('法定代表人职务', { exact: true }).fill('执行董事');
  await page.getByRole('checkbox', { name: new RegExp(lawyer2.name) }).check();
  await page.getByLabel('收费类型', { exact: true }).selectOption('semi-risk');
  await page.getByLabel('风险前期金额（元）', { exact: true }).fill('30000');
  await page.getByLabel('执行回款比例（%）', { exact: true }).fill('5');
  const risk = await generate(page, riskCaseId, 5);
  const riskVerified = await verifyGeneratedFiles(page, riskCaseId, risk);
  assert.ok(riskVerified.combined.includes(lawyer1.name) && riskVerified.combined.includes(lawyer2.name));
  assert.ok(riskVerified.combined.includes(lawyer1.phone) && riskVerified.combined.includes(lawyer2.phone));
  assert.ok(riskVerified.combined.includes('5%') && riskVerified.combined.includes('隔离法定代表人'));
  await capture(page, 'organization-risk-dual-lawyers');
  await page.getByRole('checkbox', { name: new RegExp(lawyer2.name) }).uncheck();
  assert.equal(await page.getByText('已生成 5 份文书', { exact: true }).count(), 0, '律师变化必须作废旧结果');
  assert.equal(await page.locator('.modal-backdrop').getByText(/金助理/).count(), 0, '本地两步向导不得显示金助理文案');

  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('tab', { name: '案件资料', exact: true }).click();
  await page.getByRole('button', { name: '生成委托手续', exact: true }).click();
  await page.getByLabel('主体类型', { exact: true }).selectOption('individual');
  await page.getByLabel('固定收费金额（元）', { exact: true }).fill('66000');
  const direct = await generate(page, riskCaseId, 4);
  const directVerified = await verifyGeneratedFiles(page, riskCaseId, direct);
  assert.ok(directVerified.combined.includes('66,000'));
  assert.equal((await listDocuments(page, riskCaseId)).length, 9);
  await assertNoKinglexUi(page);

  assert.equal((await readApi<{ cases: unknown[] }>(page, '/api/cases')).cases.length, initialCases + 2);
  assert.deepEqual(kinglexCalls, [], '整个本地委托闭环不得调用任何金助理 API');
  assert.equal(officialTouched, false, '不得访问金助理官方站点');
  assert.deepEqual(fs.readdirSync(privateRoot), [], '禁用状态不得创建金助理凭据、Profile 或台账');

  console.log(JSON.stringify({
    ok: true,
    baseUrl,
    expectedCaseRoot: expectedRoot,
    scenarios: [
      '固定个人四份与真实下载', '返回继续不重复建案', '再次生成唯一命名且首批不被覆盖',
      '费用及律师变化作废旧结果', '单份所函免收费及右栏 DOCX 预览', '组织半风险五份双律师',
      '既有案件直接生成', '默认无金助理入口、API 与官方站点请求'
    ],
    generatedFilesDownloadedAndRead: downloadsVerified,
    kinglexCalls,
    officialTouched,
    screenshots
  }, null, 2));
} catch (error) {
  if (browser) {
    const page = browser.pages()[0];
    if (page) await capture(page, 'failure').catch(() => undefined);
  }
  console.error(error);
  console.error(JSON.stringify({ baseUrl, expectedCaseRoot: expectedRoot, kinglexCalls, screenshots, serverLog: serverLog.slice(-1200) }));
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (server && !server.killed) {
    server.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      server?.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
}
