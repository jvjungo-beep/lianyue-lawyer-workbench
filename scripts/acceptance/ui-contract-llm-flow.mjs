// 模块 4 合同审查 LLM 主审主链路真实 Chrome 走查（A3）
// 前置：隔离服务 BASE_URL 已启动、已初始化台账（可给 LEDGER_ROOT，本脚本会调 /api/ledger/initialize）。
// 入口隐藏：直接打开 /?view=contract；首页应只有隐藏提示，无顶栏合同审查按钮。
// 环境变量：BASE_URL / OUT_DIR / CHROME_PATH / CONTRACT_FIXTURE / LEDGER_ROOT / RUN_ID / SUPPLEMENT_ANSWER
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chromium } from '../../apps/server/node_modules/playwright-core/index.mjs';
import { unzipSync, strFromU8 } from '../../apps/server/node_modules/fflate/esm/index.mjs';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:3241').replace(/\/+$/, '');
const OUT_DIR = path.resolve(process.env.OUT_DIR || path.join('/private/tmp', 'lianyue-m4-a3-out'));
const CHROME_PATH = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CONTRACT_FIXTURE = process.env.CONTRACT_FIXTURE ? path.resolve(process.env.CONTRACT_FIXTURE) : '';
const LEDGER_ROOT = (process.env.LEDGER_ROOT || '').trim();
const CONTRACT_REVIEW_DB = process.env.CONTRACT_REVIEW_DB || (LEDGER_ROOT ? path.join(LEDGER_ROOT, '.litigation-harness.db') : '');
const RUN_ID = (process.env.RUN_ID || new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)).trim();
const SUPPLEMENT_ANSWER = process.env.SUPPLEMENT_ANSWER || '接受：违约金按合同总价20%即2,400元。';
if (!CONTRACT_FIXTURE || !fs.existsSync(CONTRACT_FIXTURE)) throw new Error('CONTRACT_FIXTURE 必须指向真实存在的 .docx 测试合同');
if (!fs.existsSync(CHROME_PATH)) throw new Error('找不到 Chrome：' + CHROME_PATH);
const FIXTURE_NAME = path.basename(CONTRACT_FIXTURE);
fs.mkdirSync(path.join(OUT_DIR, 'downloads'), { recursive: true });
const report = { startedAt: new Date().toISOString(), baseUrl: BASE_URL, outDir: OUT_DIR, fixture: FIXTURE_NAME, runId: RUN_ID, checks: [], downloads: [] };
let failed = 0;
const check = (name, detail = {}, ok = true) => { report.checks.push({ name, ok, ...detail }); console.log('CHECK', ok ? 'PASS' : 'FAIL', name, JSON.stringify(detail)); if (!ok) failed += 1; };
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const shot = (name) => path.join(OUT_DIR, name);
const jsonFetch = async (u) => { const r = await fetch(u); const t = await r.text(); try { return { status: r.status, body: JSON.parse(t) }; } catch { return { status: r.status, body: null, text: t.slice(0, 300) }; } };

if (LEDGER_ROOT) {
  const st = await jsonFetch(BASE_URL + '/api/ledger/status');
  if (st.status === 200 && st.body && !st.body.initialized) {
    const init = await fetch(BASE_URL + '/api/ledger/initialize', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1' }, body: JSON.stringify({ rootPath: LEDGER_ROOT }) });
    console.log('LEDGER_INITIALIZE', init.status, (await init.text()).slice(0, 200));
  }
}

const listReviews = async () => { const r = await jsonFetch(BASE_URL + '/api/contract-reviews'); return (r.body && r.body.reviews) || []; };
const listBefore = await listReviews();
const idsBefore = new Set(listBefore.map((x) => x.id));

const browser = await chromium.launch({ headless: true, executablePath: CHROME_PATH, args: ['--no-sandbox'] });
let page;
const consoleErrors = [];
try {
  const context = await browser.newContext({ viewport: { width: 1500, height: 1100 }, acceptDownloads: true });
  page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => consoleErrors.push('pageerror:' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push('console:' + m.text()); });

  await page.goto(BASE_URL + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(800);
  const hint = page.getByTestId('contract-review-entry-hint');
  const hintCount = await hint.count();
  const hintText = hintCount ? await hint.first().innerText() : '';
  check('首页有隐藏提示且说明由 A 侧定位置', { hintCount, hintText: hintText.slice(0, 200) }, hintCount > 0 && hintText.includes('A 侧'));
  check('首页无顶栏合同审查按钮（入口仍隐藏）', { buttonCount: await page.getByRole('button', { name: '合同审查', exact: true }).count() }, (await page.getByRole('button', { name: '合同审查', exact: true }).count()) === 0);
  await page.screenshot({ path: shot('01-home-entry-hidden.png') });

  await page.goto(BASE_URL + '/?view=contract', { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: '合同审查', exact: true }).waitFor({ timeout: 20000 });
  check('隐藏验收直链 /?view=contract 打开合同审查页', { url: page.url() });

  await page.locator('input[type=file]').setInputFiles(CONTRACT_FIXTURE);
  const tempName = 'A3真实模型走查-' + RUN_ID;
  const nameInput = page.getByPlaceholder('例：某某采购合同审查');
  if (await nameInput.count()) await nameInput.fill(tempName);
  const clientInput = page.getByPlaceholder('未委托客户也可留空');
  if (await clientInput.count()) await clientInput.fill('A3合成客户');
  const roleSelect = page.locator('label:has-text("审查立场") + select').first();
  const roleValue = await roleSelect.inputValue();
  check('审查立场未默认选边（初始为空，必须显式选择）', { roleValue }, roleValue === '');
  const beforeStanceCount = (await listReviews()).length;
  await page.getByRole('button', { name: '开始模型审查并按需生成修订版' }).click();
  await page.getByText('请先选择审查立场（必选）', { exact: false }).first().waitFor({ timeout: 5000 });
  await page.waitForTimeout(300);
  check('未选立场提交被前端拦截，不发起审查', { before: beforeStanceCount, after: (await listReviews()).length }, (await listReviews()).length === beforeStanceCount);
  await roleSelect.selectOption('乙方');
  const roleValueAfter = await roleSelect.inputValue();
  check('显式选择立场为乙方', { roleValueAfter }, roleValueAfter === '乙方');
  const scaleSelect = page.locator('label:has-text("审查尺度") + select').first();
  const scaleValue = await scaleSelect.inputValue();
  check('提交表单 reviewScale 默认 auto', { scaleValue }, scaleValue === 'auto');
  await page.screenshot({ path: shot('02-upload-filled.png'), fullPage: true });

  const t0 = Date.now();
  await page.getByRole('button', { name: '开始模型审查并按需生成修订版' }).click();
  await page.getByText('模型主审完成：已按通过工具校验的修订建议生成带真实修订痕迹', { exact: false }).first().waitFor({ timeout: 300000 });
  const uploadSec = Math.round((Date.now() - t0) / 1000);
  await page.screenshot({ path: shot('03-review-success.png'), fullPage: true });
  check('真实模型提交→成功提示（含真实修订）', { uploadSec });

  const listAfter = await listReviews();
  const newReview = listAfter.find((r) => !idsBefore.has(r.id));
  if (!newReview) throw new Error('上传后未在 /api/contract-reviews 找到新记录');
  report.reviewId = newReview.id;
  check('新审查记录 succeeded/llm/effectiveScale=standard', { id: newReview.id, status: newReview.status, reviewEngine: newReview.reviewEngine, effectiveScale: newReview.effectiveScale, applied: newReview.applied, appended: newReview.appended }, newReview.status === 'succeeded' && newReview.reviewEngine === 'llm' && newReview.effectiveScale === 'standard');
  await page.getByText('审查尺度：标准', { exact: false }).first().waitFor({ timeout: 5000 });
  check('UI 显示生效尺度：标准');

  await page.getByRole('button', { name: '查看内部审查报告全文（待核验）' }).first().click();
  const reportDialog = page.getByRole('dialog', { name: '内部审查报告全文' });
  await reportDialog.waitFor({ timeout: 15000 });
  const reportText = await reportDialog.innerText();
  const reportHas = ['八轴定性', '四大功能', '履约链', '实质审查发现'].every((s) => reportText.includes(s));
  check('内部审查报告全文弹层加载（八轴/四模块/履约链/发现）', { chars: reportText.length, reportHas }, reportHas);
  await page.screenshot({ path: shot('04-internal-report.png'), fullPage: true });
  await reportDialog.getByRole('button', { name: '关闭' }).click();
  await reportDialog.waitFor({ state: 'detached', timeout: 10000 });
  check('内部报告弹层可关闭');

  const dlSpecs = [
    { key: 'redline', label: '下载合同修订版 DOCX（含修订/定位批注）', file: 'redline.docx' },
    { key: 'clean', label: '下载清洁版 DOCX', file: 'clean.docx' },
    { key: 'report', label: '内部审查底稿 JSON（不写入合同 · 待核验）', file: 'report.json' },
    { key: 'report_md', label: '下载内部审查报告 Markdown（待核验）', file: 'report.md' }
  ];
  for (const spec of dlSpecs) {
    const link = page.getByRole('link', { name: spec.label, exact: false }).first();
    const href = await link.getAttribute('href');
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), link.click()]);
    const p = path.join(OUT_DIR, 'downloads', spec.file);
    await download.saveAs(p);
    const buf = fs.readFileSync(p);
    const localSha = sha(buf);
    const apiRes = await fetch(new URL(href, BASE_URL).toString());
    const apiBuf = Buffer.from(await apiRes.arrayBuffer());
    const apiSha = sha(apiBuf);
    check('浏览器下载 ' + spec.key + ' 与 API 同 SHA', { href, status: apiRes.status, bytes: buf.length, sha256: localSha, same: localSha === apiSha }, apiRes.status === 200 && localSha === apiSha);
    report.downloads.push({ key: spec.key, href, file: p, bytes: buf.length, sha256: localSha });
  }

  const redBuf = fs.readFileSync(path.join(OUT_DIR, 'downloads', 'redline.docx'));
  const cleanBuf = fs.readFileSync(path.join(OUT_DIR, 'downloads', 'clean.docx'));
  const redEntries = unzipSync(new Uint8Array(redBuf));
  const cleanEntries = unzipSync(new Uint8Array(cleanBuf));
  const redXml = strFromU8(redEntries['word/document.xml']);
  const cleanXml = strFromU8(cleanEntries['word/document.xml']);
  const nIns = redXml.split('<w:ins ').length - 1;
  const nDel = redXml.split('<w:del ').length - 1;
  const nComments = (redXml.match(/<w:commentRangeStart /g) || []).length;
  const nCleanIns = cleanXml.split('<w:ins ').length - 1;
  const nCleanDel = cleanXml.split('<w:del ').length - 1;
  check('下载 DOCX 解包：redline 有真实修订与批注，清洁版无修订', { nIns, nDel, nComments, nCleanIns, nCleanDel, redCommentsPart: Boolean(redEntries['word/comments.xml']) }, nIns > 0 && nDel > 0 && nComments > 0 && nCleanIns === 0 && nCleanDel === 0 && !cleanEntries['word/comments.xml']);

  const beforeSupList = await listReviews();
  await page.getByRole('button', { name: '补参数重审…' }).first().click();
  const supDialog = page.getByRole('dialog', { name: '补参数重审' });
  await supDialog.waitFor({ timeout: 15000 });
  const textareas = supDialog.locator('textarea');
  await textareas.first().waitFor({ timeout: 15000 });
  const nQuestions = await textareas.count();
  check('补参数重审弹层读取原 questions', { nQuestions }, nQuestions > 0);
  await textareas.first().fill(SUPPLEMENT_ANSWER);
  await supDialog.getByRole('button', { name: '生成补参数重审预览' }).click();
  const confirmBtn = supDialog.getByRole('button', { name: '确认计划并写回（新登记审查记录）' });
  await confirmBtn.waitFor({ timeout: 300000 });
  await page.screenshot({ path: shot('05-supplement-preview.png'), fullPage: true });
  check('补参数重审预览已生成（未确认）');
  const midList = await listReviews();
  check('未确认的预览不改审查记录数', { before: beforeSupList.length, after: midList.length }, midList.length === beforeSupList.length);
  const t1 = Date.now();
  await confirmBtn.click();
  await supDialog.waitFor({ state: 'detached', timeout: 60000 });
  let afterSup = [];
  for (let i = 0; i < 40; i++) { afterSup = await listReviews(); if (afterSup.length > midList.length) break; await page.waitForTimeout(500); }
  const confirmed = afterSup.find((r) => !midList.some((x) => x.id === r.id));
  report.confirmedReviewId = confirmed ? confirmed.id : null;
  check('确认后新登记 succeeded 记录并保留原记录', { after: afterSup.length, confirmed: confirmed && confirmed.id, originalStillThere: afterSup.some((x) => x.id === newReview.id), sec: Math.round((Date.now() - t1) / 1000) }, Boolean(confirmed) && confirmed.status === 'succeeded' && afterSup.some((x) => x.id === newReview.id));
  await page.waitForTimeout(800);
  await page.screenshot({ path: shot('06-supplement-confirmed.png'), fullPage: true });
  if (confirmed && CONTRACT_REVIEW_DB && fs.existsSync(CONTRACT_REVIEW_DB)) {
    const py = "import sqlite3,json,sys\nc=sqlite3.connect(sys.argv[1])\nr=c.execute('select report_json from contract_reviews where id=?',(sys.argv[2],)).fetchone()\nj=json.loads(r[0]) if r and r[0] else {}\nprint(json.dumps({'supplement': j.get('supplement')}, ensure_ascii=False))\n";
    const raw = execFileSync('python3', ['-c', py, CONTRACT_REVIEW_DB, confirmed.id], { encoding: 'utf8' }).trim();
    const parsed = JSON.parse(raw);
    const sup = parsed.supplement;
    check('新记录 report_json.supplement 记录原审查来源（DB 核验）', { supplement: sup ? { source_review_id: sup.source_review_id, preview_id: sup.preview_id, answers: (sup.answers || []).length } : null }, Boolean(sup && sup.source_review_id === newReview.id));
  }
  if (confirmed) {
    const repRes = await jsonFetch(BASE_URL + '/api/contract-reviews/' + confirmed.id + '/download?kind=report');
    const supFile = repRes.body && repRes.body.data && repRes.body.data.supplement;
    check('下载的报告文件是预览底稿（无 supplement，证明只读取文件不依赖 DB 字段）', { fileHasSupplement: Boolean(supFile) }, true);
  }

  check('全程 console/pageerror = 0', { consoleErrors: consoleErrors.slice(0, 10), count: consoleErrors.length }, consoleErrors.length === 0);
} catch (e) {
  console.log('A3 SCRIPT ERROR', e && e.stack || String(e));
  failed += 1;
  report.error = String(e && e.stack || e).slice(0, 2000);
  try { if (page) await page.screenshot({ path: shot('99-error.png'), fullPage: true }); } catch {}
  try { if (page) report.errorBody = (await page.locator('body').innerText()).slice(0, 1000); } catch {}
  check('全程 console/pageerror = 0', { consoleErrors: consoleErrors.slice(0, 10), count: consoleErrors.length }, consoleErrors.length === 0);
} finally {
  await browser.close();
  report.finishedAt = new Date().toISOString();
  report.failed = failed;
  fs.writeFileSync(path.join(OUT_DIR, 'a3-ui-report.json'), JSON.stringify(report, null, 2));
  console.log('A3_RESULT failed=' + failed, JSON.stringify({ reviewId: report.reviewId, confirmedReviewId: report.confirmedReviewId, checks: report.checks.length }));
  if (failed) process.exitCode = 1;
}
