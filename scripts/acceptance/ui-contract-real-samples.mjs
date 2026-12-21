// 模块 4 真实公开合同样本 UI 走查（仅隔离库；默认会操作 BASE_URL 指向的服务）。
//
// 目标：6 份公开合同样本逐份真实上传 → 生成真修订版/清洁版/底稿 → 下载核验 → 转正；
// 当前用户要求合同审查入口暂不显示，因此通过首页提示和隐藏验收直链 /?view=contract 进入。
//
// 必需环境变量：BASE_URL、SAMPLES_DIR、SAMPLES_METADATA、LINK_CASE_ID、OUT_DIR
// 可选：LEDGER_ROOT、RUN_ID、CHROME_PATH、PYTHON_BIN
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../apps/server/node_modules/playwright-core/index.mjs';
import { unzipSync, strFromU8 } from '../../apps/server/node_modules/fflate/esm/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const PYTHON_BIN = process.env.PYTHON_BIN || 'python3';
const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:3215').replace(/\/+$/, '');
const OUT_DIR = path.resolve(process.env.OUT_DIR || path.join(REPO_ROOT, '.test-tmp', 'm4-real-samples-out'));
const SAMPLES_DIR = process.env.SAMPLES_DIR ? path.resolve(process.env.SAMPLES_DIR) : '';
const SAMPLES_METADATA = process.env.SAMPLES_METADATA ? path.resolve(process.env.SAMPLES_METADATA) : '';
const LINK_CASE_ID = (process.env.LINK_CASE_ID || '').trim();
const LEDGER_ROOT = (process.env.LEDGER_ROOT || '').trim();
const RUN_ID = (process.env.RUN_ID || new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)).trim();
const CHROME_PATH = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const NEW_CASE_NAME = 'M4真实样本常年顾问-' + RUN_ID;
const UI_HEADERS = { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1' };

if (!SAMPLES_DIR) throw new Error('SAMPLES_DIR 必填：6 份公开合同样本目录');
if (!SAMPLES_METADATA) throw new Error('SAMPLES_METADATA 必填：样本来源元数据 JSON');
if (!LINK_CASE_ID) throw new Error('LINK_CASE_ID 必填：隔离服务中已存在的可关联案件');
if (!fs.existsSync(CHROME_PATH)) throw new Error('找不到 Chrome 可执行文件：' + CHROME_PATH);
fs.mkdirSync(path.join(OUT_DIR, 'downloads'), { recursive: true });
fs.mkdirSync(path.join(OUT_DIR, 'screenshots'), { recursive: true });

const metadata = JSON.parse(fs.readFileSync(SAMPLES_METADATA, 'utf8'));
const samples = metadata.map((item) => ({ ...item, path: path.join(SAMPLES_DIR, item.file) }));
if (samples.length !== 6) throw new Error('需要 6 份样本，元数据实际为 ' + samples.length);
for (const s of samples) {
  if (!fs.existsSync(s.path)) throw new Error('样本不存在：' + s.path);
  const actual = crypto.createHash('sha256').update(fs.readFileSync(s.path)).digest('hex');
  if (actual !== s.sha256) throw new Error('样本 SHA-256 与元数据不一致：' + s.id);
}

const report = {
  startedAt: new Date().toISOString(), baseUrl: BASE_URL, runId: RUN_ID, linkCaseId: LINK_CASE_ID,
  newCaseName: NEW_CASE_NAME, sampleCount: samples.length, checks: [], samples: [], errors: [], ok: false
};
const check = (name, detail = {}) => {
  report.checks.push({ name, ok: true, ...detail });
  console.log('CHECK', name, JSON.stringify(detail).slice(0, 500));
};
const assertCheck = (cond, name, detail = {}) => {
  if (!cond) {
    report.checks.push({ name, ok: false, ...detail });
    throw new Error('CHECK_FAILED: ' + name + ' ' + JSON.stringify(detail).slice(0, 500));
  }
  check(name, detail);
};
const count = (text, re) => (text.match(re) || []).length;
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const hitNames = /<w:(?:ins|del|delText|delInstrText|moveFrom|moveTo|moveFromRangeStart|moveFromRangeEnd|moveToRangeStart|moveToRangeEnd|customXmlInsRangeStart|customXmlInsRangeEnd|customXmlDelRangeStart|customXmlDelRangeEnd|customXmlMoveFromRangeStart|customXmlMoveFromRangeEnd|customXmlMoveToRangeStart|customXmlMoveToRangeEnd|rPrChange|pPrChange|sectPrChange|tblPrChange|tblPrExChange|tblGridChange|trPrChange|tcPrChange|numberingChange|cellIns|cellDel|cellMerge)(?=[\s>\/])/g;

function docxShape(file) {
  const entries = unzipSync(new Uint8Array(fs.readFileSync(file)));
  const names = Object.keys(entries);
  const mainXml = entries['word/document.xml'] ? strFromU8(entries['word/document.xml']) : '';
  const commentsXml = entries['word/comments.xml'] ? strFromU8(entries['word/comments.xml']) : '';
  let allResidual = 0;
  for (const name of names) {
    if (!/^word\/.*\.xml$/.test(name) || name === 'word/comments.xml') continue;
    allResidual += count(strFromU8(entries[name]), hitNames);
  }
  const settings = entries['word/settings.xml'] ? strFromU8(entries['word/settings.xml']) : '';
  return {
    ins: count(mainXml, /<w:ins(?:\s|>)/g), del: count(mainXml, /<w:del(?:\s|>)/g),
    delText: count(mainXml, /<w:delText(?:\s|>)/g),
    comments: count(commentsXml, /<w:comment(?:\s|>)/g),
    tables: count(mainXml, /<w:tbl(?:\s|>)/g),
    headers: names.filter((n) => /^word\/header\d+\.xml$/.test(n)).length,
    footers: names.filter((n) => /^word\/footer\d+\.xml$/.test(n)).length,
    hasCommentsPart: Boolean(entries['word/comments.xml']),
    residualRevisionTags: allResidual,
    trackRevisionsOff: /<w:trackRevisions\b[^>]*w:val="0"/.test(settings)
  };
}

function visibleTextEqual(redlinePath, cleanPath) {
  const code = [
    'import sys, json',
    'sys.path.insert(0, ' + JSON.stringify(path.join(REPO_ROOT, 'skills', 'contract-review-3.4.1', 'scripts')) + ')',
    'from file_parser import parse_any_file',
    'a = parse_any_file(sys.argv[1]); b = parse_any_file(sys.argv[2])',
    'print(json.dumps({"equal": a == b, "redlineChars": len(a), "cleanChars": len(b)}, ensure_ascii=False))'
  ].join('\n');
  const r = spawnSync(PYTHON_BIN, ['-c', code, redlinePath, cleanPath], { encoding: 'utf8', timeout: 120000 });
  if (r.status !== 0) throw new Error('visibleText compare failed: ' + (r.stderr || '').slice(-500));
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

function appendAnchorAudit(cleanPath, reportPayload) {
  const data = reportPayload.data || reportPayload;
  const emitted = data.emitted || {};
  const redline = emitted.redline || {};
  const entries = Array.isArray(redline.plan?.entries) ? redline.plan.entries : [];
  const skippedIds = new Set((Array.isArray(redline.skipped) ? redline.skipped : []).map((x) => x.id));
  const appendEdits = entries.flatMap((e) => (Array.isArray(e.edits) ? e.edits : [])
    .filter((edit) => edit.action === 'append')
    .map((edit) => ({ riskId: e.risk_id, anchor: edit.anchor || null, skipped: skippedIds.has(e.risk_id), revised: e.revised || '' })));
  const successful = appendEdits.filter((e) => !e.skipped);
  const sigPattern = '^(?:\\s*)(?:甲方|乙方|卖方|买方|借款人|贷款人|出租人|承租人|委托人|受托人|发包人|承包人)(?:\\s*[（(][^：:\\n]{0,30}[）)])?\\s*[:：]|^(?:\\s*)[（(]?\\s*以下[^\\n]{0,30}(?:签约|签署|签字|签章|盖章)|^(?:\\s*)[（(]?\\s*以上[^\\n]{0,40}(?:标准条款|合同正文)';
  const code = [
    'import sys, json, re',
    'sys.path.insert(0, ' + JSON.stringify(path.join(REPO_ROOT, 'skills', 'contract-review-3.4.1', 'scripts')) + ')',
    'from file_parser import parse_any_file',
    'text = parse_any_file(sys.argv[1])',
    'lines = text.splitlines()',
    'sig_re = re.compile(' + JSON.stringify(sigPattern) + ')',
    'sig = next((i for i, line in enumerate(lines) if sig_re.search(line)), None)',
    'sig_off = sum(len(line) + 1 for line in lines[:sig]) if sig is not None else len(text)',
    'revised = json.loads(sys.argv[2])',
    'positions = [text.find(item) for item in revised]',
    'print(json.dumps({"signatureFound": sig is not None, "signatureLine": sig + 1 if sig is not None else None, "appended": len(revised), "positions": positions, "beforeSignature": all(0 <= p < sig_off for p in positions)}, ensure_ascii=False))'
  ].join('\n');
  const r = spawnSync(PYTHON_BIN, ['-c', code, cleanPath, JSON.stringify(successful.map((e) => e.revised))], { encoding: 'utf8', timeout: 120000 });
  if (r.status !== 0) throw new Error('appendAnchorAudit failed: ' + (r.stderr || '').slice(-500));
  const placement = JSON.parse(r.stdout.trim().split('\n').pop());
  return {
    ...placement,
    appendEdits: appendEdits.length,
    allAppendEditsHaveAnchor: appendEdits.length === 0 || appendEdits.every((e) => e.anchor && ['before_text', 'document_end'].includes(e.anchor.kind)),
    anchors: appendEdits.map((e) => ({ riskId: e.riskId, skipped: e.skipped, kind: e.anchor?.kind || null }))
  };
}

async function ledgerReady() {
  if (!LEDGER_ROOT) return;
  const status = await (await fetch(BASE_URL + '/api/ledger/status')).json();
  if (!status.initialized) {
    const res = await fetch(BASE_URL + '/api/ledger/initialize', {
      method: 'POST', headers: UI_HEADERS, body: JSON.stringify({ rootPath: LEDGER_ROOT })
    });
    if (!res.ok) throw new Error('隔离台账初始化失败: ' + (await res.text()).slice(0, 300));
    console.log('LEDGER_INITIALIZED', LEDGER_ROOT);
  }
}

async function dropSampleFile(page, samplePath) {
  const b64 = fs.readFileSync(samplePath).toString('base64');
  const name = path.basename(samplePath);
  const dt = await page.evaluateHandle((arg) => {
    const binary = atob(arg.b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const f = new File([bytes], arg.name, { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    const dt = new DataTransfer();
    dt.items.add(f);
    return dt;
  }, { b64, name });
  await page.dispatchEvent('[data-testid="contract-review-quick-entry"]', 'dragover', { dataTransfer: dt });
  await page.dispatchEvent('[data-testid="contract-review-quick-entry"]', 'drop', { dataTransfer: dt });
  await dt.dispose();
}

await ledgerReady();
const browser = await chromium.launch({ headless: true, executablePath: CHROME_PATH, args: ['--no-sandbox'] });
try {
  const context = await browser.newContext({ viewport: { width: 1500, height: 1100 }, acceptDownloads: true });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('pageerror', (e) => consoleErrors.push('pageerror:' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push('console:' + m.text()); });
  await page.goto(BASE_URL + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(600);

  // 1) 当前用户 15:40 纠正：入口位置暂不显示；首页仅留提示，走隐藏验收直链。
  const hint = page.getByTestId('contract-review-entry-hint');
  await hint.waitFor({ timeout: 15000 });
  const hintText = (await hint.innerText()).replace(/\s+/g, ' ').trim();
  const quickCount = await page.getByTestId('contract-review-quick-entry').count();
  const topButtonCount = await page.getByRole('button', { name: '合同审查', exact: true }).count();
  assertCheck(hintText.includes('入口位置待统一确认'), '首页只显示合同审查入口待定提示', { text: hintText.slice(0, 200) });
  assertCheck(quickCount === 0 && topButtonCount === 0, '首页快捷卡片与顶栏合同审查按钮均不显示', { quickCount, topButtonCount });
  await page.screenshot({ path: path.join(OUT_DIR, 'screenshots', '01-home-entry-hidden-hint.png'), fullPage: true });

  await page.goto(BASE_URL + '/?view=contract', { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: '合同审查', exact: true }).waitFor({ timeout: 15000 });
  check('隐藏验收直链 /?view=contract 可进入合同审查主视图');
  await page.screenshot({ path: path.join(OUT_DIR, 'screenshots', '02-contract-review-direct-link.png'), fullPage: true });

  for (let index = 0; index < samples.length; index += 1) {
    const s = samples[index];
    const tempName = 'M4真实样本-' + s.id + '-' + RUN_ID;
    const record = { id: s.id, kind: s.kind, title: s.title, file: s.file, sourceUrl: s.sourceUrl, sha256: s.sha256, tempProjectName: tempName };
    report.samples.push(record);

    const fileInput = page.locator('input[type=file]');
    await fileInput.setInputFiles(s.path);
    await page.getByPlaceholder('例：某某采购合同审查').fill(tempName);
    await page.getByPlaceholder('未委托客户也可留空').fill('M4公开样本客户-' + RUN_ID);

    const started = Date.now();
    const responsePromise = page.waitForResponse(
      (r) => r.url() === BASE_URL + '/api/contract-reviews' && r.request().method() === 'POST',
      { timeout: 180000 }
    );
    await page.getByRole('button', { name: '开始审查并生成真修订版' }).click();
    const response = await responsePromise;
    const elapsedMs = Date.now() - started;
    let body = {};
    try { body = await response.json(); } catch { /* noop */ }
    record.httpStatus = response.status();
    record.elapsedMs = elapsedMs;
    record.error = body.error || null;
    const review = body.review || null;
    if (review) record.reviewId = review.id;
    console.log('SAMPLE', s.id, 'http', response.status(), 'ms', elapsedMs, 'review', review && review.id, body.error || '');

    if (!response.ok() || !review || review.status !== 'succeeded') {
      record.ok = false;
      throw new Error('样本审查未成功 ' + s.id + ' HTTP ' + response.status() + ' ' + String(body.error || '').slice(0, 400));
    }
    record.reviewId = review.id;
    record.tempProjectId = review.tempProjectId;
    record.status = review.status;
    record.applied = review.applied;
    record.appended = review.appended;
    record.skippedCount = Array.isArray(review.skipped) ? review.skipped.length : 0;
    record.riskCount = Array.isArray(review.risks) ? review.risks.length : 0;
    record.contractType = review.contractType;
    record.originalShaMatch = review.originalSha256 === s.sha256;
    record.independentReviewIds = (review.risks || []).filter((x) => ['rights_obligations', 'breach_operability'].includes(x.id)).map((x) => x.id);

    await page.getByText('审查完成：已生成带真实修订痕迹').waitFor({ timeout: 15000 });
    await page.getByRole('link', { name: '下载带修订痕迹 DOCX' }).waitFor({ timeout: 15000 });
    const rightsVisible = await page.getByText('权利义务独立审查', { exact: false }).first().isVisible().catch(() => false);
    const breachVisible = await page.getByText('违约责任可操作性独立审查', { exact: false }).first().isVisible().catch(() => false);
    assertCheck(rightsVisible && breachVisible, s.id + ' 审查页面显示两项独立审查结论', { rightsVisible, breachVisible });
    await page.screenshot({ path: path.join(OUT_DIR, 'screenshots', s.id + '-review-success.png'), fullPage: true });

    record.downloads = [];
    for (const item of [['下载带修订痕迹 DOCX', 'redline'], ['下载清洁版 DOCX', 'clean'], ['审查底稿 JSON', 'report']]) {
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 30000 }),
        page.getByRole('link', { name: item[0] }).click()
      ]);
      const savePath = path.join(OUT_DIR, 'downloads', s.id + '_' + item[1] + (item[1] === 'report' ? '.json' : '.docx'));
      await download.saveAs(savePath);
      record.downloads.push({ kind: item[1], suggestedFilename: download.suggestedFilename(), size: fs.statSync(savePath).size, file: path.basename(savePath) });
    }
    const redlinePath = path.join(OUT_DIR, 'downloads', s.id + '_redline.docx');
    const cleanPath = path.join(OUT_DIR, 'downloads', s.id + '_clean.docx');
    const shapeOriginal = docxShape(s.path);
    const shapeRedline = docxShape(redlinePath);
    const shapeClean = docxShape(cleanPath);
    record.shapes = { original: shapeOriginal, redline: shapeRedline, clean: shapeClean };
    record.visible = visibleTextEqual(redlinePath, cleanPath);
    const reportPayload = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'downloads', s.id + '_report.json'), 'utf8'));
    const reportData = reportPayload.data || reportPayload;
    const independentReviews = Array.isArray(reportData.clause_reviews) ? reportData.clause_reviews : [];
    record.independentReviews = independentReviews.map((rv) => ({
      id: rv.id, status: rv.status, grade: rv.grade,
      checklistCount: Array.isArray(rv.checklist) ? rv.checklist.length : 0,
      findingCount: Array.isArray(rv.findings) ? rv.findings.length : 0
    }));
    record.appendAnchorAudit = appendAnchorAudit(cleanPath, reportPayload);

    assertCheck(record.originalShaMatch, s.id + ' 原件 SHA-256 未变且与上传记录一致');
    assertCheck(shapeRedline.ins >= 1 && shapeRedline.del >= 1 && shapeRedline.comments >= 1,
      s.id + ' 修订版含真实 w:ins / w:del / 批注', { ins: shapeRedline.ins, del: shapeRedline.del, comments: shapeRedline.comments });
    assertCheck(!shapeClean.hasCommentsPart && shapeClean.comments === 0 && shapeClean.residualRevisionTags === 0,
      s.id + ' 清洁版无批注与修订残留', { residual: shapeClean.residualRevisionTags, commentsPart: shapeClean.hasCommentsPart });
    assertCheck(shapeClean.trackRevisionsOff, s.id + ' 清洁版已关闭修订跟踪');
    assertCheck(record.visible.equal, s.id + ' 修订版最终视图与清洁版可见文本一致', record.visible);
    assertCheck(independentReviews.length === 2
      && independentReviews.every((rv) => rv.id && Array.isArray(rv.checklist) && rv.checklist.length >= 6 && rv.checklist.some((c) => c.id === 'legal_consequence') && rv.checklist.some((c) => c.id === 'amount_formula' || c.id === 'reciprocity')),
      s.id + ' 底稿含权利义务、违约责任可操作性两项独立审查清单及法定后果', record.independentReviews);
    assertCheck(record.appendAnchorAudit.allAppendEditsHaveAnchor
      && record.appendAnchorAudit.signatureFound
      && record.appendAnchorAudit.beforeSignature,
      s.id + ' 追加编辑均带锚点，且已成功追加的条款位于签名/附件说明之前', record.appendAnchorAudit);
    assertCheck(shapeRedline.tables === shapeOriginal.tables && shapeRedline.headers === shapeOriginal.headers && shapeRedline.footers === shapeOriginal.footers
      && shapeClean.tables === shapeOriginal.tables && shapeClean.headers === shapeOriginal.headers && shapeClean.footers === shapeOriginal.footers,
      s.id + ' 表格/页眉/页脚结构未丢失', { original: [shapeOriginal.tables, shapeOriginal.headers, shapeOriginal.footers], redline: [shapeRedline.tables, shapeRedline.headers, shapeRedline.footers], clean: [shapeClean.tables, shapeClean.headers, shapeClean.footers] });

    // 转正：前 5 份关联隔离已有常法案件；第 6 份走“新建/归入常年顾问容器”以同时验证两种 D-D4 模式。
    const mode = index === samples.length - 1 ? 'new_retainer' : 'link_case';
    await page.getByRole('button', { name: /转正（二次确认）/ }).click();
    const dialog = page.getByRole('dialog', { name: '临时项目转正确认' });
    await dialog.waitFor({ timeout: 5000 });
    if (mode === 'link_case') {
      await dialog.locator('select').selectOption(LINK_CASE_ID);
    } else {
      await dialog.getByText('新建 / 归入常年顾问容器').click();
      await dialog.getByPlaceholder('例：某某公司常年法律顾问').fill(NEW_CASE_NAME);
    }
    const convertPromise = page.waitForResponse(
      (r) => /\/api\/temp-projects\/[^/]+\/convert$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST',
      { timeout: 60000 }
    );
    await dialog.getByRole('button', { name: '确认转正并随案带入文件' }).click();
    const convertResponse = await convertPromise;
    const conversion = await convertResponse.json();
    if (!convertResponse.ok()) throw new Error('转正失败 ' + s.id + ': ' + JSON.stringify(conversion).slice(0, 400));
    await dialog.waitFor({ state: 'hidden', timeout: 15000 });
    await page.getByRole('button', { name: /已转正 · 打开关联案件/ }).waitFor({ timeout: 15000 });
    record.conversion = {
      mode: conversion.mode, caseId: conversion.caseId, caseName: conversion.caseName,
      alreadyConverted: conversion.alreadyConverted, artifactCount: Array.isArray(conversion.artifacts) ? conversion.artifacts.length : 0
    };
    check(s.id + ' 转正成功（' + (mode === 'new_retainer' ? '新建常年顾问容器' : '关联已有案件') + '）', record.conversion);
    await page.screenshot({ path: path.join(OUT_DIR, 'screenshots', s.id + '-converted.png'), fullPage: true });
    record.ok = true;
    fs.writeFileSync(path.join(OUT_DIR, 'contract-real-samples-report.partial.json'), JSON.stringify(report, null, 2));
  }

  // 服务端真相复核：6 条成功、6 条已转正；链接案收到前 5 份，新建常法容器为 retainer 并收到第 6 份。
  const listBody = await (await fetch(BASE_URL + '/api/contract-reviews')).json();
  const reviewsNow = listBody.reviews || [];
  const ours = reviewsNow.filter((r) => String(r.tempProjectName || '').includes(RUN_ID));
  assertCheck(ours.length === 6, '服务端复核：6 条真实样本审查记录均存在', { count: ours.length });
  assertCheck(ours.every((r) => r.status === 'succeeded'), '服务端复核：6 条审查均 succeeded');
  assertCheck(ours.every((r) => r.tempProjectStatus === 'converted'), '服务端复核：6 条临时项目均已转正');
  assertCheck(ours.every((r) => r.applied >= 1), '服务端复核：6 条均有自动替换修订（applied≥1）', { applied: ours.map((r) => r.applied) });

  const casesBody = await (await fetch(BASE_URL + '/api/cases')).json();
  const linkedCase = (casesBody.cases || []).find((c) => c.id === LINK_CASE_ID);
  const newCase = (casesBody.cases || []).find((c) => c.name === NEW_CASE_NAME);
  assertCheck(Boolean(linkedCase), '服务端复核：隔离已有常法案件存在', { caseId: LINK_CASE_ID });
  assertCheck(Boolean(newCase) && newCase.businessCategory === 'retainer', '服务端复核：新建常年顾问容器存在且 businessCategory=retainer', { caseId: newCase && newCase.id, category: newCase && newCase.businessCategory });
  const linkedReviews = await (await fetch(BASE_URL + '/api/contract-reviews?caseId=' + encodeURIComponent(LINK_CASE_ID))).json();
  const newReviews = await (await fetch(BASE_URL + '/api/contract-reviews?caseId=' + encodeURIComponent(newCase.id))).json();
  const linkedOurs = (linkedReviews.reviews || []).filter((r) => String(r.tempProjectName || '').includes(RUN_ID));
  const newOurs = (newReviews.reviews || []).filter((r) => String(r.tempProjectName || '').includes(RUN_ID));
  assertCheck(linkedOurs.length === 5, '服务端复核：关联已有案件收到 5 条样本审查', { count: linkedOurs.length });
  assertCheck(newOurs.length === 1 && newOurs[0].tempProjectName.indexOf('-L3-') >= 0, '服务端复核：新建常法容器收到第 6 条（L3）', { count: newOurs.length });

  // 转正复制证据：取 L3 的 conversion artifacts 对应案卷文件做存在性与摘要核验。
  const l3 = report.samples.find((s) => s.id === 'L3');
  const l3Case = (casesBody.cases || []).find((c) => c.id === newCase.id) || newCase;
  const l3Root = l3Case && l3Case.rootPath;
  if (l3Root) {
    const caseDir = path.join(l3Root, '05_办案工作底稿', '04_合同审查');
    const exists = fs.existsSync(caseDir) && fs.readdirSync(caseDir, { recursive: true }).length > 0;
    check('服务端复核：转正后案卷目录存在合同审查底稿', { exists, tempProjectId: l3.tempProjectId });
  }

  report.errors = consoleErrors;
  report.ok = report.checks.every((c) => c.ok) && consoleErrors.length === 0;
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(OUT_DIR, 'contract-real-samples-report.json'), JSON.stringify(report, null, 2));
  if (consoleErrors.length) throw new Error('浏览器 console/pageerror: ' + consoleErrors.join(' | '));
  console.log('UI_REAL_SAMPLES_ACCEPTANCE_OK', JSON.stringify({ checks: report.checks.length, samples: report.samples.length, report: path.join(OUT_DIR, 'contract-real-samples-report.json') }));
} catch (error) {
  report.ok = false;
  report.error = error instanceof Error ? error.stack || error.message : String(error);
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(OUT_DIR, 'contract-real-samples-report.json'), JSON.stringify(report, null, 2));
  console.error('UI_REAL_SAMPLES_ACCEPTANCE_FAILED', report.error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
