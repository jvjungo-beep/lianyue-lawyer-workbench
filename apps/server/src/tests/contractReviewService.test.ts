import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Document, Packer, Paragraph } from 'docx';
import { unzipSync, strFromU8 } from 'fflate';
import { makeDirLink, removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-contract-review-')));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-contract-review-private-')));

const { createApp } = await import('../index.js');
const { createNewCase, closeAllCaseWatchers, updateCaseProfile } = await import('../caseManager.js');
const { closeDb, getDb, listCases } = await import('../db.js');
const { listAppliedMigrations } = await import('../dbMigrations.js');
const { ContractReviewError, failInterruptedContractReviews, submitContractReview } = await import('../modules/contractReview/contractReviewService.js');
const { runtimeConfig } = await import('../config.js');

const app = await createApp();
const UI_HEADERS = {
  'X-Litigation-Workbench': '1',
  'X-Litigation-Direct-User': '1'
};

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(root);
  if (process.env.KINGLEX_DATA_ROOT) await removeTempDir(process.env.KINGLEX_DATA_ROOT);
});

async function makeContract(lines: string[]): Promise<Buffer> {
  const document = new Document({
    sections: [{ children: lines.map((line) => new Paragraph(line)) }]
  });
  return Buffer.from(await Packer.toBuffer(document));
}

function multipartBody(fields: Record<string, string>, file: Buffer, fileName = 'contract.docx') {
  const boundary = `----HarnessContractBoundary${Date.now()}`;
  const chunks: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      'utf-8'
    ));
  }
  chunks.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document\r\n\r\n`,
    'utf-8'
  ));
  chunks.push(file);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8'));
  return {
    payload: Buffer.concat(chunks),
    headers: { ...UI_HEADERS, 'content-type': `multipart/form-data; boundary=${boundary}` }
  };
}

async function uploadReview(file: Buffer, fields: Record<string, string>) {
  // 本文件验证旧规则筛查+写回引擎的兼容路径；LLM 主审路径见 contractReviewLlm.test.ts。
  const multipart = multipartBody({ reviewEngine: 'rules', ...fields }, file);
  return app.inject({ method: 'POST', url: '/api/contract-reviews', headers: multipart.headers, payload: multipart.payload });
}

function makeCase(name: string) {
  return createNewCase({ caseName: name, causeOfAction: '买卖合同纠纷' });
}

test('0004 迁移建表：contract_reviews 与 temp_projects 幂等创建', () => {
  const db = getDb();
  const applied = listAppliedMigrations(db).map((item) => item.version);
  assert.ok(applied.includes('0004'), `已应用迁移应包含 0004：${applied.join(',')}`);
  for (const table of ['temp_projects', 'contract_reviews']) {
    const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((item) => item.name);
    assert.ok(columns.length > 5, `${table} 应已建表`);
  }
  const reviewColumns = (db.prepare('PRAGMA table_info(contract_reviews)').all() as Array<{ name: string }>).map((item) => item.name);
  for (const required of ['temp_project_id', 'case_id', 'redline_path', 'clean_path', 'report_path', 'risks_json', 'skipped_json']) {
    assert.ok(reviewColumns.includes(required), `contract_reviews 缺少 ${required}`);
  }
  assert.equal(getDb(), db);
});

test('HTTP 上传合成合同：生成真实 w:ins/w:del/批注 DOCX；不建正式案件；不能绕过 D-D3', async () => {
  const targetCase = makeCase('已有正式案件用于后续关联');
  const casesBefore = listCases().length;
  const tempsBefore = (getDb().prepare('SELECT COUNT(*) AS cnt FROM temp_projects').get() as { cnt: number }).cnt;
  const contract = await makeContract(['本合同为服务合同。', '乙方对任何损失概不负责。', '交货地点为北京。']);

  const invalidMode = await uploadReview(contract, { role: '甲方', mode: 'risk-only', tempProjectName: '不应落库' });
  assert.equal(invalidMode.statusCode, 400);
  assert.match(invalidMode.json().error, /真实修订痕迹|risk-only|full-fix/);
  assert.equal((getDb().prepare('SELECT COUNT(*) AS cnt FROM temp_projects').get() as { cnt: number }).cnt, tempsBefore, '校验失败不得生成临时项目');

  const uploaded = await uploadReview(contract, { role: '甲方', mode: 'full-fix', tempProjectName: '合成服务合同审查（临时）', clientName: '合成客户' });
  assert.equal(uploaded.statusCode, 201, uploaded.body);
  const body = uploaded.json() as { review: Record<string, unknown> };
  const review = body.review;
  assert.equal(review.status, 'succeeded');
  assert.equal(review.role, '甲方');
  assert.equal(review.mode, 'full-fix');
  assert.equal(review.tempProjectStatus, 'active');
  assert.equal(review.caseId, null);
  assert.ok(Number(review.applied) >= 1);
  assert.ok(Array.isArray(review.risks) && (review.risks as unknown[]).length >= 1);
  assert.ok(Array.isArray(review.skipped), 'full-fix 结果必须保留 skipped 列表而不是丢弃/当作已处理');
  assert.equal(review.redlineAvailable, true);
  assert.equal(review.cleanAvailable, true);
  assert.equal(review.reportAvailable, true);
  const reviewId = String(review.id);
  const storedSkipped = getDb().prepare('SELECT skipped_json FROM contract_reviews WHERE id = ?').get(reviewId) as { skipped_json: string };
  assert.ok(Array.isArray(JSON.parse(storedSkipped.skipped_json)), 'skipped_json 必须持久化供界面/验收展开');
  const tempProjectId = String(review.tempProjectId);
  assert.equal(listCases().length, casesBefore, '提交审查不得创建 cases 表记录');

  // 下载并解包真实修订版：必须有 w:ins / w:del / comments.xml 批注。
  const download = await app.inject({ method: 'GET', url: `/api/contract-reviews/${reviewId}/download?kind=redline` });
  assert.equal(download.statusCode, 200);
  assert.match(String(download.headers['content-disposition']), /filename\*=UTF-8''/);
  const entries = unzipSync(new Uint8Array(download.rawPayload));
  const documentXml = strFromU8(entries['word/document.xml']);
  assert.match(documentXml, /<w:ins(?:\s|>)/, '修订版必须包含真实插入标记');
  assert.match(documentXml, /<w:del(?:\s|>)/, '修订版必须包含真实删除标记');
  assert.ok(entries['word/comments.xml'], '修订版必须包含批注部件');
  assert.match(strFromU8(entries['word/comments.xml']), /<w:comment(?:\s|>)/);
  assert.ok(entries['word/settings.xml'] && strFromU8(entries['word/settings.xml']).includes('trackRevisions'), '应开启修订显示设置');

  const cleanDownload = await app.inject({ method: 'GET', url: `/api/contract-reviews/${reviewId}/download?kind=clean` });
  assert.equal(cleanDownload.statusCode, 200);
  const cleanEntries = unzipSync(new Uint8Array(cleanDownload.rawPayload));
  assert.equal(Boolean(cleanEntries['word/comments.xml']), false, '清洁版不应保留批注');
  const cleanXml = strFromU8(cleanEntries['word/document.xml']);
  assert.doesNotMatch(cleanXml, /<w:ins(?:\s|>)/, '清洁版是接受全部修订后的终稿，不应残留 w:ins');
  assert.doesNotMatch(cleanXml, /<w:del(?:\s|>)/, '清洁版是接受全部修订后的终稿，不应残留 w:del');
  assert.doesNotMatch(cleanXml, /<w:delText(?:\s|>)/, '清洁版不应残留被删除文字');
  assert.doesNotMatch(cleanXml, /commentReference|commentRangeStart|commentRangeEnd/, '清洁版不应残留批注锚点');
  assert.ok(cleanEntries['word/settings.xml'] && strFromU8(cleanEntries['word/settings.xml']).includes('<w:trackRevisions w:val="0"/>'), '清洁版应关闭修订跟踪');
  assert.match(cleanXml, /本合同为服务合同。/, '清洁版必须保留未改动的原文');
  assert.match(cleanXml, /交货地点为北京。/, '清洁版必须保留未改动的原文');

  const expectedSha = crypto.createHash('sha256').update(contract).digest('hex');
  const reportDownload = await app.inject({ method: 'GET', url: `/api/contract-reviews/${reviewId}/download?kind=report` });
  assert.equal(reportDownload.statusCode, 200);
  const reportEnvelope = reportDownload.json() as Record<string, unknown>;
  const reportData = (reportEnvelope.data && typeof reportEnvelope.data === 'object' ? reportEnvelope.data : reportEnvelope) as Record<string, unknown>;
  assert.ok(Array.isArray(reportData.risks) && (reportData.risks as unknown[]).length >= 1, '审查底稿应含风险意见');
  assert.equal(reportData.source_file_sha256, expectedSha, '底稿必须绑定原件 SHA-256');

  // 原件只读校验：数据库登记的原件路径仍在私有临时目录，SHA 与上传内容一致。
  const tempRow = getDb().prepare('SELECT original_file_path, original_sha256, temp_root_path FROM temp_projects WHERE id = ?').get(tempProjectId) as {
    original_file_path: string; original_sha256: string; temp_root_path: string;
  };
  assert.equal(tempRow.original_sha256, expectedSha);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(tempRow.original_file_path)).digest('hex'), expectedSha);
  assert.ok(tempRow.temp_root_path.startsWith(path.join(root, '.litigation_index', 'temp-projects')));
  assert.ok(!tempRow.temp_root_path.startsWith(targetCase.rootPath), '临时项目不得写入正式案件目录');

  const listed = await app.inject({ method: 'GET', url: `/api/contract-reviews?tempProjectId=${tempProjectId}` });
  assert.equal(listed.statusCode, 200);
  const listedBody = listed.json() as { reviews: Array<Record<string, unknown>> };
  assert.equal(listedBody.reviews.length, 1);
  assert.equal(listedBody.reviews[0].id, reviewId);
  assert.ok(!JSON.stringify(listedBody).includes(tempRow.original_file_path), '列表 DTO 不暴露内部绝对路径');
});

test('未开放的 partial 在写库前被明确拒绝，不创建必然失败的临时项目', async () => {
  const contract = await makeContract(['本合同为服务合同。', '乙方对任何损失概不负责。', '交货地点为北京。']);
  const tempsBefore = (getDb().prepare('SELECT COUNT(*) AS cnt FROM temp_projects').get() as { cnt: number }).cnt;
  const result = await submitContractReview({
    fileName: '无修复项合同.docx', buffer: contract, role: '甲方', mode: 'partial'
  }).then(() => null, (error) => error);
  assert.ok(result instanceof ContractReviewError, '应返回明确的合同审查错误');
  assert.equal(result.statusCode, 400);
  assert.equal(result.code, 'CONTRACT_PARTIAL_MODE_UNAVAILABLE');
  assert.match(result.message, /圈定|full-fix/);
  assert.equal((getDb().prepare('SELECT COUNT(*) AS cnt FROM temp_projects').get() as { cnt: number }).cnt, tempsBefore);
});

test('full-fix 仍执行真修订硬门禁：只有人工待核项、无可写回痕迹时明确失败', async () => {
  const contract = await makeContract([
    '合同约定保密；有效期一年；送达地址；律师费；变更；不可抗力。甲方可随时解除合同。'
  ]);
  const result = await submitContractReview({
    fileName: '仅人工待核合同.docx', buffer: contract, role: '甲方', mode: 'full-fix', reviewEngine: 'rules'
  }).then(() => null, (error) => error);
  assert.ok(result instanceof ContractReviewError, '应返回明确的合同审查错误');
  assert.equal(result.statusCode, 422);
  assert.equal(result.code, 'CONTRACT_REDLINE_MISSING');
  assert.ok(result.reviewId);
  const failedRow = getDb().prepare('SELECT status, error FROM contract_reviews WHERE id = ?').get(result.reviewId!) as { status: string; error: string };
  assert.equal(failedRow.status, 'failed');
  assert.match(failedRow.error, /D-D3|真实 Word 修订痕迹/);
});

test('启动恢复：上次进程遗留的 running 审查置为明确失败，不永久停在审查中', () => {
  const db = getDb();
  const now = new Date().toISOString();
  const tempId = 'tproj_interrupted_recovery';
  const reviewId = 'crev_interrupted_recovery';
  db.prepare(
    `INSERT INTO temp_projects
      (id, name, original_file_name, original_sha256, original_file_path, temp_root_path, status, created_at, updated_at)
     VALUES (?, '中断恢复临时项目', '中断合同.docx', ?, ?, ?, 'active', ?, ?)`
  ).run(tempId, 'a'.repeat(64), path.join(root, '.litigation_index', 'temp-projects', tempId, 'original', '中断合同.docx'),
    path.join(root, '.litigation_index', 'temp-projects', tempId), now, now);
  db.prepare(
    `INSERT INTO contract_reviews
      (id, temp_project_id, role, review_mode, status, original_file_name, original_sha256, created_at, updated_at)
     VALUES (?, ?, '甲方', 'full-fix', 'running', '中断合同.docx', ?, ?, ?)`
  ).run(reviewId, tempId, 'a'.repeat(64), now, now);

  const changed = failInterruptedContractReviews();
  assert.ok(changed >= 1, '至少应恢复一条遗留 running 记录');
  const row = db.prepare('SELECT status, error, updated_at FROM contract_reviews WHERE id = ?').get(reviewId) as {
    status: string; error: string; updated_at: string;
  };
  assert.equal(row.status, 'failed');
  assert.match(row.error, /中断|重启/);
  assert.equal(failInterruptedContractReviews(), 0, '重复启动恢复不应再次改动已收口记录');
});

test('D-D4 守卫：只有失败审查、没有成功成果的临时项目不得转正，也不得提前复制文件或建案', async () => {
  const contract = await makeContract([
    '合同约定保密；有效期一年；送达地址；律师费；变更；不可抗力。甲方可随时解除合同。'
  ]);
  const failure = await submitContractReview({
    fileName: '失败审查不得转正.docx', buffer: contract, role: '甲方', mode: 'full-fix', reviewEngine: 'rules', tempProjectName: '失败审查临时项目'
  }).then(() => null, (error) => error);
  assert.ok(failure instanceof ContractReviewError);
  assert.equal(failure.code, 'CONTRACT_REDLINE_MISSING');
  const reviewId = failure.reviewId!;
  const tempRow = getDb().prepare('SELECT temp_project_id FROM contract_reviews WHERE id = ?').get(reviewId) as { temp_project_id: string };
  const tempProjectId = tempRow.temp_project_id;
  const targetCase = makeCase('失败审查不得转正目标');
  const casesBefore = listCases().length;

  for (const payload of [
    { mode: 'link_case', caseId: targetCase.profile.caseId, confirm: true },
    { mode: 'new_retainer', caseName: '失败审查不应创建的常法容器', confirm: true }
  ]) {
    const refused = await app.inject({
      method: 'POST', url: `/api/temp-projects/${tempProjectId}/convert`,
      headers: { ...UI_HEADERS, 'content-type': 'application/json' },
      payload: JSON.stringify(payload)
    });
    assert.equal(refused.statusCode, 409, refused.body);
    assert.equal(refused.json().code, 'TEMP_PROJECT_NO_SUCCESSFUL_REVIEW');
  }
  assert.equal(listCases().length, casesBefore, '失败审查的临时项目不得新建常法容器');
  const stillActive = getDb().prepare('SELECT status FROM temp_projects WHERE id = ?').get(tempProjectId) as { status: string };
  assert.equal(stillActive.status, 'active');
  assert.equal(fs.existsSync(path.join(targetCase.rootPath, '05_办案工作底稿', '04_合同审查', tempProjectId)), false,
    '被拒绝的转正不得提前向案件目录复制原件/产物');
});

test('D-D4 转正：缺 confirm 拒绝；关联已有案件不新建案件并随案带入产物；不可重复转正到其它案件', async () => {
  const targetCase = makeCase('转正关联目标案件');
  const contract = await makeContract(['本合同为服务合同。', '乙方对任何损失概不负责。', '交货地点为北京。']);
  const record = await submitContractReview({
    fileName: '合成转正合同.docx', buffer: contract, role: '乙方', mode: 'full-fix', reviewEngine: 'rules', tempProjectName: '待转正临时项目', clientName: '合成客户'
  });
  const tempProjectId = record.tempProjectId;
  const countBefore = listCases().length;

  const refused = await app.inject({
    method: 'POST', url: `/api/temp-projects/${tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({ mode: 'link_case', caseId: targetCase.profile.caseId })
  });
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.json().code, 'TEMP_PROJECT_CONFIRM_REQUIRED');
  assert.equal(listCases().length, countBefore, '未确认不得建案或转正');

  const converted = await app.inject({
    method: 'POST', url: `/api/temp-projects/${tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({
      mode: 'link_case', caseId: targetCase.profile.caseId, confirm: true,
      artifacts: [
        { kind: 'original' },
        { kind: 'redline', reviewId: record.id },
        { kind: 'clean', reviewId: record.id }
      ]
    })
  });
  assert.equal(converted.statusCode, 200, converted.body);
  const conversion = converted.json() as {
    tempProject: { status: string; convertedCaseId: string; reviewCount: number };
    caseId: string; alreadyConverted: boolean;
    artifacts: Array<{ kind: string; fileName: string; caseRelPath: string }>;
  };
  assert.equal(conversion.alreadyConverted, false);
  assert.equal(conversion.caseId, targetCase.profile.caseId);
  assert.equal(conversion.tempProject.status, 'converted');
  assert.equal(listCases().length, countBefore, '关联已有案件不得新增 cases 行');
  assert.equal(conversion.artifacts.some((item) => item.kind === 'original'), true);
  assert.equal(conversion.artifacts.some((item) => item.kind === 'redline'), true);
  assert.equal(conversion.artifacts.some((item) => item.kind === 'clean'), true);
  assert.equal(conversion.artifacts.some((item) => item.kind === 'report'), false, '内部底稿 JSON 不得随案转正');
  assert.equal(conversion.artifacts.length, 3);
  assert.equal(fs.readdirSync(path.join(targetCase.rootPath, '05_办案工作底稿', '04_合同审查', tempProjectId)).some((name) => name.endsWith('.json')), false);
  for (const artifact of conversion.artifacts) {
    assert.ok(artifact.caseRelPath.startsWith('05_办案工作底稿/04_合同审查/'), artifact.caseRelPath);
    assert.ok(fs.existsSync(path.join(targetCase.rootPath, ...artifact.caseRelPath.split('/'))), artifact.caseRelPath);
  }
  const linked = getDb().prepare('SELECT case_id FROM contract_reviews WHERE id = ?').get(record.id) as { case_id: string };
  assert.equal(linked.case_id, targetCase.profile.caseId, '审查记录必须随案件关联');
  const byCase = await app.inject({ method: 'GET', url: `/api/contract-reviews?caseId=${targetCase.profile.caseId}` });
  assert.equal((byCase.json() as { reviews: unknown[] }).reviews.length, 1);

  const again = await app.inject({
    method: 'POST', url: `/api/temp-projects/${tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({ mode: 'link_case', caseId: targetCase.profile.caseId, confirm: true })
  });
  assert.equal(again.statusCode, 200);
  assert.equal(again.json().alreadyConverted, true);
  assert.equal(again.json().artifacts.length, conversion.artifacts.length, '幂等重试不得重复追加记录');

  const otherCase = makeCase('错误转正目标案件');
  const conflict = await app.inject({
    method: 'POST', url: `/api/temp-projects/${tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({ mode: 'link_case', caseId: otherCase.profile.caseId, confirm: true })
  });
  assert.equal(conflict.statusCode, 409);
});

test('D-D4 转正：明确确认后可新建/归入常年顾问容器，审查记录与原件随案', async () => {
  const contract = await makeContract(['本合同为服务合同。', '乙方对任何损失概不负责。', '交货地点为北京。']);
  const record = await submitContractReview({
    fileName: '合成常法转正合同.docx', buffer: contract, role: '甲方', mode: 'full-fix', reviewEngine: 'rules', tempProjectName: '常法审查临时项目', clientName: '合成顾问客户'
  });
  const countBefore = listCases().length;
  const converted = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({
      mode: 'new_retainer', caseName: '合成客户常年法律顾问', confirm: true,
      artifacts: [{ kind: 'original' }, { kind: 'clean', reviewId: record.id }]
    })
  });
  assert.equal(converted.statusCode, 200, converted.body);
  const body = converted.json() as { caseId: string; caseName: string; mode: string; artifacts: Array<{ kind: string; caseRelPath: string }> };
  assert.equal(body.mode, 'new_retainer');
  assert.equal(body.caseName, '合成客户常年法律顾问');
  assert.equal(listCases().length, countBefore + 1, '仅律师显式确认后新建一个常法容器');
  const created = listCases().find((item) => item.id === body.caseId);
  assert.ok(created);
  assert.equal(created.businessCategory, 'retainer');
  assert.notEqual(String(created.businessCategory), 'non_litigation');
  assert.equal(created.ourPosition, 'plaintiff');
  const rootPath = created.rootPath;
  for (const artifact of body.artifacts) {
    assert.ok(fs.existsSync(path.join(rootPath, ...artifact.caseRelPath.split('/'))), artifact.caseRelPath);
  }
  const linked = getDb().prepare('SELECT case_id FROM contract_reviews WHERE id = ?').get(record.id) as { case_id: string };
  assert.equal(linked.case_id, body.caseId);
  const temp = await app.inject({ method: 'GET', url: `/api/temp-projects/${record.tempProjectId}` });
  assert.equal(temp.statusCode, 200);
  assert.equal((temp.json() as { tempProject: { status: string } }).tempProject.status, 'converted');

  const sameRetry = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({ mode: 'new_retainer', caseName: '合成客户常年法律顾问', confirm: true })
  });
  assert.equal(sameRetry.statusCode, 200, sameRetry.body);
  assert.equal(sameRetry.json().alreadyConverted, true);
  assert.equal(sameRetry.json().caseId, body.caseId);
  const differentName = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({ mode: 'new_retainer', caseName: '另一个不应创建的常法容器', confirm: true })
  });
  assert.equal(differentName.statusCode, 409);
  assert.equal(differentName.json().code, 'TEMP_PROJECT_ALREADY_CONVERTED');
  assert.equal(listCases().length, countBefore + 1, '不同名称的重试不得新建第二个常法容器');
});

test('D-D4 新常法转正恢复：建案后登记未完成，同名重试复用原容器而不重复建案', async () => {
  const contract = await makeContract(['本合同为服务合同。', '乙方对任何损失概不负责。', '交货地点为北京。']);
  const record = await submitContractReview({
    fileName: '合成恢复转正合同.docx', buffer: contract, role: '甲方', mode: 'full-fix', reviewEngine: 'rules', tempProjectName: '恢复转正临时项目', clientName: '合成恢复客户'
  });
  const countBefore = listCases().length;
  const payload = JSON.stringify({
    mode: 'new_retainer', caseName: '合成恢复客户常年法律顾问', confirm: true,
    operationId: 'temp-convert-recovery-fixture',
    artifacts: [{ kind: 'original' }, { kind: 'clean', reviewId: record.id }]
  });
  const first = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' }, payload
  });
  assert.equal(first.statusCode, 200, first.body);
  const firstBody = first.json() as { caseId: string };
  assert.equal(listCases().length, countBefore + 1);

  // 模拟“建案与复制已完成、转正登记尚未提交”的中断现场；重试必须仍落到同一容器。
  getDb().prepare(
    `UPDATE temp_projects SET status = 'active', converted_case_id = NULL, converted_case_name = '',
       conversion_mode = NULL, converted_artifacts_json = '[]', converted_at = NULL WHERE id = ?`
  ).run(record.tempProjectId);
  getDb().prepare('UPDATE contract_reviews SET case_id = NULL WHERE temp_project_id = ?').run(record.tempProjectId);

  const retry = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' }, payload
  });
  assert.equal(retry.statusCode, 200, retry.body);
  const retryBody = retry.json() as { caseId: string; alreadyConverted: boolean };
  assert.equal(retryBody.caseId, firstBody.caseId, '恢复重试必须复用已创建的常法容器');
  assert.equal(retryBody.alreadyConverted, false);
  assert.equal(listCases().length, countBefore + 1, '恢复重试不得重复建案');
});

test('D-D4 关联已有案件：已从工作台排除的案件不能作为转正目标', async () => {
  const targetCase = makeCase('已排除的转正目标案件');
  updateCaseProfile(targetCase.profile.caseId, { excluded: true });
  const contract = await makeContract(['本合同为服务合同。', '乙方对任何损失概不负责。', '交货地点为北京。']);
  const record = await submitContractReview({
    fileName: '合成排除目标合同.docx', buffer: contract, role: '甲方', mode: 'full-fix', reviewEngine: 'rules'
  });
  const refused = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({
      mode: 'link_case', caseId: targetCase.profile.caseId, confirm: true,
      artifacts: [{ kind: 'original' }]
    })
  });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.json().code, 'TEMP_PROJECT_CASE_EXCLUDED');
  assert.equal((getDb().prepare('SELECT COUNT(*) AS cnt FROM contract_reviews WHERE temp_project_id = ? AND case_id IS NOT NULL').get(record.tempProjectId) as { cnt: number }).cnt, 0);
});

test('验收回归：CASE_STORAGE_ROOT 经符号链接/目录连接时，合法修订版输出不被误判为逃出临时项目', async () => {
  // macOS /tmp 是 /private/tmp 的符号链接：真实 Python Path.resolve() 返回真实路径，
  // 服务端比较必须同样规范化，否则会在真实验收的默认存储路径上错误拒绝成功产物。
  const realStore = fs.mkdtempSync(path.join(root, 'symlink-store-real-'));
  const linkParent = fs.mkdtempSync(path.join(root, 'symlink-store-parent-'));
  const linkStore = path.join(linkParent, 'linked-storage');
  makeDirLink(realStore, linkStore);
  const previousStorageRoot = runtimeConfig.caseStorageRoot;
  runtimeConfig.caseStorageRoot = linkStore;
  try {
    const contract = await makeContract(['本合同为服务合同。', '乙方对任何损失概不负责。', '交货地点为北京。']);
    const review = await submitContractReview({
      fileName: '符号链接路径合同.docx', buffer: contract, role: '甲方', mode: 'full-fix', reviewEngine: 'rules', tempProjectName: '链接路径临时项目'
    });
    assert.equal(review.status, 'succeeded');
    assert.equal(review.redlineAvailable, true);
    assert.equal(review.cleanAvailable, true);
    assert.equal(review.applied >= 1, true);
    assert.ok(fs.existsSync(path.join(realStore, '.litigation_index', 'temp-projects', review.tempProjectId, 'original', '符号链接路径合同.docx')));
  } finally {
    runtimeConfig.caseStorageRoot = previousStorageRoot;
  }
});

test('R13 转正逐件白名单：仅选第二轮清洁版入案一份，内部 JSON/其他轮次零复制，关联既有案不改分类', async () => {
  const targetCase = createNewCase({
    caseName: 'R13合成既有案件',
    businessCategory: 'non_litigation',
    causeOfAction: '专项非诉'
  });
  const contract = await makeContract(['本合同为服务合同。', '乙方对任何损失概不负责。', '交货地点为北京。']);
  const record = await submitContractReview({
    fileName: 'R13轮次合同.docx', buffer: contract, role: '甲方', mode: 'full-fix', reviewEngine: 'rules', tempProjectName: 'R13多轮转正临时项目'
  });
  const db = getDb();
  const round2Id = `crev_r13round2_${Date.now()}`;
  db.prepare(`
    INSERT INTO contract_reviews
      (id, temp_project_id, case_id, role, review_mode, contract_type, status, error,
       original_file_name, original_sha256, report_path, redline_path, clean_path,
       redline_sha256, clean_sha256, risks_json, skipped_json, report_json, applied, appended, created_at, updated_at)
    SELECT ?, temp_project_id, NULL, role, review_mode, contract_type, 'succeeded', NULL,
       original_file_name, original_sha256, report_path, redline_path, clean_path,
       redline_sha256, clean_sha256, risks_json, skipped_json, report_json, applied, appended, ?, updated_at
    FROM contract_reviews WHERE id = ?
  `).run(round2Id, new Date(Date.now() + 1000).toISOString(), record.id);

  const empty = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({ mode: 'link_case', caseId: targetCase.profile.caseId, confirm: true, artifacts: [] })
  });
  assert.equal(empty.statusCode, 400);
  assert.equal(empty.json().code, 'TEMP_PROJECT_ARTIFACTS_REQUIRED');

  const reportForbidden = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({
      mode: 'link_case', caseId: targetCase.profile.caseId, confirm: true,
      artifacts: [{ kind: 'report', reviewId: round2Id }]
    })
  });
  assert.equal(reportForbidden.statusCode, 400);
  assert.equal(reportForbidden.json().code, 'TEMP_PROJECT_ARTIFACT_KIND_FORBIDDEN');
  assert.equal(fs.existsSync(path.join(targetCase.rootPath, '05_办案工作底稿', '04_合同审查', record.tempProjectId)), false, '被拒绝选择不得预建目标目录');

  const converted = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({
      mode: 'link_case', caseId: targetCase.profile.caseId, confirm: true,
      operationId: 'r13-round2-clean-only',
      artifacts: [{ kind: 'clean', reviewId: round2Id }]
    })
  });
  assert.equal(converted.statusCode, 200, converted.body);
  const body = converted.json() as {
    artifacts: Array<{ kind: string; fileName: string; caseRelPath: string; reviewId?: string }>;
  };
  assert.equal(body.artifacts.length, 1);
  assert.equal(body.artifacts[0].kind, 'clean');
  assert.equal(body.artifacts[0].reviewId, round2Id);
  const dir = path.join(targetCase.rootPath, '05_办案工作底稿', '04_合同审查', record.tempProjectId);
  const files = fs.readdirSync(dir);
  assert.equal(files.length, 1);
  assert.equal(files[0], body.artifacts[0].fileName);
  assert.equal(files.some((name) => name.endsWith('.json')), false);
  assert.equal(files.some((name) => name.includes(record.id)), false, '未选轮次不得复制');
  const afterCase = listCases().find((item) => item.id === targetCase.profile.caseId);
  assert.equal(afterCase?.businessCategory, 'non_litigation', '关联既有案件不得改其原分类');
});

test('N13 转正冻结目标与逐件摘要：中断只列已完成/待补，换乙 409 且乙零写，原号恢复仅一套', async (t) => {
  const targetCase = makeCase('N13合成原目标案件');
  const otherCase = makeCase('N13合成换目标案件');
  const contract = await makeContract(['本合同为服务合同。', '乙方对任何损失概不负责。', '交货地点为北京。']);
  const record = await submitContractReview({
    fileName: 'N13断点恢复合同.docx', buffer: contract, role: '甲方', mode: 'full-fix', reviewEngine: 'rules', tempProjectName: 'N13断点恢复临时项目'
  });
  const operationId = 'n13-resume-operation';
  const artifacts = [{ kind: 'original' as const }, { kind: 'clean' as const, reviewId: record.id }];
  const originalCopy = fs.copyFileSync.bind(fs);
  let copies = 0;
  let failSecond = true;
  t.mock.method(fs, 'copyFileSync', (source: fs.PathLike, destination: fs.PathLike, mode?: number) => {
    if (failSecond || String(destination).includes('R13') || String(destination).includes('N13')) {
      copies += 1;
      if (failSecond && copies === 2) throw Object.assign(new Error('合成第二次复制中断'), { code: 'EIO' });
    }
    originalCopy(source, destination, mode);
  });

  const first = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({
      mode: 'link_case', caseId: targetCase.profile.caseId, confirm: true,
      operationId, artifacts
    })
  });
  assert.equal(first.statusCode, 500, first.body);
  const targetDir = path.join(targetCase.rootPath, '05_办案工作底稿', '04_合同审查', record.tempProjectId);
  assert.equal(fs.readdirSync(targetDir).length, 1, '中断时只保留已完成第一件');

  const detail = await app.inject({ method: 'GET', url: `/api/temp-projects/${record.tempProjectId}` });
  assert.equal(detail.statusCode, 200);
  const detailBody = detail.json() as {
    conversionPlan: { operationId: string; targetCaseId: string; status: string; files: Array<{ status: string }> };
  };
  assert.equal(detailBody.conversionPlan.operationId, operationId);
  assert.equal(detailBody.conversionPlan.targetCaseId, targetCase.profile.caseId);
  assert.deepEqual(detailBody.conversionPlan.files.map((file) => file.status), ['completed', 'pending']);

  // 换乙：即使沿用原操作号也 409，乙零写入。
  const switchTarget = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({
      mode: 'link_case', caseId: otherCase.profile.caseId, confirm: true,
      operationId, artifacts
    })
  });
  assert.equal(switchTarget.statusCode, 409);
  assert.equal(switchTarget.json().code, 'TEMP_PROJECT_CONVERSION_TARGET_LOCKED');
  assert.equal(fs.existsSync(path.join(otherCase.rootPath, '05_办案工作底稿', '04_合同审查', record.tempProjectId)), false, '换目标不得向乙写入');

  // 换逐件计划：409 且不再写入。
  const changedPlan = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({
      mode: 'link_case', caseId: targetCase.profile.caseId, confirm: true,
      operationId, artifacts: [{ kind: 'clean', reviewId: record.id }]
    })
  });
  assert.equal(changedPlan.statusCode, 409);
  assert.equal(changedPlan.json().code, 'TEMP_PROJECT_CONVERSION_PLAN_CHANGED');
  assert.equal(fs.readdirSync(targetDir).length, 1);

  // 原号原计划恢复：只补缺失件，不重拷已完成件。
  failSecond = false;
  const copiesBeforeResume = copies;
  const resumed = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({
      mode: 'link_case', caseId: targetCase.profile.caseId, confirm: true,
      operationId, artifacts
    })
  });
  assert.equal(resumed.statusCode, 200, resumed.body);
  assert.equal(copies - copiesBeforeResume, 1, '只补缺失的第二件，不重拷第一件');
  assert.equal(fs.readdirSync(targetDir).length, 2);

  const retry = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({
      mode: 'link_case', caseId: targetCase.profile.caseId, confirm: true,
      operationId, artifacts
    })
  });
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.json().alreadyConverted, true);
  assert.equal(fs.readdirSync(targetDir).length, 2, '重试只保留一套');
});

test('N13 转正前全批复核：同名异内容整批停止零新写入；源摘要变化标待核实并停止', async (t) => {
  const targetCase = makeCase('N13同名异内容目标');
  const contract = await makeContract(['本合同为服务合同。', '乙方对任何损失概不负责。', '交货地点为北京。']);
  const record = await submitContractReview({
    fileName: 'N13冲突合同.docx', buffer: contract, role: '甲方', mode: 'full-fix', reviewEngine: 'rules', tempProjectName: 'N13冲突临时项目'
  });
  const targetDir = path.join(targetCase.rootPath, '05_办案工作底稿', '04_合同审查', record.tempProjectId);
  fs.mkdirSync(targetDir, { recursive: true });
  const conflictingName = '原件_N13冲突合同.docx';
  fs.writeFileSync(path.join(targetDir, conflictingName), 'already different content', 'utf-8');
  const conflict = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({
      mode: 'link_case', caseId: targetCase.profile.caseId, confirm: true,
      operationId: 'n13-conflict', artifacts: [{ kind: 'original' }, { kind: 'clean', reviewId: record.id }]
    })
  });
  assert.equal(conflict.statusCode, 409, conflict.body);
  assert.equal(conflict.json().code, 'CONTRACT_CONVERT_CONFLICT');
  assert.equal(fs.readdirSync(targetDir).length, 1, '预检冲突时其他缺失件不得被写入');
  assert.equal(conflict.json().conversionPlan.files.some((file: { status: string }) => file.status === 'unverified'), true);

  // 源摘要变化：先制造中断，再修改临时项目源文件，恢复时 409 且标待核实。
  const target2 = makeCase('N13源变化目标');
  const record2 = await submitContractReview({
    fileName: 'N13源变化合同.docx', buffer: contract, role: '甲方', mode: 'full-fix', reviewEngine: 'rules', tempProjectName: 'N13源变化临时项目'
  });
  const originalCopy = fs.copyFileSync.bind(fs);
  let copies = 0;
  let failSecond = true;
  t.mock.method(fs, 'copyFileSync', (source: fs.PathLike, destination: fs.PathLike, mode?: number) => {
    copies += 1;
    if (failSecond && copies === 2) throw Object.assign(new Error('合成中断'), { code: 'EIO' });
    originalCopy(source, destination, mode);
  });
  const first = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record2.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({
      mode: 'link_case', caseId: target2.profile.caseId, confirm: true,
      operationId: 'n13-source-change', artifacts: [{ kind: 'original' }, { kind: 'clean', reviewId: record2.id }]
    })
  });
  assert.equal(first.statusCode, 500, first.body);
  const tempRow = getDb().prepare('SELECT original_file_path FROM temp_projects WHERE id = ?').get(record2.tempProjectId) as { original_file_path: string };
  fs.writeFileSync(tempRow.original_file_path, Buffer.concat([fs.readFileSync(tempRow.original_file_path), Buffer.from('changed')]));
  failSecond = false;
  const sourceChanged = await app.inject({
    method: 'POST', url: `/api/temp-projects/${record2.tempProjectId}/convert`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({
      mode: 'link_case', caseId: target2.profile.caseId, confirm: true,
      operationId: 'n13-source-change', artifacts: [{ kind: 'original' }, { kind: 'clean', reviewId: record2.id }]
    })
  });
  assert.equal(sourceChanged.statusCode, 409, sourceChanged.body);
  assert.equal(sourceChanged.json().code, 'CONTRACT_ARTIFACT_CHANGED');
  const target2Dir = path.join(target2.rootPath, '05_办案工作底稿', '04_合同审查', record2.tempProjectId);
  assert.equal(fs.readdirSync(target2Dir).length, 1, '源变化后不得补写第二件');
  assert.equal(sourceChanged.json().conversionPlan.files.some((file: { status: string }) => file.status === 'unverified'), true);
});
