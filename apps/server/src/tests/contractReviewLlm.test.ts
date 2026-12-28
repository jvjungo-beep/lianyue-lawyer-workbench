import test, { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { unzipSync, strFromU8 } from 'fflate';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-contract-review-llm-')));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-contract-review-llm-private-')));

const { createApp } = await import('../index.js');
const { closeDb, getDb } = await import('../db.js');
const { closeAllCaseWatchers, createNewCase } = await import('../caseManager.js');
const { ContractReviewError, assertContractOutputInsideProject, submitContractReview } = await import('../modules/contractReview/contractReviewService.js');
const { __setContractReviewCompletionForTests, buildContractReviewPrompt } = await import('../modules/contractReview/llmReviewer.js');
type ReviewChatMessage = import('../modules/contractReview/llmReviewer.js').ReviewChatMessage;

const app = await createApp();
const UI_HEADERS = { 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1' };

after(async () => {
  __setContractReviewCompletionForTests(undefined);
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(root);
  if (process.env.KINGLEX_DATA_ROOT) await removeTempDir(process.env.KINGLEX_DATA_ROOT);
});

afterEach(() => { __setContractReviewCompletionForTests(undefined); });

const LINES = [
  '设备买卖合同',
  '甲方（出卖人）：测试卖方甲',
  '乙方（买受人）：测试买方乙',
  '第一条 标的与价款',
  '乙方向甲方购买TEST-MODEL-01设备一台，合同总价款为人民币12,000元。',
  '第二条 交付',
  '甲方应于2026年12月22日交付设备。',
  '第三条 付款',
  '乙方应在收货后及时付款。',
  '第四条 违约责任',
  '任何一方违约的，应承担违约责任。',
  '第五条 争议解决',
  '因本合同发生争议，由合同签订地人民法院管辖。',
  '甲方（签字）：测试卖方甲',
  '乙方（签字）：测试买方乙',
  '签订日期：2026年12月22日'
];
const BID = (text: string) => `body/${LINES.indexOf(text)}`;

async function makeContract(lines: string[] = LINES): Promise<Buffer> {
  const document = new Document({ sections: [{ children: lines.map((line) => new Paragraph(line)) }] });
  return Buffer.from(await Packer.toBuffer(document));
}

function baseDraft(): Record<string, unknown> {
  const p = LINES;
  const b = (i: number) => BID(LINES[i]);
  return {
    applicability: {
      proposed_scale: 'standard',
      basis: '一次性设备买卖，正文15块、无表格；付款与违约责任有可执行修订，按标准审查。',
      characteristics: ['正文15块', '一次性设备买卖', '无表格、无附件', '存在可执行修订']
    },
    contract_understanding: {
      contract_type: '买卖合同（二手设备买卖）',
      type_reasoning: '一方转移设备所有权，另一方支付价款，属于买卖合同；不能仅凭文件名称判断，名实相符。',
      our_role: '乙方',
      parties: [{ name: '测试卖方甲', capacity: '出卖人/甲方' }, { name: '测试买方乙', capacity: '买受人/乙方' }],
      subject_matter: 'TEST-MODEL-01设备一台，价款人民币12,000元。',
      summary: '测试买方乙向测试卖方甲购买一台设备，我方为买受人。',
      transaction_purpose: '推断为取得一台设备用于经营使用；真实用途未提供，待确认。',
      review_purpose: 'actual_transaction',
      quality_profile: 'commercial',
      depth_reasoning: '为签署做标准审查；乙方付款期限、质量标准与违约责任需重点补实，交易地位与可改幅度未提供。',
      classification: [
        { axis: 'typicality', assessment: '典型设备买卖，名实相符。' },
        { axis: 'reciprocity', assessment: '双务，甲方交付、乙方付款。' },
        { axis: 'onerousness', assessment: '有偿，价款交换设备。' },
        { axis: 'continuity', assessment: '一次性交易，交付日明确但期限未约定。' },
        { axis: 'formality', assessment: '非要式书面；是否需审批登记待核实。' },
        { axis: 'standard_terms', assessment: '简易文本，是否格式条款待确认。' },
        { axis: 'accessory', assessment: '主合同，无担保等从合同。' },
        { axis: 'negotiated', assessment: '固定文本含“及时”等留白，手填处需核对。' }
      ],
      four_functions: [
        { module: '交易主体', block_ids: [b(1), b(2)], assessment: '有甲乙方称谓名称，缺证件、住所、授权与送达地址。', gaps: ['主体资格/授权/送达地址未提供'] },
        { module: '交易内容', block_ids: [b(4)], assessment: '有型号、数量、总价，缺质量标准、成色与验收依据。', gaps: ['质量标准与验收依据缺失'] },
        { module: '交易方式', block_ids: [b(6), b(8)], assessment: '有交付日和付款，但付款仅写“及时”，验收/开票/风险转移/通知缺失。', gaps: ['付款期限不明确', '验收与风险转移缺失'] },
        { module: '问题处理', block_ids: [b(10), b(12)], assessment: '有违约责任和法院管辖一般约定，缺计算方式、保密、解除与通知。', gaps: ['违约责任不可计算', '解除与通知缺失'] }
      ],
      performance_chain: [
        { step: '签约/生效', actor: '甲乙双方', timing: '2026-12-22', action: '签署合同', standard_or_deliverable: '签字盖章文本', evidence: '合同原件', failure_handling: '未约定生效条件与授权文件', block_ids: [b(14), b(15)] },
        { step: '交付', actor: '甲方', timing: '2026-12-22', action: '交付设备', standard_or_deliverable: '成色/质量标准缺失', evidence: '无签收单/验收单约定', failure_handling: '逾期责任不可计算', block_ids: [b(6)] },
        { step: '验收', actor: '乙方', timing: '未约定', action: '检验设备', standard_or_deliverable: '验收标准与程序未约定', evidence: '未约定验收记录', failure_handling: '未约定视为验收或异议期', block_ids: [] },
        { step: '付款', actor: '乙方', timing: '收货后“及时”', action: '支付价款12,000元', standard_or_deliverable: '一次性支付', evidence: '无发票/付款凭证安排', failure_handling: '逾期付款责任不明', block_ids: [b(8)] }
      ],
      key_timeline: ['交付日与签订日均为2026-12-22；付款“及时”无起止点。'],
      key_amount_chain: ['总价人民币12,000元，数量一台；含税/发票及违约金基数未约定。'],
      files_and_precedence: ['仅见正文，无附件、报价单或验收标准。'],
      cross_references: ['付款条款未与验收标准衔接；违约责任未对应具体义务。'],
      preliminary_red_flags: ['付款期限“及时”；无验收标准；无保密。']
    },
    findings: [
      { id: 'F1', priority: 'orange', category: '付款义务可操作性', title: '付款时间仅写“及时”，履行期限不明确',
        module: '交易方式', issue_nature: 'clarity', opinion_type: 'suggest', lenses: ['reality_vs_ideal', 'clause_vs_clause'],
        block_ids: [b(8)], quote: p[8], related_quotes: [],
        analysis: '“及时”没有可计算的起算点，乙方无法确定何时付款，甲方也可能据此主张逾期。',
        agreed_consequence: '付款期限约定不明，需依补充协议或交易习惯确定，易生争议。',
        statutory_analysis: '期限约定不明不等于无须付款，可能依法律关于履行期限确定和逾期责任的规则处理；待律师核验。',
        legal_basis_candidates: ['《中华人民共和国民法典》关于履行期限及买受人付款义务的条文（具体条号待核验）'],
        recommendation: '将付款期限写成明确的工作日及计算起点，并与交付验收衔接。',
        options: { primary: '验收合格后3个工作日内一次性支付全款。', fallback: '以交付签收为付款起算，质量异议另设期限。', bottom_line: '若坚持“及时”，履约中书面催告并固定到期日证据。' },
        action: 'replace' },
      { id: 'F2', priority: 'orange', category: '违约责任可操作性', title: '违约责任无计算方式',
        module: '问题处理', issue_nature: 'clarity', opinion_type: 'warn', lenses: ['reality_vs_ideal', 'clause_vs_clause', 'agreed_vs_statutory'],
        block_ids: [b(10)], quote: p[10], related_quotes: [{ block_id: b(8), quote: p[8] }],
        analysis: '仅写承担违约责任，没有违约金基数、比例、起算日与上限，无法直接计算。',
        agreed_consequence: '难以依约主张具体违约金数额。',
        statutory_analysis: '未约定违约金不当然等于没有责任，守约方仍可能依法主张继续履行、赔偿损失等；待律师判断。',
        legal_basis_candidates: ['《中华人民共和国民法典》关于违约责任与损失赔偿的条文（候选，待核验）'],
        recommendation: '分别约定甲方逾期交付和乙方逾期付款的计算方式、起算日及上限。',
        options: { primary: '分别约定逾期交付/付款日违约金、基数与上限。', fallback: '至少约定按未履行部分价款日比例计算并封顶。', bottom_line: '若拒绝违约金，保留主张实际损失并在履约中累计证据。' },
        action: 'replace' },
      { id: 'F3', priority: 'yellow', category: '缺失条款', title: '未约定保密义务',
        module: '问题处理', issue_nature: 'structure', opinion_type: 'suggest', lenses: ['reality_vs_ideal'],
        block_ids: [], quote: '', related_quotes: [],
        analysis: '设备交易中可能交接受图纸、参数等经营信息，合同没有保密范围和期限。',
        agreed_consequence: '不存在约定保密义务。',
        statutory_analysis: '是否可依反不正当竞争或商业秘密规则获得保护取决于法定要件，不能以未约定否定可能的法定保护；待律师核验。',
        legal_basis_candidates: ['《中华人民共和国反不正当竞争法》关于商业秘密的条文（候选，待核验）'],
        recommendation: '补充保密信息范围、期限及法定例外。',
        options: { primary: '增加保密范围、期限、例外与返还删除义务。', fallback: '至少约定不得披露技术资料与参数。', bottom_line: '交付前控制涉密资料并保留披露记录。' },
        action: 'append' },
      { id: 'F4', priority: 'blue', category: '争议解决', title: '合同签订地管辖可能增加异地应诉成本',
        module: '问题处理', issue_nature: 'imbalance', opinion_type: 'remind', lenses: ['reality_vs_ideal', 'agreed_vs_statutory'],
        block_ids: [b(12)], quote: p[12], related_quotes: [],
        analysis: '签订地未必等同我方所在地，乙方作为原告时可能增加成本。',
        agreed_consequence: '如约定有效，可能由签订地法院管辖。',
        statutory_analysis: '协议管辖需符合法定连接点与形式要求，是否有效待律师核验。',
        legal_basis_candidates: ['《中华人民共和国民事诉讼法》关于协议管辖的条文（候选，待核验）'],
        recommendation: '不写回原因：是否变更管辖属于谈判与商业取舍，需当事人决定；结合谈判地位评估是否协商改为被告住所地或乙方所在地法院。',
        options: { primary: '改为被告住所地或乙方所在地有实际联系的法院。', fallback: '保留条款但核实签订地及管辖有效性。', bottom_line: '无法修改则评估异地诉讼成本后决定接受或放弃。' },
        action: 'advice_only' }
    ],
    edits: [
      { finding_id: 'F1', action: 'replace', block_id: b(8), target_quote: p[8],
        revised: '乙方应于设备验收合格后3个工作日内一次性支付全部价款人民币12,000元。', reason: '把“及时”换成可计算的起算日与期限。' },
      { finding_id: 'F2', action: 'replace', block_id: b(10), target_quote: p[10],
        revised: '甲方逾期交付的，每逾期一日按合同总价款的0.05%向乙方支付违约金，累计不超过合同总价款的10%；乙方逾期付款的，按未付款项每日0.05%支付违约金，累计不超过未付款项的10%。',
        reason: '把责任方式、基数、起算日与上限写清。' },
      { finding_id: 'F3', action: 'append', revised: '双方对履约中知悉的对方商业秘密承担保密义务，保密期限至合同终止后三年。',
        anchor_hint: '可放在争议解决条款之后', reason: '补充必要的保密安排。' }
    ],
    self_review: {
      counterparty_perspective: '甲方可能利用“及时”主张乙方逾期，并以型号一致但质量不符抗辩。',
      adjudicator_perspective: '仅凭现有文本，付款期限、违约金基数与质量标准难以认定，需补充证据。',
      executor_perspective: '新财务不知道何时付款，新仓管不知道验收标准，流程需固定验收单。',
      consistency_check: '称谓、日期一致；修订后付款衔接验收、违约金基数明确，保密条款与争议解决不冲突。'
    },
    questions: [
      { id: 'Q1', related_finding_ids: ['F1'], issue: '验收标准与付款期限的商业参数不明确',
        ask: '请确认设备成色、质量等级、验收检测方式及期望的付款期限。', why_it_matters: '这些事实决定付款与验收条款如何写具体，不能由模型虚构。' }
    ],
    assumptions: ['假设合同价款为含税总价。'],
    not_reviewed: ['甲方实际履约能力与设备现状未核实。'],
    recommended_next_step: 'negotiate',
    overall_conclusion: '合同为二手设备买卖，乙方付款期限、违约责任和质量标准存在主要风险；建议先确认成色与验收参数，再就付款、违约与保密协商修订后签署。'
  };
}

function multipart(fields: Record<string, string>, file: Buffer): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----HarnessContractLlmBoundary${Date.now()}`;
  const chunks: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf-8'));
  }
  chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="model-review.docx"\r\nContent-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document\r\n\r\n`, 'utf-8'));
  chunks.push(file);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8'));
  return { payload: Buffer.concat(chunks), headers: { ...UI_HEADERS, 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

const draftText = (draft: unknown) => JSON.stringify(draft);
const tempCount = () => Number((getDb().prepare('SELECT COUNT(*) AS cnt FROM temp_projects').get() as { cnt: number }).cnt);

test('LLM 主审默认路径：HTTP 上传由模型按技能协议产出结构化意见，通过校验后生成真实修订并回读', async () => {
  const draft = baseDraft();
  const calls: ReviewChatMessage[][] = [];
  __setContractReviewCompletionForTests(async (messages) => { calls.push(messages.map((m) => ({ ...m }))); return '```json\n' + draftText(draft) + '\n```'; });
  const before = tempCount();
  const body = multipart({ role: '乙方', mode: 'full-fix', tempProjectName: 'LLM主审合成测试（临时）', clientName: '测试客户' }, await makeContract());
  const response = await app.inject({ method: 'POST', url: '/api/contract-reviews', headers: body.headers, payload: body.payload });
  assert.equal(response.statusCode, 201, response.body);
  const review = response.json().review as Record<string, unknown>;
  assert.equal(review.reviewEngine, 'llm');
  assert.match(String(review.reviewerLabel), /测试模型桩/);
  assert.equal(review.status, 'succeeded');
  assert.equal(review.applied, 2);
  assert.equal(review.appended, 1);
  assert.equal(review.redlineAvailable, true);
  assert.equal(review.cleanAvailable, true);
  assert.deepEqual(review.skipped, []);
  assert.equal(tempCount(), before + 1);
  const risks = review.risks as Array<Record<string, unknown>>;
  assert.equal(risks.length, 4);
  assert.equal(risks[0].title, '付款时间仅写“及时”，履行期限不明确');
  assert.equal(risks[0].action, 'replace');
  assert.equal(risks[0].origin, 'llm');
  assert.equal(risks[0].priority, 'orange');
  assert.equal(risks[0].module, '交易方式');
  assert.equal(risks[0].issueNature, 'clarity');
  assert.equal(risks[0].opinionType, 'suggest');
  assert.equal((risks[0].options as Record<string, unknown>).primary, '验收合格后3个工作日内一次性支付全款。');
  assert.equal(risks[3].action, 'advice_only');
  assert.equal(risks[3].priority, 'blue');
  assert.equal(review.recommendedNextStep, 'negotiate');
  assert.equal(review.reviewScale, 'auto');
  assert.equal(review.effectiveScale, 'standard');
  assert.equal(calls.length, 1, '合法模型输出一次通过，不需要重试');
  assert.equal(calls[0][0].role, 'system');
  assert.match(calls[0][0].content, /读懂交易/);
  assert.match(calls[0][0].content, /三种换位自我复核/);
  assert.match(calls[0][0].content, /四大功能/);
  assert.match(calls[0][0].content, /三比对/);
  assert.match(calls[0][0].content, /假设—处置/);
  assert.match(calls[0][0].content, /A 争取/);
  assert.match(calls[0][1].content, /role（审查立场）：乙方/);
  assert.ok(calls[0][1].content.includes(LINES[8]), '模型必须看到真实正文块，而不是规则命中摘要');

  const reviewId = String(review.id);
  const redlineDownload = await app.inject({ method: 'GET', url: `/api/contract-reviews/${reviewId}/download?kind=redline` });
  assert.equal(redlineDownload.statusCode, 200);
  const redEntries = unzipSync(new Uint8Array(redlineDownload.rawPayload));
  const redXml = strFromU8(redEntries['word/document.xml']);
  assert.match(redXml, /<w:ins(?:\s|>)/);
  assert.match(redXml, /<w:del(?:\s|>)/);
  const comments = strFromU8(redEntries['word/comments.xml']);
  assert.equal((comments.match(/<w:comment(?:\s|>)/g) || []).length, 3);
  assert.match(comments, /LLM审查建议/);
  assert.match(comments, /模型审查建议稿/);
  assert.match(comments, /独立《审查底稿》/);
  assert.match(comments, /不写入合同正文/);
  assert.doesNotMatch(comments, /以引擎规则为底稿/);
  assert.doesNotMatch(comments, /民法典/, '内部法条分析不得复制进合同修订版批注');
  assert.doesNotMatch(comments, /A 争取|B 可谈|C 底线/, 'A/B/C 方案属于内部报告，不进入 DOCX 批注');
  const cleanDownload = await app.inject({ method: 'GET', url: `/api/contract-reviews/${reviewId}/download?kind=clean` });
  assert.equal(cleanDownload.statusCode, 200);
  const cleanEntries = unzipSync(new Uint8Array(cleanDownload.rawPayload));
  assert.equal(cleanEntries['word/comments.xml'], undefined);
  const cleanXml = strFromU8(cleanEntries['word/document.xml']);
  assert.doesNotMatch(cleanXml, /<w:ins(?:\s|>)|<w:del(?:\s|>)/);
  assert.ok(cleanXml.includes('验收合格后3个工作日内一次性支付'));
  assert.ok(cleanXml.indexOf('保密期限至合同终止后三年') < cleanXml.indexOf('甲方（签字）'), '新增条款必须在签名前');
  for (const leaked of ['民法典', '橙色', 'A 争取', 'B 可谈', 'C 底线', '交易目的', '待律师核验', '审查底稿']) {
    assert.equal(cleanXml.includes(leaked), false, `清洁版合同正文不得含内部审查分析：${leaked}`);
  }
  assert.equal(/<w:ins(?:\s|>)/.test(redXml) && /<w:del(?:\s|>)/.test(redXml), true);
  for (const leaked of ['民法典', '橙色/高', 'A 争取', '交易目的：', '审查意见：']) {
    assert.equal(redXml.includes(leaked), false, `修订版合同正文不得含内部审查分析：${leaked}`);
  }

  const reportDownload = await app.inject({ method: 'GET', url: `/api/contract-reviews/${reviewId}/download?kind=report` });
  assert.equal(reportDownload.statusCode, 200);
  const report = reportDownload.json() as { data: Record<string, unknown> };
  assert.equal(report.data.review_engine, 'llm');
  assert.equal(report.data.risk_score, undefined, 'LLM 主审底稿不输出机械风险分数');
  assert.equal((report.data.findings as unknown[]).length, 4);
  assert.equal((report.data.questions as unknown[]).length, 1);
  assert.equal((report.data.contract_understanding as Record<string, unknown>).contract_type, '买卖合同（二手设备买卖）');
  assert.equal((report.data.contract_understanding as Record<string, unknown>).quality_profile, 'commercial');
  assert.equal((report.data.contract_understanding as Record<string, unknown>).classification instanceof Array, true);
  assert.equal(((report.data.contract_understanding as Record<string, unknown>).classification as unknown[]).length, 8);
  assert.equal(((report.data.contract_understanding as Record<string, unknown>).four_functions as unknown[]).length, 4);
  assert.equal(((report.data.contract_understanding as Record<string, unknown>).performance_chain as unknown[]).length, 4);
  assert.equal(report.data.recommended_next_step, 'negotiate');
  assert.equal(Object.keys(report.data.self_review as Record<string, unknown>).length, 4);
  assert.match(String(report.data.disclaimer), /不是已核验的法律意见/);
  const reportDataResponse = await app.inject({ method: 'GET', url: `/api/contract-reviews/${reviewId}/report-data` });
  assert.equal(reportDataResponse.statusCode, 200);
  const reportData = reportDataResponse.json() as { data: Record<string, unknown>; sha256: string };
  assert.equal(reportData.data.review_engine, 'llm');
  assert.equal(reportData.data.contract_type, '买卖合同（二手设备买卖）');
  assert.equal(reportData.sha256, reportDownload.headers['x-contract-artifact-sha256']);
  const mdDownload = await app.inject({ method: 'GET', url: `/api/contract-reviews/${reviewId}/download?kind=report_md` });
  assert.equal(mdDownload.statusCode, 200);
  assert.match(String(mdDownload.headers['content-type']), /text\/markdown/);
  assert.match(String(mdDownload.headers['content-disposition']), /filename\*=UTF-8/);
  assert.match(mdDownload.body, /合同审查意见底稿/);
  assert.match(mdDownload.body, /八轴定性/);
  assert.match(mdDownload.body, /不写入合同正文/);
  assert.match(mdDownload.body, /不是最终法律意见/);
  assert.equal(review.reportMarkdownAvailable, true);
});

test('LLM 输出未通过证据校验时把具体错误反馈给模型并允许修正；不静默跳过', async () => {
  const invalid = baseDraft();
  ((invalid.findings as Array<Record<string, unknown>>)[0]).quote = '乙方应在收货后立即付款。';
  const valid = baseDraft();
  const calls: ReviewChatMessage[][] = [];
  __setContractReviewCompletionForTests(async (messages) => {
    calls.push(messages.map((m) => ({ ...m })));
    return calls.length === 1 ? draftText(invalid) : draftText(valid);
  });
  const record = await submitContractReview({ fileName: 'feedback.docx', buffer: await makeContract(), role: '乙方', mode: 'full-fix' });
  assert.equal(record.status, 'succeeded');
  assert.equal(record.reviewEngine, 'llm');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].length, calls[0].length + 2);
  assert.equal(calls[1][calls[0].length].role, 'assistant');
  const feedback = calls[1][calls[0].length + 1];
  assert.equal(feedback.role, 'user');
  assert.match(feedback.content, /未通过合同审查技能的确定性校验/);
  assert.match(feedback.content, /不是 block_ids 所指原文的逐字摘录/);
  assert.equal(record.applied, 2);
  assert.equal(record.appended, 1);
});

test('模型持续输出不可验证内容：有限重试后明确失败，不发布部分修订也不伪装成功', async () => {
  const invalid = baseDraft();
  ((invalid.findings as Array<Record<string, unknown>>)[0]).quote = '完全编造的引文。';
  let calls = 0;
  __setContractReviewCompletionForTests(async () => { calls += 1; return draftText(invalid); });
  const before = tempCount();
  const failure = await submitContractReview({ fileName: 'invalid.docx', buffer: await makeContract(), role: '乙方', mode: 'full-fix' }).then(() => null, (error) => error);
  assert.ok(failure instanceof ContractReviewError);
  assert.equal(failure.statusCode, 422);
  assert.equal(failure.code, 'CONTRACT_LLM_OUTPUT_INVALID');
  assert.equal(calls, 3);
  assert.equal(tempCount(), before + 1, '登记了失败的临时审查记录供审计');
  const row = getDb().prepare('SELECT status, error, redline_path, clean_path FROM contract_reviews WHERE id = ?').get(failure.reviewId!) as Record<string, unknown>;
  assert.equal(row.status, 'failed');
  assert.match(String(row.error), /仍未通过技能校验/);
  assert.equal(row.redline_path, '');
  assert.equal(row.clean_path, '');
});

test('写回失败优先显示技能原因，历史与接口均不携带进程命令和路径', async () => {
  let calls = 0;
  __setContractReviewCompletionForTests(async () => { calls++; return draftText(baseDraft()); });
  const children = LINES.map(line => new Paragraph(line));
  children[13] = new Paragraph({ children: [
    new TextRun('应留存收货凭证。甲方（盖章）：'), new TextRun({ text: '乙方（盖章）：', break: 1 })
  ] });
  const file = await Packer.toBuffer(new Document({ sections: [{ children }] }));
  const body = multipart({ role: '乙方', mode: 'full-fix' }, file);
  const response = await app.inject({ method: 'POST', url: '/api/contract-reviews', ...body });
  assert.equal(response.statusCode, 500, response.body);
  assert.equal(calls, 1);
  const { code, error, review } = response.json();
  assert.equal(code, 'CONTRACT_LLM_TOOL_FAILED');
  assert.match(error, /签名段落含复杂格式，不能安全拆分/);
  assert.doesNotMatch(error, /Command failed|--draft|--emit-docx|llm_review\.py/);
  assert.ok(!error.includes(root));
  const history = await app.inject({ method: 'GET', url: '/api/contract-reviews/' + review.id });
  assert.equal(history.json().review.status, 'failed');
  assert.equal(history.json().review.error, error);
});

test('损坏合同的文件名包含双连字符时仍显示包错误，并隐藏路径', async () => {
  __setContractReviewCompletionForTests(async () => assert.fail('损坏包不应调用模型'));
  for (const fileName of ['agreement-v2.docx', 'agreement--v2.docx']) {
    const failure = await submitContractReview({
      fileName, buffer: Buffer.from('not-docx'), role: '乙方', mode: 'full-fix'
    }).then(() => null, (error) => error);
    assert.ok(failure instanceof ContractReviewError);
    assert.equal(failure.statusCode, 500);
    assert.equal(failure.code, 'CONTRACT_LLM_TOOL_FAILED');
    assert.match(failure.message, /Package not found/);
    assert.doesNotMatch(failure.message, /agreement|llm_review\.py|--file/);
    assert.ok(!failure.message.includes(root));
    const history = await app.inject({ method: 'GET', url: '/api/contract-reviews/' + failure.reviewId });
    assert.equal(history.json().review.error, failure.message);
  }
});

test('仅追加条款是有效真实修订：有 w:ins 与批注即可，不强迫 w:del', async () => {
  const draft = baseDraft();
  draft.findings = (draft.findings as Array<Record<string, unknown>>).filter((f) => f.id === 'F3');
  draft.edits = (draft.edits as Array<Record<string, unknown>>).filter((e) => e.finding_id === 'F3');
  draft.questions = [];
  __setContractReviewCompletionForTests(async () => draftText(draft));
  const record = await submitContractReview({ fileName: 'append-only.docx', buffer: await makeContract(), role: '乙方', mode: 'full-fix' });
  assert.equal(record.status, 'succeeded');
  assert.equal(record.applied, 0);
  assert.equal(record.appended, 1);
  assert.equal(record.redlineAvailable, true);
  assert.equal(record.cleanAvailable, true);
  assert.deepEqual(record.skipped, []);
  const redline = await app.inject({ method: 'GET', url: `/api/contract-reviews/${record.id}/download?kind=redline` });
  const entries = unzipSync(new Uint8Array(redline.rawPayload));
  const xml = strFromU8(entries['word/document.xml']);
  assert.match(xml, /<w:ins(?:\s|>)/);
  assert.doesNotMatch(xml, /<w:del(?:\s|>)/);
  assert.ok(strFromU8(entries['word/comments.xml']).includes('LLM审查建议'));
});

test('delete 动作：真实 w:del 删除整句、批注为已删除，清洁版不再含该句且不要求 w:ins', async () => {
  const draft = baseDraft();
  draft.findings = (draft.findings as Array<Record<string, unknown>>).filter((f) => f.id === 'F2');
  (draft.findings as Array<Record<string, unknown>>)[0].action = 'delete';
  draft.edits = [{ finding_id: 'F2', action: 'delete', block_id: BID(LINES[10]), target_quote: LINES[10], reason: '删除异常违约责任测试句。' }];
  draft.questions = [];
  __setContractReviewCompletionForTests(async () => draftText(draft));
  const record = await submitContractReview({ fileName: 'delete-action.docx', buffer: await makeContract(), role: '乙方', mode: 'full-fix' });
  assert.equal(record.status, 'succeeded');
  assert.equal(record.applied, 1);
  assert.equal(record.appended, 0);
  assert.equal(record.redlineAvailable, true);
  assert.deepEqual(record.skipped, []);
  const redline = await app.inject({ method: 'GET', url: `/api/contract-reviews/${record.id}/download?kind=redline` });
  const entries = unzipSync(new Uint8Array(redline.rawPayload));
  const xml = strFromU8(entries['word/document.xml']);
  assert.match(xml, /<w:del(?:\s|>)/);
  assert.doesNotMatch(xml, /<w:ins(?:\s|>)/);
  assert.ok(strFromU8(entries['word/comments.xml']).includes('已删除该句段'));
  const clean = await app.inject({ method: 'GET', url: `/api/contract-reviews/${record.id}/download?kind=clean` });
  const cleanXml = strFromU8(unzipSync(new Uint8Array(clean.rawPayload))['word/document.xml']);
  assert.ok(!cleanXml.includes(LINES[10]));
});

test('模型结论为仅提示/无需修改：成功交付审查底稿，不伪造修订版或清洁版', async () => {
  const draft = baseDraft();
  draft.findings = (draft.findings as Array<Record<string, unknown>>).filter((f) => f.id === 'F4');
  draft.edits = [];
  draft.questions = [];
  __setContractReviewCompletionForTests(async () => draftText(draft));
  const record = await submitContractReview({ fileName: 'advice-only.docx', buffer: await makeContract(), role: '乙方', mode: 'full-fix', tempProjectName: '仅意见合成测试' });
  assert.equal(record.status, 'succeeded');
  assert.equal(record.reviewEngine, 'llm');
  assert.equal(record.applied, 0);
  assert.equal(record.appended, 0);
  assert.equal(record.redlineAvailable, false);
  assert.equal(record.cleanAvailable, false);
  assert.equal(record.reportAvailable, true);
  assert.deepEqual(record.skipped, []);
  assert.equal(record.risks.length, 1);
  assert.equal(record.risks[0].action, 'advice_only');
  const report = await app.inject({ method: 'GET', url: `/api/contract-reviews/${record.id}/download?kind=report` });
  assert.equal(report.statusCode, 200);
  const data = report.json().data as Record<string, unknown>;
  assert.equal(data.outcome, 'no_revisions');
  assert.equal(data.emitted, undefined);
  const missingRedline = await app.inject({ method: 'GET', url: `/api/contract-reviews/${record.id}/download?kind=redline` });
  assert.equal(missingRedline.statusCode, 404);
  const row = getDb().prepare('SELECT temp_root_path FROM temp_projects WHERE id = ?').get(record.tempProjectId) as { temp_root_path: string };
  const docs = fs.readdirSync(path.join(row.temp_root_path, 'reviews', record.id)).filter((name) => name.endsWith('.docx'));
  assert.deepEqual(docs, [], '无修订结论时不得生成任何 DOCX');
});

test('模型通道不可用或无效引擎：明确拒绝且不创建临时项目，不退回关键词规则宣称完成', async () => {
  __setContractReviewCompletionForTests(null);
  const before = tempCount();
  const unavailable = await submitContractReview({ fileName: 'no-model.docx', buffer: await makeContract(), role: '甲方', mode: 'full-fix' }).then(() => null, (error) => error);
  assert.ok(unavailable instanceof ContractReviewError);
  assert.equal(unavailable.statusCode, 503);
  assert.equal(unavailable.code, 'CONTRACT_LLM_UNAVAILABLE');
  assert.equal(tempCount(), before);
  const badFormatWhileUnavailable = await submitContractReview({
    fileName: 'not-a-contract.txt', buffer: Buffer.from('not a docx'), role: '甲方', mode: 'full-fix'
  }).then(() => null, (error) => error);
  assert.ok(badFormatWhileUnavailable instanceof ContractReviewError);
  assert.equal(badFormatWhileUnavailable.statusCode, 400);
  assert.equal(badFormatWhileUnavailable.code, 'CONTRACT_FORMAT_INVALID');
  assert.equal(tempCount(), before, 'G-01 输入校验先于 G-02 模型预检：格式错误报 400，不报模型不可用 503，也不建记录');
  const invalidScale = await submitContractReview({
    fileName: 'invalid-scale.docx', buffer: await makeContract(), role: '甲方', mode: 'full-fix', reviewScale: 'extreme' as never
  }).then(() => null, (error) => error);
  assert.ok(invalidScale instanceof ContractReviewError);
  assert.equal(invalidScale.statusCode, 400);
  assert.equal(invalidScale.code, 'CONTRACT_REVIEW_SCALE_INVALID');
  assert.equal(tempCount(), before);
  __setContractReviewCompletionForTests(undefined);
  const invalidEngine = await submitContractReview({ fileName: 'bad-engine.docx', buffer: await makeContract(), role: '甲方', mode: 'full-fix', reviewEngine: 'auto' as never }).then(() => null, (error) => error);
  assert.ok(invalidEngine instanceof ContractReviewError);
  assert.equal(invalidEngine.statusCode, 400);
  assert.equal(invalidEngine.code, 'CONTRACT_REVIEW_ENGINE_INVALID');
  assert.equal(tempCount(), before);
});

test('显式 rules 仅作为旧辅助路径仍可运行；报告与记录标注为 rules 而非 LLM', async () => {
  const before = tempCount();
  // 旧规则引擎的真实替换修订需要命中其规则；此处只用它覆盖兼容路径的接线与标注。
  const legacyContract = await makeContract(['本合同为服务合同。', '乙方对任何损失概不负责。', '交货地点为北京。']);
  await assert.rejects(submitContractReview({
    fileName: 'legacy-neutral.docx', buffer: legacyContract, role: '通用', mode: 'full-fix', reviewEngine: 'rules'
  }), /中立双视角/);
  assert.equal(tempCount(), before);
  const record = await submitContractReview({ fileName: 'legacy-rules.docx', buffer: legacyContract, role: '甲方', mode: 'full-fix', reviewEngine: 'rules' });
  assert.equal(record.status, 'succeeded');
  assert.equal(record.reviewEngine, 'rules');
  assert.equal(tempCount(), before + 1);
  const report = await app.inject({ method: 'GET', url: `/api/contract-reviews/${record.id}/download?kind=report` });
  // 旧路径的原始规则底稿保持原格式；服务端记录/列表明确标注 reviewEngine=rules，不冒充 LLM 主审。
  assert.equal((report.json().data as Record<string, unknown>).review_engine, undefined);
  const listed = await app.inject({ method: 'GET', url: `/api/contract-reviews?tempProjectId=${record.tempProjectId}` });
  assert.equal((listed.json().reviews as Array<Record<string, unknown>>)[0].reviewEngine, 'rules');
  assert.equal(record.risks.every((risk) => risk.origin === undefined), true, '旧规则条目不会被冒充为 LLM 发现');
});

test('G-15：声明的修订版/清洁版 DOCX 不存在时映射为 422 输出缺失错误（而非 500）', async () => {
  const outputRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-contract-review-output-')));
  try {
    for (const missingCode of ['CONTRACT_REDLINE_MISSING', 'CONTRACT_CLEAN_INVALID'] as const) {
      let failure: unknown = null;
      try { assertContractOutputInsideProject(outputRoot, path.join(outputRoot, 'does-not-exist.docx'), missingCode); } catch (error) { failure = error; }
      assert.ok(failure instanceof ContractReviewError);
      assert.equal(failure.statusCode, 422);
      assert.equal(failure.code, missingCode);
    }
    const inside = path.join(outputRoot, 'present.docx');
    fs.writeFileSync(inside, 'placeholder');
    assert.doesNotThrow(() => assertContractOutputInsideProject(outputRoot, inside, 'CONTRACT_REDLINE_MISSING'));
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-contract-review-outside-')));
    try {
      fs.writeFileSync(path.join(outside, 'escape.docx'), 'placeholder');
      let escape: unknown = null;
      try { assertContractOutputInsideProject(outputRoot, path.join(outside, 'escape.docx'), 'CONTRACT_REDLINE_MISSING'); } catch (error) { escape = error; }
      assert.ok(escape instanceof ContractReviewError);
      assert.equal(escape.statusCode, 422);
      assert.equal(escape.code, 'CONTRACT_OUTPUT_ESCAPE');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
});

test('审查尺度：模型建议 concise 但产出含 orange 时自动升 standard 并反馈重验，最终记录生效尺度', async () => {
  const draft = baseDraft();
  (draft.applicability as Record<string, unknown>).proposed_scale = 'concise';
  const calls: ReviewChatMessage[][] = [];
  __setContractReviewCompletionForTests(async (messages) => {
    calls.push(messages.map((m) => ({ ...m })));
    return draftText(draft);
  });
  const record = await submitContractReview({ fileName: 'scale-upgrade.docx', buffer: await makeContract(), role: '乙方', mode: 'full-fix' });
  assert.equal(record.status, 'succeeded');
  assert.equal(record.reviewScale, 'auto');
  assert.equal(record.effectiveScale, 'standard');
  assert.equal(calls.length, 2, '第一次因尺度自动升级退回，第二次按已接受尺度重验');
  assert.match(calls[0][1].content, /review_scale（审查尺度/);
  assert.match(calls[1][calls[0].length + 1].content, /自动升为 standard/);
  const report = await app.inject({ method: 'GET', url: `/api/contract-reviews/${record.id}/download?kind=report` });
  const data = report.json().data as Record<string, unknown>;
  assert.equal(data.effective_scale, 'standard');
  const profile = data.gate_profile as Record<string, unknown>;
  assert.equal(profile.requested_scale, 'auto');
  assert.equal(profile.proposed_scale, 'concise');
  assert.ok(Array.isArray(profile.always_gate_ids));
});

test('审查尺度：请求 concise 且无红橙发现时生效 concise，记录 gate_profile', async () => {
  const draft = baseDraft();
  (draft.applicability as Record<string, unknown>).proposed_scale = 'concise';
  draft.findings = (draft.findings as Array<Record<string, unknown>>).filter((f) => f.id === 'F4' || f.id === 'F5');
  draft.edits = [];
  draft.questions = [];
  __setContractReviewCompletionForTests(async () => draftText(draft));
  const record = await submitContractReview({ fileName: 'scale-concise.docx', buffer: await makeContract(), role: '乙方', mode: 'full-fix', reviewScale: 'concise' });
  assert.equal(record.status, 'succeeded');
  assert.equal(record.reviewScale, 'concise');
  assert.equal(record.effectiveScale, 'concise');
  const report = await app.inject({ method: 'GET', url: `/api/contract-reviews/${record.id}/download?kind=report` });
  const data = report.json().data as Record<string, unknown>;
  assert.equal(data.effective_scale, 'concise');
  const profile = data.gate_profile as Record<string, unknown>;
  assert.equal(profile.effective_scale, 'concise');
  assert.ok((profile.always_gate_ids as string[]).includes('G-06'), '硬不变量在 concise 下仍为 always');
  assert.equal((profile.active_gates as Array<Record<string, unknown>>).some((g) => g.scope === 'scale'), false);
});

test('长合同情况 C：按块分段 → 逐段 map → 全局合议 → 全文校验；报告分节 manifest/API 可加载', async () => {
  const extra = Array.from({ length: 70 }, (_, i) =>
    `第${i + 1}项安排：双方应就第${i + 1}项履约事项提前十个工作日书面沟通，按约定期限完成通知、核实与付款安排，并将往来文本留存备查。`);
  const longLines = [...LINES, ...extra];
  const calls: ReviewChatMessage[][] = [];
  __setContractReviewCompletionForTests(async (messages) => {
    calls.push(messages.map((m) => ({ ...m })));
    const firstUser = messages.find((m) => m.role === 'user')?.content || '';
    if (firstUser.includes('长合同分段审查：第')) {
      const segId = (firstUser.match(/segment_id：(seg-\d+)/) || [])[1];
      return JSON.stringify({
        segment_id: segId, segment_summary: '分段摘要 ' + segId, cross_segment_notes: [], findings: [], edits: [], questions: []
      });
    }
    return draftText(baseDraft());
  });
  const record = await submitContractReview({ fileName: 'long-contract.docx', buffer: await makeContract(longLines), role: '乙方', mode: 'full-fix' });
  assert.equal(record.status, 'succeeded');
  assert.equal(record.applied, 2);
  assert.equal(record.appended, 1);
  assert.equal(record.effectiveScale, 'standard');
  const report = await app.inject({ method: 'GET', url: `/api/contract-reviews/${record.id}/download?kind=report` });
  assert.equal(report.statusCode, 200);
  const data = report.json().data as Record<string, unknown>;
  const docManifest = data.document_manifest as Record<string, unknown>;
  assert.ok(docManifest, '长合同底稿必须附 document_manifest');
  assert.equal(docManifest.segment_count, 2);
  assert.equal(docManifest.block_count, longLines.length);
  assert.equal((data.segmentation as Record<string, unknown>).enabled, true);
  const segs = docManifest.segments as Array<Record<string, unknown>>;
  assert.equal(segs.length, 2);
  assert.equal(segs[0].next_segment_id, 'seg-02');
  assert.equal(segs[1].previous_segment_id, 'seg-01');
  const flatIds = segs.flatMap((s) => (s.block_ids as string[]) || []);
  assert.equal(flatIds.length, longLines.length, '块映射不重不漏');
  assert.equal(new Set(flatIds).size, flatIds.length);
  assert.equal(calls.length, 3, '2 段 map + 1 次全局合议');
  assert.equal(calls.filter((c) => (c.find((m) => m.role === 'user')?.content || '').includes('长合同分段审查：第')).length, 2);
  const row = getDb().prepare('SELECT temp_root_path FROM temp_projects WHERE id = ?').get(record.tempProjectId) as { temp_root_path: string };
  const statePath = path.join(row.temp_root_path, 'reviews', record.id, 'segments', 'state.json');
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Record<string, unknown>;
  assert.equal(state.stage, 'completed');
  assert.equal(state.completed_segments, 2);
  const manifestRes = await app.inject({ method: 'GET', url: `/api/contract-reviews/${record.id}/report-manifest` });
  assert.equal(manifestRes.statusCode, 200);
  const partManifest = manifestRes.json().manifest as Record<string, unknown>;
  assert.ok(Number(partManifest.part_count) >= 5);
  assert.equal(partManifest.part_count, (partManifest.parts as unknown[]).length);
  const partRes = await app.inject({ method: 'GET', url: `/api/contract-reviews/${record.id}/report-parts/1` });
  assert.equal(partRes.statusCode, 200);
  const partView = partRes.json() as { part: Record<string, unknown>; payload: Record<string, unknown> };
  assert.equal(partView.part.index, 1);
  assert.ok(partView.payload.contract_understanding, '第 1 节应包含合同地图');
  const missingPart = await app.inject({ method: 'GET', url: `/api/contract-reviews/${record.id}/report-parts/999` });
  assert.equal(missingPart.statusCode, 404);
});

test('审查目录创建失败时立即登记失败，保留可查询的审查记录', async (t) => {
  __setContractReviewCompletionForTests(async () => draftText(baseDraft()));
  const mkdir = fs.mkdirSync;
  t.mock.method(fs, 'mkdirSync', (dir: fs.PathLike, options?: fs.MakeDirectoryOptions) => {
    if (path.basename(path.dirname(String(dir))) === 'reviews') throw new Error('模拟成果目录创建失败');
    return mkdir(dir, options);
  });
  await assert.rejects(
    submitContractReview({ fileName: 'mkdir.docx', buffer: await makeContract(), role: '乙方', mode: 'full-fix' }),
    (error: unknown) => {
      assert.ok(error instanceof ContractReviewError && error.reviewId);
      const row = getDb().prepare('SELECT status, error FROM contract_reviews WHERE id = ?').get(error.reviewId);
      assert.equal(row?.status, 'failed');
      assert.match(String(row?.error), /模拟成果目录创建失败/);
      return true;
    }
  );
});

test('下载名按完整字符截断，八十位边界两侧均可编码', async () => {
  __setContractReviewCompletionForTests(async () => draftText(baseDraft()));
  for (const n of [78, 79]) {
    const prefix = 'a'.repeat(n);
    const record = await submitContractReview({
      fileName: prefix + '😀样本.docx', buffer: await makeContract(), role: '乙方', mode: 'full-fix'
    });
    const download = await app.inject({ method: 'GET', url: `/api/contract-reviews/${record.id}/download?kind=report` });
    assert.equal(download.statusCode, 200);
    const name = String(download.headers['content-disposition']).split("filename*=UTF-8''")[1];
    assert.equal(decodeURIComponent(name), prefix + (n === 78 ? '😀' : '') + '_审查底稿.json');
  }
});

test('初审长名为两版文件留足后缀空间，取件、原件及下载显示名保持一致', async () => {
  __setContractReviewCompletionForTests(async () => draftText(baseDraft()));
  const buffer = await makeContract();
  for (const [stem, kept] of [['a'.repeat(250), 'a'.repeat(234)], ['b'.repeat(232) + '😀', 'b'.repeat(232)]]) {
    const fileName = stem + '.docx';
    const review = await submitContractReview({ fileName, buffer, role: '乙方', mode: 'full-fix' });
    const row = getDb().prepare('SELECT * FROM contract_reviews WHERE id = ?').get(review.id)!;
    assert.equal(row.original_file_name, fileName);
    assert.equal(row.original_sha256, crypto.createHash('sha256').update(buffer).digest('hex'));
    for (const [kind, suffix] of [['redline', '_审查修订版.docx'], ['clean', '_审查清洁版.docx']]) {
      assert.equal(path.basename(String(row[kind + '_path'])), kept + suffix);
      const download = await app.inject({ method: 'GET', url: `/api/contract-reviews/${review.id}/download?kind=${kind}` });
      assert.equal(download.statusCode, 200);
      assert.equal(crypto.createHash('sha256').update(download.rawPayload).digest('hex'), row[kind + '_sha256']);
      const display = String(download.headers['content-disposition']).split("filename*=UTF-8''")[1];
      assert.equal(decodeURIComponent(display), stem.slice(0, 80) + suffix);
    }
  }
});

test('通用立场贯穿分段与补审，未校验的旧预览须重做，正确确认不产生 Word', async () => {
  const draft = baseDraft();
  Object.assign(draft.contract_understanding as object, { our_role: '通用', summary: '甲乙双方交易设备。' });
  draft.findings = [];
  draft.edits = [];
  draft.questions = [{ id: 'Q1', issue: '审查立场', ask: '您代表哪一方？', why_it_matters: '确认审查方向', related_finding_ids: [] }];
  let biased = true;
  let mapCalls = 0;
  __setContractReviewCompletionForTests(async messages => {
    const segment = messages[1].content.match(/- segment_id：(seg-\d+)；/)?.[1];
    if (segment) {
      mapCalls++;
      return JSON.stringify({ segment_id: segment, segment_summary: mapCalls === 1 ? '我司应当收款' : '设备买卖', findings: [], edits: [] });
    }
    return draftText({ ...draft, overall_conclusion: biased ? '我司概不负责' : '双方均需明确履行期限。' });
  });
  const buffer = await makeContract([...LINES, ...Array(70).fill('双方按约履行。')]);
  const submit = () => submitContractReview({ fileName: '通用合同.docx', buffer, role: '通用', mode: 'full-fix' });
  await assert.rejects(submit(), /站边/);
  assert.equal(mapCalls, 3);
  biased = false;
  const record = await submit();
  const url = `/api/contract-reviews/${record.id}`;
  const preview = () => app.inject({ method: 'POST', url: url + '/supplement-preview', headers: UI_HEADERS,
    payload: { answers: [{ question_id: 'Q1', answer: '请继续通用审查' }] } });
  biased = true;
  assert.equal((await preview()).statusCode, 422);
  biased = false;
  const { previewId } = (await preview()).json();
  const row = getDb().prepare('SELECT report_path FROM contract_reviews WHERE id = ?').get(record.id);
  const meta = path.join(path.dirname(String(row?.report_path)), 'supplement_previews', previewId, 'preview_meta.json');
  const saved = fs.readFileSync(meta, 'utf8');
  const confirm = () => app.inject({ method: 'POST', url: url + '/supplement-confirm', headers: UI_HEADERS,
    payload: { preview_id: previewId } });
  fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(saved), validated_role: undefined }));
  assert.equal((await confirm()).statusCode, 409);
  fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(saved), stance_check: undefined }));
  assert.equal((await confirm()).statusCode, 409);
  fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(saved), stance_check: 'reviewer-and-impact' }));
  assert.equal((await confirm()).statusCode, 409);
  fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(saved), stance_check: 'reviewer-and-impact-v2' }));
  assert.equal((await confirm()).statusCode, 409);
  fs.writeFileSync(meta, saved);
  const confirmed = (await confirm()).json().review;
  assert.equal(confirmed.status, 'succeeded');
  assert.equal(confirmed.redlineAvailable, false);
  assert.equal(confirmed.cleanAvailable, false);
  assert.equal(confirmed.reportAvailable, true);
  fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(saved), stance_check: 'reviewer-and-impact' }));
  assert.equal((await confirm()).json().review.id, confirmed.id);
});

async function supplementFixture(fileName: string, answer = '验收期限为七日。') {
  __setContractReviewCompletionForTests(async () => draftText(baseDraft()));
  const review = await submitContractReview({ fileName, buffer: await makeContract(), role: '乙方', mode: 'full-fix' });
  const url = `/api/contract-reviews/${review.id}`;
  const response = await app.inject({
    method: 'POST', url: url + '/supplement-preview', headers: UI_HEADERS,
    payload: { answers: [{ question_id: 'Q1', answer }] }
  });
  assert.equal(response.statusCode, 200, response.body);
  const preview = response.json();
  const row = getDb().prepare('SELECT report_path FROM contract_reviews WHERE id = ?').get(review.id);
  const dir = path.join(path.dirname(String(row?.report_path)), 'supplement_previews', preview.previewId);
  const confirm = () => app.inject({
    method: 'POST', url: url + '/supplement-confirm', headers: UI_HEADERS, payload: { preview_id: preview.previewId }
  });
  return { review, preview, dir, confirm };
}

test('脱敏改写问题编号时要求重答，旧报告重复编号阻止补审和未确认的历史预览', async () => {
  let calls = 0;
  __setContractReviewCompletionForTests(async messages => {
    calls++;
    const draft = baseDraft();
    if (calls === 1) {
      const q = (draft.questions as Record<string, unknown>[])[0];
      draft.questions = [{ ...q, id: 'Q10011110000' }, { ...q, id: 'Q10022220000', issue: '交付' }];
    } else {
      assert.match(messages.at(-1)!.content, /questions\[0\]\.id.*脱敏/);
    }
    return draftText(draft);
  });
  const review = await submitContractReview({ fileName: '改正编号.docx', buffer: await makeContract(), role: '乙方', mode: 'full-fix' });
  assert.equal(calls, 2);
  const report = await app.inject({ method: 'GET', url: `/api/contract-reviews/${review.id}/download?kind=report` });
  assert.equal(report.statusCode, 200);
  assert.deepEqual(report.json().data.questions.map((q: { id: string }) => q.id), ['Q1']);

  const fixture = await supplementFixture('重复编号.docx');
  const db = getDb();
  const meta = JSON.parse(String(db.prepare('SELECT report_json FROM contract_reviews WHERE id = ?').get(fixture.review.id)?.report_json));
  meta.questions = ['付款', '交付'].map(issue => ({ id: 'Q100****0000', issue, ask: issue + '期限？' }));
  db.prepare('UPDATE contract_reviews SET report_json = ? WHERE id = ?').run(JSON.stringify(meta), fixture.review.id);
  __setContractReviewCompletionForTests(null);
  const preview = await app.inject({
    method: 'POST', url: `/api/contract-reviews/${fixture.review.id}/supplement-preview`, headers: UI_HEADERS,
    payload: { answers: [{ question_id: 'Q100****0000', answer: '五日内' }] }
  });
  for (const response of [preview, await fixture.confirm()]) {
    assert.equal(response.statusCode, 409, response.body);
    assert.match(response.json().error, /问题编号.*重复/);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM contract_reviews WHERE temp_project_id = ?').get(fixture.review.tempProjectId)?.cnt, 1);
});

test('补审确认仅遮蔽落库底稿的问答副本，保留来源和私有输入', async () => {
  const raw = '联系10000000000，编号00000000000000000X，账号００００００００００００００００。';
  const { review, preview, dir, confirm } = await supplementFixture('补审遮蔽.docx', raw);
  const response = await confirm();
  assert.equal(response.statusCode, 200, response.body);
  const row = getDb().prepare('SELECT report_json FROM contract_reviews WHERE id = ?').get(response.json().review.id);
  const { supplement } = JSON.parse(String(row?.report_json));
  assert.equal(supplement.source_review_id, review.id);
  assert.equal(supplement.preview_id, preview.previewId);
  const [input] = JSON.parse(fs.readFileSync(path.join(dir, 'supplement_answers.json'), 'utf8'));
  assert.equal(input.answer, raw);
  assert.deepEqual(supplement.answers, [{
    ...input, answer: '联系100****0000，编号000***********000X，账号００００********００００。'
  }]);
});

test('编号脱敏不改内部取件位置，确认和下载核对登记的每份文件', async () => {
  const { review, preview, dir, confirm } = await supplementFixture('编号10000000000.docx');
  assert.equal(review.redlineAvailable, true);
  assert.match(preview.reportData.emitted.clean.path, /100\*{4}0000/);
  const files = {
    report: path.join(dir, '审查底稿.json'),
    redline: path.join(dir, '编号10000000000_审查修订版.docx'),
    clean: path.join(dir, '编号10000000000_审查清洁版.docx')
  };
  async function withChangedCopy(file: string, check: () => Promise<void>) {
    const original = fs.readFileSync(file);
    fs.appendFileSync(file, ' ');
    try { await check(); } finally { fs.writeFileSync(file, original); }
  }
  for (const file of Object.values(files)) {
    await withChangedCopy(file, async () => {
      const rejected = await confirm();
      assert.equal(rejected.statusCode, 409);
      assert.equal(rejected.json().code, 'CONTRACT_ARTIFACT_CHANGED');
    });
  }
  const accepted = await confirm();
  assert.equal(accepted.statusCode, 200, accepted.body);
  const confirmed = accepted.json().review;
  const url = `/api/contract-reviews/${confirmed.id}`;
  for (const [kind, file] of Object.entries(files)) {
    const download = () => app.inject({ method: 'GET', url: url + '/download?kind=' + kind });
    const normal = await download();
    assert.equal(normal.statusCode, 200);
    assert.deepEqual(normal.rawPayload, fs.readFileSync(file));
    const digest = crypto.createHash('sha256').update(normal.rawPayload).digest('hex');
    assert.equal(normal.headers['x-contract-artifact-sha256'], digest);
    assert.equal(digest, kind === 'report' ? preview.reportSha256 : confirmed[kind + 'Sha256']);
    await withChangedCopy(file, async () => {
      assert.equal((await download()).statusCode, 409);
      if (kind === 'report') assert.equal((await app.inject({ method: 'GET', url: url + '/report-data' })).statusCode, 409);
    });
  }
  getDb().prepare("UPDATE contract_reviews SET report_json = '{}', clean_sha256 = '' WHERE id = ?").run(confirmed.id);
  for (const kind of ['report', 'clean']) {
    assert.equal((await app.inject({ method: 'GET', url: url + '/download?kind=' + kind })).statusCode, 200, '缺少摘要的旧记录兼容');
  }
});

test('M4 随案文件名保留遮蔽且不复制内部底稿，普通编号不改名', async () => {
  __setContractReviewCompletionForTests(async () => draftText(baseDraft()));
  const target = createNewCase({ caseName: '合成随案文件名检查', causeOfAction: '买卖合同纠纷' });
  for (const stem of ['sample10000000000', 'sample20261227']) {
    const fileName = stem + '.docx';
    const record = await submitContractReview({ fileName, buffer: await makeContract(), role: '乙方', mode: 'full-fix' });
    const getReport = () => app.inject({ method: 'GET', url: `/api/contract-reviews/${record.id}/report-data` });
    const local = await getReport();
    const masked = stem === 'sample10000000000';
    assert.equal(path.basename(local.json().data.emitted.redline.path).includes('*'), masked);
    const result = await app.inject({
      method: 'POST', url: `/api/temp-projects/${record.tempProjectId}/convert`,
      headers: UI_HEADERS, payload: {
        mode: 'link_case', caseId: target.profile.caseId, confirm: true,
        artifacts: [
          { kind: 'original' },
          { kind: 'redline', reviewId: record.id },
          { kind: 'clean', reviewId: record.id }
        ]
      }
    });
    assert.equal(result.statusCode, 200, result.body);
    const { artifacts } = result.json() as import('@litigation/shared').ContractReviewConversionResponse;
    assert.equal(artifacts.length, 3);
    assert.equal(artifacts.find(item => item.kind === 'original')?.fileName, '原件_' + fileName);
    assert.equal(artifacts.some(item => item.kind === 'report'), false, '内部审查底稿 JSON 不得随案复制');
    const prefix = masked ? record.id : record.id + '_' + stem;
    for (const kind of ['redline', 'clean'] as const) {
      const artifact = artifacts.find(item => item.kind === kind);
      assert.ok(artifact);
      const suffix = kind === 'redline' ? '_审查修订版.docx' : '_审查清洁版.docx';
      assert.equal(artifact.fileName, prefix + suffix);
      assert.equal(path.basename(artifact.caseRelPath), prefix + suffix);
      assert.equal(artifact.caseRelPath, `05_办案工作底稿/04_合同审查/${record.tempProjectId}/${prefix}${suffix}`);
      const bytes = fs.readFileSync(path.join(target.rootPath, ...artifact.caseRelPath.split('/')));
      assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), kind === 'redline' ? record.redlineSha256 : record.cleanSha256);
    }
    const caseDir = path.join(target.rootPath, '05_办案工作底稿', '04_合同审查', record.tempProjectId);
    assert.equal(fs.readdirSync(caseDir).some(name => name.endsWith('.json')), false, '随案目录不得出现内部底稿 JSON');
    const copiedNames = fs.readdirSync(caseDir).filter(name => name.startsWith(record.id));
    assert.ok(copiedNames.every(name => !name.includes('10000000000')), '遮蔽编号不得出现在审查产物随案文件名');
    assert.equal((await getReport()).body, local.body, '本地内部底稿原样保留且不被改写');
  }
});

test('登记后换件不得将另一版清单或短合同正文送给模型', async () => {
  const fileName = '输入版本.docx';
  const original = await makeContract();
  const changed = await makeContract([...LINES, '另一版本的交付期为35日。']);
  const sha = (bytes: Buffer | string) => crypto.createHash('sha256').update(bytes).digest('hex');
  let calls = 0, file = '';
  __setContractReviewCompletionForTests(async () => {
    calls++;
    fs.writeFileSync(file, original);
    return draftText(baseDraft());
  });
  await assert.rejects(submitContractReview({
    fileName, buffer: original, role: '乙方', mode: 'full-fix',
    onProgress() {
      const row = getDb().prepare('SELECT original_file_path FROM temp_projects WHERE original_file_name = ?').get(fileName);
      if (row && !file) {
        file = String(row.original_file_path);
        fs.writeFileSync(file, changed);
      }
    }
  }), { code: 'CONTRACT_SOURCE_CHANGED', statusCode: 409 });
  assert.equal(calls, 0);
  const checkPrompt = (fileSha: string, textSha: string) =>
    buildContractReviewPrompt(file, '乙方', 'full-fix', '', 'auto', { fileSha, textSha });
  const textSha = sha(LINES.join('\n'));
  await assert.rejects(checkPrompt(sha(original), textSha), { code: 'CONTRACT_SOURCE_CHANGED' });
  fs.writeFileSync(file, original);
  await assert.rejects(checkPrompt(sha(original), sha('不一致的正文')), { code: 'CONTRACT_SOURCE_CHANGED' });
  const messages = await checkPrompt(sha(original), textSha);
  assert.ok(messages[1].content.includes(textSha));
});

test('全文、分段及合议校验换件立即冲突，不把错版反馈给模型', async () => {
  const changed = await makeContract(['另一版本的交付期为35日。']);
  for (const step of ['全文', '分段', '合议']) {
    const fileName = '校验换件-' + step + '.docx';
    const lines = step === '全文' ? LINES : [...LINES, ...Array.from({ length: 70 }, (_, i) => '补充约定第' + i + '项。')];
    const original = await makeContract(lines);
    let file = '';
    const calls: string[] = [];
    __setContractReviewCompletionForTests(async (messages) => {
      const segId = messages[1].content.match(/- segment_id：(seg-\d+)；/)?.[1];
      calls.push(segId || '全文校验');
      if (file) {
        fs.writeFileSync(file, original);
      } else if (step === '分段' || !segId) {
        const row = getDb().prepare('SELECT original_file_path FROM temp_projects WHERE original_file_name = ?').get(fileName);
        file = String(row?.original_file_path);
        fs.writeFileSync(file, changed);
      }
      if (segId) return JSON.stringify({ segment_id: segId, segment_summary: '分段摘要', findings: [], edits: [], questions: [] });
      return draftText(baseDraft());
    });
    try {
      await assert.rejects(submitContractReview({ fileName, buffer: original, role: '乙方', mode: 'full-fix' }),
        { code: 'CONTRACT_SOURCE_CHANGED', statusCode: 409 });
      assert.ok(file);
      assert.deepEqual(calls, step === '分段' ? ['seg-01'] : step === '合议' ? ['seg-01', 'seg-02', '全文校验'] : ['全文校验']);
    } finally {
      if (file) fs.writeFileSync(file, original);
    }
  }
});

test('原件变化时即便没有可执行编辑也不得登记成功', async () => {
  const draft = baseDraft();
  draft.findings = (draft.findings as Array<Record<string, unknown>>).filter((f) => f.id === 'F4');
  draft.edits = [];
  draft.questions = [];
  const fileName = '原件变化.docx';
  const changed = await makeContract([...LINES, '追加一项合成条款。']);
  __setContractReviewCompletionForTests(async () => {
    const project = getDb().prepare('SELECT original_file_path FROM temp_projects WHERE original_file_name = ?').get(fileName);
    fs.writeFileSync(String(project?.original_file_path), changed);
    return draftText(draft);
  });
  await assert.rejects(
    submitContractReview({ fileName, buffer: await makeContract(), role: '乙方', mode: 'full-fix' }),
    { code: 'CONTRACT_SOURCE_CHANGED', statusCode: 409 }
  );
});

test('M4 转正后确认补审继承案件，重试只认已登记预览，不增写案卷', async (t) => {
  const { review, dir, confirm } = await supplementFixture('补审转正.docx');
  const target = createNewCase({ caseName: '补审转正合成目标', causeOfAction: '买卖合同纠纷' });
  const caseId = target.profile.caseId;
  const selectedArtifacts = [
    { kind: 'original' as const },
    { kind: 'clean' as const, reviewId: String(review.id) }
  ];
  const convert = () => app.inject({
    method: 'POST', url: `/api/temp-projects/${review.tempProjectId}/convert`,
    headers: UI_HEADERS, payload: { confirm: true, mode: 'link_case', caseId, artifacts: selectedArtifacts }
  });
  const before = await convert();
  assert.equal(before.statusCode, 200, before.body);
  const { artifacts } = before.json();
  const caseDir = path.dirname(path.join(target.rootPath, artifacts[0].caseRelPath));
  const delivered = fs.readdirSync(caseDir).sort();
  const metaPath = path.join(dir, 'preview_meta.json');
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (...args: Parameters<typeof fs.writeFileSync>) => {
    if (args[0] === metaPath) throw new Error('模拟无法回写预览登记标记');
    return write(...args);
  });
  const first = await confirm();
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(first.json().review.caseId, caseId);
  assert.equal(first.json().review.tempProjectStatus, 'converted');
  fs.renameSync(metaPath, metaPath + '.bak');
  const again = await confirm();
  assert.equal(again.statusCode, 200, again.body);
  assert.equal(again.json().review.id, first.json().review.id);
  const listed = await app.inject({ method: 'GET', url: '/api/contract-reviews?caseId=' + caseId });
  assert.deepEqual(listed.json().reviews.map((r: { id: string }) => r.id).sort(), [review.id, first.json().review.id].sort());
  assert.deepEqual((await convert()).json().artifacts, artifacts);
  assert.deepEqual(fs.readdirSync(caseDir).sort(), delivered);
});

test('情况 E 补参数：questions 逐项答案 → 重审预览（不登记）→ 确认计划写回新审查记录', async () => {
  const calls: ReviewChatMessage[][] = [];
  __setContractReviewCompletionForTests(async (messages) => {
    calls.push(messages.map((m) => ({ ...m })));
    return draftText(baseDraft());
  });
  const record = await submitContractReview({ fileName: 'supplement.docx', buffer: await makeContract(), role: '乙方', mode: 'full-fix' });
  assert.equal(record.status, 'succeeded');
  assert.equal(calls.length, 1);
  const countReviews = () => Number((getDb().prepare('SELECT COUNT(*) AS cnt FROM contract_reviews').get() as { cnt: number }).cnt);
  const beforePreview = countReviews();
  const answer = { question_id: 'Q1', answer: '验收标准为到货后3日内按型号规格查验。' };
  for (const answers of [[null], [1], [[]], [answer, { question_id: ' Q1 ', answer: '到货后7日内查验。' }]]) {
    const invalid = await app.inject({
      method: 'POST', url: `/api/contract-reviews/${record.id}/supplement-preview`,
      headers: UI_HEADERS, payload: { answers }
    });
    assert.equal(invalid.statusCode, 400, invalid.body);
    assert.equal(invalid.json().code, 'CONTRACT_SUPPLEMENT_INVALID');
  }
  assert.equal(calls.length, 1, '错误答案在重审前拒绝');
  const previewResp = await app.inject({
    method: 'POST', url: `/api/contract-reviews/${record.id}/supplement-preview`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({ answers: [answer, answer] })
  });
  assert.equal(previewResp.statusCode, 200, previewResp.body);
  const preview = previewResp.json() as { previewId: string; outcome: string; applied: number; appended: number; questionsAnswered: number; reportData: Record<string, unknown> };
  assert.match(preview.previewId, /^prev_/);
  assert.equal(preview.outcome, 'revisions_emitted');
  assert.equal(preview.applied, 2);
  assert.equal(preview.appended, 1);
  assert.equal(preview.questionsAnswered, 1);
  assert.equal(calls.length, 2, '预览只多一轮模型调用，不重复原审查');
  assert.match(calls[1][1].content, /律师\/委托人逐项补充确认的事实/);
  assert.match(calls[1][1].content, /请确认设备成色、质量等级、验收检测方式及期望的付款期限。 → 已确认：验收标准为到货后3日内按型号规格查验/);
  assert.equal(countReviews(), beforePreview, '未确认的预览不登记审查记录');
  const confirmResp = await app.inject({
    method: 'POST', url: `/api/contract-reviews/${record.id}/supplement-confirm`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({ preview_id: preview.previewId })
  });
  assert.equal(confirmResp.statusCode, 200, confirmResp.body);
  const confirmed = confirmResp.json().review as Record<string, unknown>;
  assert.notEqual(confirmed.id, record.id);
  assert.equal(confirmed.status, 'succeeded');
  assert.equal(confirmed.tempProjectId, record.tempProjectId);
  assert.equal(confirmed.applied, 2);
  assert.equal(confirmed.appended, 1);
  assert.equal(countReviews(), beforePreview + 1);
  const stored = JSON.parse(String((getDb().prepare('SELECT report_json FROM contract_reviews WHERE id = ?').get(String(confirmed.id)) as { report_json: string }).report_json)) as Record<string, unknown>;
  const supplement = stored.supplement as { answers?: Array<{ answer?: string }> } | undefined;
  assert.equal(supplement?.answers?.[0]?.answer, '验收标准为到货后3日内按型号规格查验。');
  const listed = await app.inject({ method: 'GET', url: `/api/contract-reviews?tempProjectId=${record.tempProjectId}` });
  assert.equal((listed.json().reviews as unknown[]).length, 2);
  const again = await app.inject({
    method: 'POST', url: `/api/contract-reviews/${record.id}/supplement-confirm`,
    headers: { ...UI_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify({ preview_id: preview.previewId })
  });
  assert.equal(again.statusCode, 200);
  assert.equal((again.json().review as Record<string, unknown>).id, confirmed.id, '同一预览重复确认应幂等返回同一记录');
  const original = await app.inject({ method: 'GET', url: `/api/contract-reviews/${record.id}` });
  assert.equal(original.statusCode, 200);
  assert.equal((original.json().review as Record<string, unknown>).status, 'succeeded');
});
