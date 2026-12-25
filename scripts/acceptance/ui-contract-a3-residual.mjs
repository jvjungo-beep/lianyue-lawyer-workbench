// 模块 4 合同审查 A3 剩余场景真实 Chrome 走查（v0.10 之后）
// 覆盖：失败记录横幅 / 无修订成功态 / 分节报告按需加载 UI / 转正二次确认 / 同源 attachment 下载（无 window.open、无弹窗）。
// 前置：隔离服务 BASE_URL 已启动（不得是 3090 本机正式服务）、已初始化台账；
//       该隔离服务的文本模型通道指向一个本地 OpenAI 兼容桩：只返回 advice_only、edits=[] 的合法草稿
//       （本脚本用 S1fill 真实模型草稿改写而来，验证的是 UI 状态，不是模型能力）。
// 测试数据全部由本脚本经 API 创建在隔离台账：rules 成功记录（转正用）/ 坏 DOCX 失败记录 / 桩 LLM 无修订成功记录。
// 环境变量：BASE_URL / OUT_DIR / CHROME_PATH / CONTRACT_FIXTURE / RUN_ID
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { chromium } from '../../apps/server/node_modules/playwright-core/index.mjs';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:3243').replace(/\/+$/, '');
const OUT_DIR = path.resolve(process.env.OUT_DIR || path.join('/private/tmp', 'lianyue-m4-a3-residual-out'));
const CHROME_PATH = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CONTRACT_FIXTURE = process.env.CONTRACT_FIXTURE
  ? path.resolve(process.env.CONTRACT_FIXTURE)
  : path.resolve('docs/acceptance/2026-12-21/s1-test-fill/S1_测试填充版_二手物品买卖合同.docx');
const RUN_ID = (process.env.RUN_ID || new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)).trim();
const DL_DIR = path.join(OUT_DIR, 'downloads');
fs.mkdirSync(DL_DIR, { recursive: true });

if (new URL(BASE_URL).port === '3090') throw new Error('拒绝在 3090 正式服务上跑 A3 走查；请使用隔离端口');
if (!fs.existsSync(CONTRACT_FIXTURE)) throw new Error('CONTRACT_FIXTURE 不存在：' + CONTRACT_FIXTURE);
if (!fs.existsSync(CHROME_PATH)) throw new Error('找不到 Chrome：' + CHROME_PATH);

const WB_HEADERS = { 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1' };
const report = {
  startedAt: new Date().toISOString(), baseUrl: BASE_URL, outDir: OUT_DIR, runId: RUN_ID,
  fixture: path.basename(CONTRACT_FIXTURE), checks: [], downloads: [], downloadsObserved: []
};
let failed = 0;
const check = (name, detail = {}, ok = true) => {
  report.checks.push({ name, ok, ...detail });
  console.log('CHECK', ok ? 'PASS' : 'FAIL', name, JSON.stringify(detail));
  if (!ok) failed += 1;
};
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const shot = (name) => path.join(OUT_DIR, name);
const jsonFetch = async (url, init) => {
  const r = await fetch(url, init);
  const text = await r.text();
  try { return { status: r.status, headers: r.headers, body: JSON.parse(text) }; }
  catch { return { status: r.status, headers: r.headers, body: null, text: text.slice(0, 500) }; }
};
const escapeRe = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function uploadReview({ fileName, buffer, fields }) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), fileName);
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  const res = await fetch(BASE_URL + '/api/contract-reviews', { method: 'POST', headers: WB_HEADERS, body: form });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 500) }; }
  return { status: res.status, body };
}

// ---- 1. 经 API 创建三份隔离测试数据（不调用外部模型） ----
const rulesName = 'A3剩余走查-转正-' + RUN_ID;
const rulesUpload = await uploadReview({
  fileName: path.basename(CONTRACT_FIXTURE),
  buffer: fs.readFileSync(CONTRACT_FIXTURE),
  fields: { role: '乙方', mode: 'full-fix', reviewEngine: 'rules', tempProjectName: rulesName }
});
const rulesReview = rulesUpload.body && rulesUpload.body.review;
check('测试夹具：rules 成功记录（供转正二次确认）', {
  http: rulesUpload.status, id: rulesReview && rulesReview.id, tempProjectId: rulesReview && rulesReview.tempProjectId,
  status: rulesReview && rulesReview.status, reviewEngine: rulesReview && rulesReview.reviewEngine,
  redlineAvailable: rulesReview && rulesReview.redlineAvailable, applied: rulesReview && rulesReview.applied
}, rulesUpload.status === 201 && !!rulesReview && rulesReview.status === 'succeeded' && rulesReview.reviewEngine === 'rules' && rulesReview.redlineAvailable === true);

const failedName = 'A3剩余走查-失败-' + RUN_ID;
const badBuffer = Buffer.from('this is not a real docx file -- A3 failed-record fixture ' + RUN_ID + '\n', 'utf8');
const failedUpload = await uploadReview({
  fileName: '坏合同-' + RUN_ID + '.docx', buffer: badBuffer,
  fields: { role: '乙方', mode: 'full-fix', reviewEngine: 'rules', tempProjectName: failedName }
});
const failedReview = failedUpload.body && failedUpload.body.review;
check('测试夹具：坏 DOCX 留下 failed 记录（不回滚成 4xx 无记录）', {
  http: failedUpload.status, id: failedReview && failedReview.id, status: failedReview && failedReview.status,
  errorStart: failedReview && String(failedReview.error || '').slice(0, 90)
}, failedUpload.status === 500 && !!failedReview && failedReview.status === 'failed' && /合同审查规则脚本执行失败/.test(String(failedReview.error || '')));

const noRevName = 'A3剩余走查-无修订-' + RUN_ID;
const noRevUpload = await uploadReview({
  fileName: path.basename(CONTRACT_FIXTURE),
  buffer: fs.readFileSync(CONTRACT_FIXTURE),
  fields: { role: '乙方', mode: 'full-fix', reviewEngine: 'llm', reviewScale: 'auto', tempProjectName: noRevName }
});
const noRevReview = noRevUpload.body && noRevUpload.body.review;
check('测试夹具：本地桩 LLM 生成“无修订成功态”记录', {
  http: noRevUpload.status, id: noRevReview && noRevReview.id, status: noRevReview && noRevReview.status,
  reviewEngine: noRevReview && noRevReview.reviewEngine, redlineAvailable: noRevReview && noRevReview.redlineAvailable,
  cleanAvailable: noRevReview && noRevReview.cleanAvailable, reportAvailable: noRevReview && noRevReview.reportAvailable,
  risks: noRevReview && noRevReview.risks && noRevReview.risks.length
}, noRevUpload.status === 201 && !!noRevReview && noRevReview.status === 'succeeded' && noRevReview.reviewEngine === 'llm'
  && noRevReview.redlineAvailable === false && noRevReview.cleanAvailable === false && noRevReview.reportAvailable === true
  && Array.isArray(noRevReview.risks) && noRevReview.risks.length === 6
  && noRevReview.risks.every((risk) => risk.action === 'advice_only'));

if (!rulesReview || !failedReview || !noRevReview) {
  fs.writeFileSync(path.join(OUT_DIR, 'a3-residual-ui-report.json'), JSON.stringify({ ...report, failed: failed + 1, fixtureUploads: { rulesUpload, failedUpload, noRevUpload } }, null, 2));
  throw new Error('测试夹具创建失败，停止 UI 走查');
}
report.reviewIds = { rules: rulesReview.id, failed: failedReview.id, noRev: noRevReview.id };

const manifestRes = await jsonFetch(BASE_URL + '/api/contract-reviews/' + noRevReview.id + '/report-manifest');
const manifest = manifestRes.body && manifestRes.body.manifest;
const partCount = manifest && Number(manifest.part_count || (manifest.parts || []).length);
check('无修订记录也生成分节清单（供按需加载 UI）', { status: manifestRes.status, partCount }, manifestRes.status === 200 && partCount >= 2);

// ---- 2. 真实 Chrome 走查 ----
const browser = await chromium.launch({ headless: true, executablePath: CHROME_PATH, args: ['--no-sandbox'] });
let page;
const consoleErrors = [];
const popups = [];
const reportRequests = [];
try {
  const context = await browser.newContext({ viewport: { width: 1500, height: 1100 }, acceptDownloads: true });
  page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => consoleErrors.push('pageerror:' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push('console:' + m.text()); });
  page.on('popup', (p) => popups.push(p.url()));
  page.on('request', (r) => {
    const u = r.url();
    if (u.includes('/report-manifest') || u.includes('/report-parts/')) reportRequests.push(u);
  });

  await page.goto(BASE_URL + '/?view=contract', { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: '合同审查', exact: true }).waitFor({ timeout: 20000 });
  await page.locator('tbody tr').first().waitFor({ timeout: 15000 });

  const rowOf = (name) => page.locator('tbody tr').filter({ hasText: name }).first();
  const selectReview = async (name) => {
    await rowOf(name).click();
    await page.getByText('临时项目：' + name, { exact: false }).first().waitFor({ timeout: 15000 });
  };

  // ---- A. 失败记录横幅 ----
  await selectReview(failedName);
  const failedRowText = await rowOf(failedName).innerText();
  await page.getByText('审查失败，未生成可交付的修订版').first().waitFor({ timeout: 10000 });
  const failTitle = await page.getByText('审查失败，未生成可交付的修订版').first().isVisible();
  const failReason = await page.getByText('合同审查规则脚本执行失败', { exact: false }).first().isVisible();
  const failNote = await page.getByText('失败不会被包装成“仅清洁版/意见表”交付', { exact: false }).first().isVisible();
  const failLinks = await page.getByRole('link', { name: /下载/ }).count();
  check('失败记录在历史表显示“失败”', { rowText: failedRowText.replace(/\s+/g, ' ').slice(0, 160) }, failedRowText.includes('失败'));
  check('失败记录横幅：标题 + 错误原因 + 不包装成成功交付的说明', { failTitle, failReason, failNote }, failTitle && failReason && failNote);
  check('失败记录不出现任何下载链接（不伪造成功交付）', { linkCount: failLinks }, failLinks === 0);
  await page.screenshot({ path: shot('01-failed-banner.png'), fullPage: true });

  // ---- B. 无修订成功态 ----
  await selectReview(noRevName);
  await page.getByText('模型主审完成 · 仅意见底稿', { exact: false }).first().waitFor({ timeout: 10000 });
  const noRevBadge = await page.getByText('模型主审完成 · 仅意见底稿', { exact: false }).first().isVisible();
  const noRevBanner = await page.getByText('审查失败，未生成可交付的修订版').count();
  const noRevNote = await page.getByText('本次未生成修订版/清洁版（无可执行修订结论）', { exact: false }).first().isVisible();
  const noRevSky = await page.getByText('这是有效审查结论，不是审查失败', { exact: false }).first().isVisible();
  const noRevRisks = await page.getByText('6 项发现 · 法条仅为候选线索，尚未核实', { exact: false }).first().isVisible();
  const noRevRedlineLinks = await page.getByRole('link', { name: /下载合同修订版 DOCX/ }).count();
  const noRevCleanLinks = await page.getByRole('link', { name: /下载清洁版 DOCX/ }).count();
  const noRevReportLinks = await page.getByRole('link', { name: /内部审查底稿 JSON/ }).count();
  const noRevMdLinks = await page.getByRole('link', { name: /内部审查报告 Markdown/ }).count();
  check('无修订成功态：显示“仅意见底稿”徽标且无失败横幅', { noRevBadge, noRevBanner }, noRevBadge && noRevBanner === 0);
  check('无修订成功态：说明“本次未生成修订版/清洁版…底稿仍可下载”并强调不是失败', { noRevNote, noRevSky }, noRevNote && noRevSky);
  check('无修订成功态：6 项 advice_only 发现仍展示', { noRevRisks }, noRevRisks);
  check('无修订成功态：不显示修订版/清洁版链接，显示底稿 JSON/Markdown 下载', {
    redlineLinks: noRevRedlineLinks, cleanLinks: noRevCleanLinks, reportLinks: noRevReportLinks, mdLinks: noRevMdLinks
  }, noRevRedlineLinks === 0 && noRevCleanLinks === 0 && noRevReportLinks > 0 && noRevMdLinks > 0);
  await page.screenshot({ path: shot('02-no-revision-success.png'), fullPage: true });

  // ---- C. 分节报告按需加载 UI（用刚生成的无修订记录，5 节） ----
  await page.waitForTimeout(400);
  const reqBeforeParts = reportRequests.length;
  check('未点击前不自动请求分节清单/分节（按需加载）', { requests: reportRequests.slice() }, reqBeforeParts === 0);
  await page.getByText('内部报告分节加载（按需；完整底稿仍可整份下载）', { exact: false }).first().click();
  await page.getByRole('button', { name: '加载分节目录' }).click();
  await page.getByText('共 ' + partCount + ' 节；合并后与完整底稿一致', { exact: false }).first().waitFor({ timeout: 10000 });
  const parts = manifest.parts || [];
  const partButtons = [];
  for (const part of parts) {
    const label = part.index + '. ' + (part.title || part.scope);
    partButtons.push(await page.getByRole('button', { name: label, exact: true }).count());
  }
  const partReqsAfterIndex = reportRequests.filter((u) => /\/report-parts\//.test(u)).length;
  check('点“加载分节目录”后显示全部分节按钮（不与整份底稿混淆）', { partCount, buttonCounts: partButtons }, partButtons.length === partCount && partButtons.every((n) => n === 1));
  check('加载目录只请求 manifest、尚未请求任何分节', { partReqsAfterIndex, urls: reportRequests.map((u) => u.split('/api/')[1]).slice(0, 4) }, partReqsAfterIndex === 0);
  await page.screenshot({ path: shot('03-report-parts-index.png'), fullPage: true });

  const part1 = parts[0];
  await page.getByRole('button', { name: part1.index + '. ' + (part1.title || part1.scope), exact: true }).click();
  await page.getByText('第 ' + part1.index + ' 节 · ' + part1.scope, { exact: false }).first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(300);
  const part1Api = await jsonFetch(BASE_URL + '/api/contract-reviews/' + noRevReview.id + '/report-parts/' + part1.index);
  const preText1 = (await page.locator('pre').first().innerText()).trim();
  const part1Expected = JSON.stringify(part1Api.body && part1Api.body.payload, null, 2).trim();
  const part1ShaShown = await page.getByText(String(part1.content_sha256 || '').slice(0, 16), { exact: false }).first().isVisible();
  const partReqsAfter1 = reportRequests.filter((u) => /\/report-parts\//.test(u));
  check('点第 1 节：展示该节内容且与 report-parts API 返回一致', {
    apiStatus: part1Api.status, preChars: preText1.length, apiChars: part1Expected.length, equal: preText1 === part1Expected, part1ShaShown
  }, part1Api.status === 200 && preText1.length > 100 && preText1 === part1Expected && part1ShaShown);
  check('只按需请求了第 1 节，未预取其它节', { partRequests: partReqsAfter1.map((u) => u.split('/report-parts/')[1]) }, partReqsAfter1.length === 1 && partReqsAfter1[0].includes('/report-parts/' + part1.index));
  await page.screenshot({ path: shot('04-report-part-1.png'), fullPage: true });

  if (parts[1]) {
    const part2 = parts[1];
    await page.getByRole('button', { name: part2.index + '. ' + (part2.title || part2.scope), exact: true }).click();
    await page.getByText('第 ' + part2.index + ' 节 · ' + part2.scope, { exact: false }).first().waitFor({ timeout: 10000 });
    await page.waitForTimeout(300);
    const partReqsAfter2 = reportRequests.filter((u) => /\/report-parts\//.test(u));
    check('切到第 2 节：按需请求第 2 节并可切换内容', { lastPartUrl: partReqsAfter2[partReqsAfter2.length - 1].split('/report-parts/')[1] },
      partReqsAfter2.length === 2 && partReqsAfter2[1].includes('/report-parts/' + part2.index));
    await page.screenshot({ path: shot('05-report-part-2.png'), fullPage: true });
  }

  // ---- D. 转正二次确认 ----
  await selectReview(rulesName);
  const casesBefore = (await jsonFetch(BASE_URL + '/api/cases')).body.cases;
  const tpBefore = (await jsonFetch(BASE_URL + '/api/temp-projects/' + rulesReview.tempProjectId)).body.tempProject;
  const convertBtn = page.getByRole('button', { name: /转正（二次确认）/ }).first();
  const convertBtnVisible = await convertBtn.isVisible();
  check('rules 成功记录可转正：显示“转正（二次确认）…”按钮，初始仍为临时项目未建案', { convertBtnVisible, caseCountBefore: casesBefore.length, tempProjectStatus: tpBefore && tpBefore.status },
    convertBtnVisible && tpBefore && tpBefore.status === 'active');

  await convertBtn.click();
  const dialog = page.getByRole('dialog', { name: '临时项目转正确认' });
  await dialog.waitFor({ timeout: 10000 });
  const dialogTitle = await dialog.getByText('临时项目转正 · 二次确认', { exact: false }).first().isVisible();
  const dialogHint = await dialog.getByText('系统不会自动建案', { exact: false }).first().isVisible();
  const dialogOptionLink = await dialog.getByText('关联已有案件（不新建案件）', { exact: false }).count();
  const dialogOptionRetainer = await dialog.getByText('新建 / 归入常年顾问容器', { exact: false }).count();
  const casesAfterOpen = (await jsonFetch(BASE_URL + '/api/cases')).body.cases;
  const tpAfterOpen = (await jsonFetch(BASE_URL + '/api/temp-projects/' + rulesReview.tempProjectId)).body.tempProject;
  check('点击转正只弹二次确认框（含两种归属选项与“不会自动建案”说明）', { dialogTitle, dialogHint, dialogOptionLink, dialogOptionRetainer },
    dialogTitle && dialogHint && dialogOptionLink > 0 && dialogOptionRetainer > 0);
  check('仅打开确认框不建案、不改临时项目状态', { cases: casesAfterOpen.length, tempProjectStatus: tpAfterOpen && tpAfterOpen.status },
    casesAfterOpen.length === casesBefore.length && tpAfterOpen && tpAfterOpen.status === 'active');
  await page.screenshot({ path: shot('06-convert-dialog.png'), fullPage: true });

  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await dialog.waitFor({ state: 'detached', timeout: 10000 });
  const casesAfterCancel = (await jsonFetch(BASE_URL + '/api/cases')).body.cases;
  const tpAfterCancel = (await jsonFetch(BASE_URL + '/api/temp-projects/' + rulesReview.tempProjectId)).body.tempProject;
  check('点“取消”后不转正、不建案', { cases: casesAfterCancel.length, tempProjectStatus: tpAfterCancel && tpAfterCancel.status },
    casesAfterCancel.length === casesBefore.length && tpAfterCancel && tpAfterCancel.status === 'active');

  await convertBtn.click();
  const dialog2 = page.getByRole('dialog', { name: '临时项目转正确认' });
  await dialog2.waitFor({ timeout: 10000 });
  await dialog2.getByRole('radio').nth(1).check();
  const newCaseName = 'A3剩余走查转正案-' + RUN_ID;
  await dialog2.getByPlaceholder('例：某某公司常年法律顾问').fill(newCaseName);
  await page.screenshot({ path: shot('07-convert-filled.png'), fullPage: true });
  const caseCountBeforeConfirm = (await jsonFetch(BASE_URL + '/api/cases')).body.cases.length;
  await dialog2.getByRole('button', { name: '确认转正并随案带入文件' }).click();
  await dialog2.waitFor({ state: 'detached', timeout: 60000 });
  await page.getByRole('button', { name: /已转正 · 打开关联案件/ }).first().waitFor({ timeout: 15000 });

  const casesAfterConvert = (await jsonFetch(BASE_URL + '/api/cases')).body.cases;
  const convertedCase = casesAfterConvert.find((c) => c.name === newCaseName);
  const tpAfter = (await jsonFetch(BASE_URL + '/api/temp-projects/' + rulesReview.tempProjectId)).body.tempProject;
  const reviewAfter = (await jsonFetch(BASE_URL + '/api/contract-reviews/' + rulesReview.id)).body.review;
  const convertedArtifacts = tpAfter && tpAfter.convertedArtifacts ? tpAfter.convertedArtifacts : [];
  const artifactKinds = convertedArtifacts.map((a) => a.kind).sort();
  const artifactsOnDisk = convertedCase ? convertedArtifacts.every((a) => fs.existsSync(path.join(convertedCase.rootPath, a.caseRelPath))) : false;
  check('确认后只新建 1 个常年顾问容器（非诉专项不算）：businessCategory=retainer', {
    casesBeforeConfirm: caseCountBeforeConfirm, casesAfter: casesAfterConvert.length, caseId: convertedCase && convertedCase.id,
    businessCategory: convertedCase && convertedCase.businessCategory, rootPath: convertedCase && convertedCase.rootPath
  }, casesAfterConvert.length === caseCountBeforeConfirm + 1 && !!convertedCase && convertedCase.businessCategory === 'retainer');
  check('转正落在临时项目/记录上：converted + caseId + 复制原件/修订版/清洁版/底稿', {
    tempProjectStatus: tpAfter && tpAfter.status, conversionMode: tpAfter && tpAfter.conversionMode, caseIdMatches: reviewAfter && convertedCase && reviewAfter.caseId === convertedCase.id,
    artifactKinds, artifactsOnDisk
  }, tpAfter && tpAfter.status === 'converted' && tpAfter.conversionMode === 'new_retainer'
    && reviewAfter && convertedCase && reviewAfter.caseId === convertedCase.id
    && ['original', 'redline', 'clean', 'report'].every((k) => artifactKinds.includes(k)) && artifactsOnDisk);
  const convertedBadge = await page.getByRole('button', { name: /已转正 · 打开关联案件/ }).count();
  const convertBtnAfter = await page.getByRole('button', { name: /转正（二次确认）/ }).count();
  const convertedRowText = await rowOf(rulesName).innerText();
  check('转正后 UI：显示“已转正 · 打开关联案件”，不再出现转正按钮，历史表归属显示已转正', { convertedBadge, convertBtnAfter, rowHasConverted: convertedRowText.includes('已转正') },
    convertedBadge > 0 && convertBtnAfter === 0 && convertedRowText.includes('已转正'));
  await page.screenshot({ path: shot('08-converted-success.png'), fullPage: true });

  const again = await jsonFetch(BASE_URL + '/api/temp-projects/' + rulesReview.tempProjectId + '/convert', {
    method: 'POST', headers: { ...WB_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'new_retainer', caseName: newCaseName, confirm: true })
  });
  const casesAfterAgain = (await jsonFetch(BASE_URL + '/api/cases')).body.cases;
  check('重复转正幂等：alreadyConverted=true、同 caseId、不重复建案', { status: again.status, alreadyConverted: again.body && again.body.alreadyConverted, sameCase: again.body && convertedCase && again.body.caseId === convertedCase.id, caseCount: casesAfterAgain.length },
    again.status === 200 && again.body && again.body.alreadyConverted === true && convertedCase && again.body.caseId === convertedCase.id && casesAfterAgain.length === casesAfterConvert.length);

  // ---- E. 同源 attachment 下载（无 window.open / 无弹窗 / 四类下载） ----
  // 下载后按落盘文件与 API 响应（同 URL）比 SHA。report/report_md 从无修订 LLM 记录取，redline/clean 从 rules 记录取。
  const doDownload = async (link, fileName) => {
    const href = await link.getAttribute('href');
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), link.click()]);
    const savePath = path.join(DL_DIR, fileName);
    await download.saveAs(savePath);
    const buf = fs.readFileSync(savePath);
    const apiRes = await fetch(new URL(href, BASE_URL).toString());
    const apiBuf = Buffer.from(await apiRes.arrayBuffer());
    const apiSha = sha(apiBuf);
    const item = { href, file: savePath, bytes: buf.length, localSha: sha(buf), apiSha, apiStatus: apiRes.status, contentDisposition: apiRes.headers.get('content-disposition') || '' };
    report.downloads.push(item);
    return item;
  };
  const downloadChecks = [];
  await selectReview(noRevName);
  for (const [label, filename] of [
    [/内部审查底稿 JSON/, 'no-rev_report.json'],
    [/内部审查报告 Markdown/, 'no-rev_report.md']
  ]) {
    const link = page.getByRole('link', { name: label }).first();
    await link.waitFor({ timeout: 10000 });
    const item = await doDownload(link, filename);
    downloadChecks.push({ kind: filename, ...item, sameSha: item.localSha === item.apiSha });
  }
  await selectReview(rulesName);
  for (const [label, filename] of [
    [/下载合同修订版 DOCX/, 'rules_redline.docx'],
    [/下载清洁版 DOCX/, 'rules_clean.docx']
  ]) {
    const link = page.getByRole('link', { name: label }).first();
    await link.waitFor({ timeout: 10000 });
    const item = await doDownload(link, filename);
    downloadChecks.push({ kind: filename, ...item, sameSha: item.localSha === item.apiSha });
  }
  check('四类下载均由同源链接直接触发浏览器下载，落盘文件与 API 同 SHA', {
    downloads: downloadChecks.map((d) => ({ kind: d.kind, bytes: d.bytes, sameSha: d.sameSha, attachment: /attachment/i.test(d.contentDisposition) }))
  }, downloadChecks.length === 4 && downloadChecks.every((d) => d.sameSha && /attachment/i.test(d.contentDisposition)));
  check('全程无 popup 弹窗（下载不依赖 window.open / 弹窗权限）', { popups }, popups.length === 0);
  await page.screenshot({ path: shot('09-after-downloads.png'), fullPage: true });

  const srcPath = path.resolve('apps/web/src/components/ContractReviewView.tsx');
  const srcText = fs.readFileSync(srcPath, 'utf8');
  check('ContractReviewView 下载全部为同源 <a href>，未使用 window.open', { hasWindowOpen: /window\.open\s*\(/.test(srcText) }, !/window\.open\s*\(/.test(srcText));

  check('全程 console/pageerror = 0', { consoleErrors: consoleErrors.slice(0, 10), count: consoleErrors.length }, consoleErrors.length === 0);
} catch (e) {
  console.log('A3 RESIDUAL SCRIPT ERROR', e && e.stack || String(e));
  failed += 1;
  report.error = String(e && e.stack || e).slice(0, 3000);
  try { if (page) await page.screenshot({ path: shot('99-error.png'), fullPage: true }); } catch { /* ignore */ }
  try { if (page) report.errorBody = (await page.locator('body').innerText()).slice(0, 2000); } catch { /* ignore */ }
  check('全程 console/pageerror = 0', { consoleErrors: consoleErrors.slice(0, 10), count: consoleErrors.length }, consoleErrors.length === 0);
} finally {
  await browser.close();
  report.finishedAt = new Date().toISOString();
  report.failed = failed;
  report.popups = popups;
  report.reportRequests = reportRequests;
  fs.writeFileSync(path.join(OUT_DIR, 'a3-residual-ui-report.json'), JSON.stringify(report, null, 2));
  console.log('A3_RESIDUAL_RESULT failed=' + failed, JSON.stringify({ checks: report.checks.length, passed: report.checks.filter((c) => c.ok).length, reviewIds: report.reviewIds || null }));
  if (failed) process.exitCode = 1;
}
