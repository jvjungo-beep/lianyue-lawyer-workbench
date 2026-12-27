import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { FACT_CHRONOLOGY_REVIEW_CHECKLIST, FACT_CHRONOLOGY_REVIEW_CONFIRMATION } from '@litigation/shared';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-fact-chronology-')));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, listCases } = await import('../db.js');
const { registerCaseFile } = await import('../wordEditor.js');
const {
  getFactChronologyView,
  runFactChronologyForDocument
} = await import('../factChronologyService.js');
const {
  LEGAL_FACT_CHRONOLOGY_ROOT
} = await import('../factChronologyBridge.js');
const {
  reviewFactChronology,
  finalizeFactChronology,
  exportFactChronologyBatch
} = await import('../factChronologyReviewService.js');

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(root);
});

async function makePdf(filePath: string, pages = 2): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) pdf.addPage([300, 400]);
  const bytes = Buffer.from(await pdf.save());
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, bytes);
  return bytes;
}

function buildModelOutput(blockIds: string[]) {
  return JSON.stringify({
    excerpts: [
      { key: 'q1', block_ids: [blockIds[0]], locator: 'PDF页序 P1', literal_text: '补充协议' },
      { key: 'q2', block_ids: [blockIds[1]], locator: 'PDF页序 P2', literal_text: '2024年5月25日前' }
    ],
    persons: [
      {
        key: 'p1', display_name: '合成甲', person_type: 'organization',
        name_variants: [{ value: '合成甲', source_excerpt_keys: ['q1'] }],
        roles: [{ value: '甲方', source_excerpt_keys: ['q1'] }],
        identity_status: 'active', pending: []
      },
      {
        key: 'p2', display_name: '合成乙', person_type: 'organization',
        name_variants: [{ value: '合成乙', source_excerpt_keys: ['q2'] }],
        roles: [{ value: '乙方', source_excerpt_keys: ['q2'] }],
        identity_status: 'active', pending: []
      }
    ],
    facts: [
      {
        key: 'f1', statement: '《补充协议》载明甲方为合成甲。', person_keys: ['p1'], excerpt_keys: ['q1'],
        time_text: '2024年5月21日', sort_time: '2024-05-21T00:00:00+08:00', time_precision: 'exact',
        evidence_form: 'documentary', content_nature: 'contractual_terms', proof_scope: 'content_recorded',
        reading_status: 'text_read', dispute_status: 'unknown'
      },
      {
        key: 'f2', statement: '《补充协议》载明乙方应于2024年5月25日前支付60000元。', person_keys: ['p2'], excerpt_keys: ['q2'],
        time_text: '2024年5月25日前', sort_time: '2024-05-25T00:00:00+08:00', time_precision: 'exact',
        evidence_form: 'documentary', content_nature: 'contractual_terms', proof_scope: 'content_recorded',
        reading_status: 'text_read', dispute_status: 'unknown'
      }
    ],
    relations: [],
    coverage: blockIds.map((id, index) => ({
      block_id: id, status: 'extracted', fact_keys: [`f${index + 1}`], reason: ''
    }))
  });
}

test('强制 PRO 4000 OCR → skill 修订 → 抽取 worker → 候选 chronology（不封存、不标已确认）', async () => {
  const created = createNewCase({ caseName: '合成事实梳理测试案', causeOfAction: '买卖合同纠纷' });
  const caseId = created.profile.caseId;
  const relPath = '06_待确认收件箱/待人工复核归档/合成事实输入.pdf';
  const sourcePath = path.join(created.rootPath, ...relPath.split('/'));
  const sourceBytes = await makePdf(sourcePath, 2);
  const sourceSha = crypto.createHash('sha256').update(sourceBytes).digest('hex');
  const registered = await registerCaseFile(caseId, relPath, { previewOnly: true });

  const parseCalls: Array<Record<string, unknown>> = [];
  const fakeParse = async (params: Record<string, unknown>) => {
    parseCalls.push(params);
    return {
      pages: [
        { pageNumber: 1, text: '补充协议\n签约日期：2024年5月21日\n甲方：合成甲\n乙方：合成乙', locatorType: 'physical_page' as const },
        { pageNumber: 2, text: '第一条 合成乙应于2024年5月25日前向合成甲支付60000元。', locatorType: 'physical_page' as const }
      ],
      pageCount: 2,
      parseMethod: 'mineru_ocr' as const,
      parseStatus: 'ready' as const,
      visualNotes: '合成 PRO 4000 OCR（测试注入）'
    };
  };
  let modelCalls = 0;
  let sawFeedback = false;
  const classifier = async (messages: Array<{ role: string; content: string }>) => {
    modelCalls += 1;
    const prompt = messages[1].content;
    if (prompt.includes('上一轮校验错误')) sawFeedback = true;
    if (modelCalls === 1) return '{"facts":[{"key":"f1"}],"coverage":[]}';
    const blockIds = Array.from(new Set(prompt.match(/B\d{6}/g) || []));
    assert.ok(blockIds.length >= 2, `块标识不足：${blockIds.join(',')}`);
    return buildModelOutput(blockIds);
  };

  const result = await runFactChronologyForDocument(caseId, registered.document.id, {
    parseDocument: fakeParse as never,
    classifier,
    maxAttempts: 2
  });
  assert.equal(result.ok, true, `${result.message || ''} ${JSON.stringify(result.validation || {})}`);
  assert.equal(result.status, 'ready', JSON.stringify(result.validation));
  assert.equal(parseCalls.length, 1);
  assert.equal(parseCalls[0].forceMineru, true, 'OCR 入口必须显式强制 PRO 4000');
  assert.equal(parseCalls[0].allowOcr, true);
  assert.equal(parseCalls[0].allowVision, false, '事实入口不允许第三方视觉兜底');
  assert.equal(modelCalls, 2, '首轮产出空事实触发校验错误，应反馈后重试一次');
  assert.equal(sawFeedback, true);
  assert.deepEqual(result.validation?.errors, []);
  assert.equal(result.validation?.counts?.facts, 2);
  assert.equal(result.validation?.counts?.persons, 2);
  assert.equal(result.validation?.counts?.excerpts, 2);

  const batch = result.batch!;
  assert.equal(batch.reviewStatus, 'pending_lawyer');
  assert.equal(batch.confirmedExportAvailable, false, '律师确认前不提供已确认事实导出');
  assert.equal(batch.confirmedExportAvailable, false);
  assert.equal(batch.ocrPageCount, 2);
  assert.equal(batch.ocrAnchorCount, 2);
  assert.equal(batch.ocrMethod, 'mineru_ocr');
  assert.equal(batch.persons?.length, 2);
  assert.equal(batch.facts?.length, 2);
  assert.equal(batch.facts?.every((fact) => fact.reading_status === 'text_read'), true);
  assert.equal(batch.excerpts?.every((excerpt) => excerpt.verification_status === 'text_read' && excerpt.verification_ref === null), true);
  assert.equal(batch.chronology?.events.length, 2);
  assert.equal(batch.coverage?.total, 2);
  assert.equal(batch.coverage?.resolved, 2);

  // 本地私有目录与 skill 归档：带物理页锚点的 OCR 有效文本、合法修订目录。
  const skillCaseDir = path.join(root, '.litigation_index', 'fact-chronology', caseId);
  assert.ok(skillCaseDir.startsWith(path.join(root, '.litigation_index')));
  const revisionAbs = path.join(skillCaseDir, batch.batchFolder, 'work', 'revisions', batch.revisionId);
  for (const fileName of ['materials.json', 'blocks.jsonl', 'coverage.json', 'excerpts.jsonl', 'persons.json', 'facts.jsonl', 'relations.jsonl', 'chronology.json']) {
    assert.ok(fs.existsSync(path.join(revisionAbs, fileName)), `候选修订缺少 ${fileName}`);
  }
  const materials = JSON.parse(fs.readFileSync(path.join(revisionAbs, 'materials.json'), 'utf-8')) as Array<Record<string, unknown>>;
  assert.equal(materials[0].processing_status, 'ready');
  assert.equal(materials[0].verification_ref, null);
  const effectiveText = fs.readFileSync(path.join(skillCaseDir, String(materials[0].effective_text)), 'utf-8');
  assert.ok(effectiveText.includes('<!-- ===== PDF页序 P1 ===== -->'));
  assert.ok(effectiveText.includes('<!-- ===== PDF页序 P2 ===== -->'));
  assert.ok(!fs.existsSync(path.join(revisionAbs, 'manifest.json')) || JSON.parse(fs.readFileSync(path.join(revisionAbs, 'manifest.json'), 'utf-8')).finalized !== true, '候选不得自动封存');
  assert.ok(!fs.existsSync(path.join(revisionAbs, 'content_review.json')), '不得自动伪造语义复核记录');

  // 原件只读、不向 cases 新增临时对象。
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex'), sourceSha);
  assert.equal(listCases().filter((item) => item.id === caseId).length, 1);

  // skill 自带校验可从仓库路径执行，不依赖外部 zip 临时目录。
  assert.ok(fs.existsSync(path.join(LEGAL_FACT_CHRONOLOGY_ROOT, 'scripts', 'validate_facts.py')));
  const view = getFactChronologyView(caseId);
  assert.equal(view.status, 'ready');
  assert.equal(view.batches.length, 1);
  assert.ok(!JSON.stringify(view).includes(root), 'API 视图不得暴露本机绝对路径');
});

test('模型被禁用时返回 blocked，零外呼且不把部分结果标为完成', async () => {
  const created = createNewCase({ caseName: '合成事实梳理阻断测试案', causeOfAction: '买卖合同纠纷' });
  const caseId = created.profile.caseId;
  const relPath = '06_待确认收件箱/待人工复核归档/合成阻断输入.pdf';
  const sourcePath = path.join(created.rootPath, ...relPath.split('/'));
  await makePdf(sourcePath, 3);
  const registered = await registerCaseFile(caseId, relPath, { previewOnly: true });
  let parseCalls = 0;
  const fakeParse = async () => {
    parseCalls += 1;
    return {
      pages: [
        { pageNumber: 1, text: '补充协议', locatorType: 'physical_page' as const },
        { pageNumber: 2, text: '第二条 履行期限', locatorType: 'physical_page' as const },
        { pageNumber: 3, text: '第三条 争议解决', locatorType: 'physical_page' as const }
      ],
      pageCount: 3,
      parseMethod: 'mineru_ocr' as const,
      parseStatus: 'ready' as const
    };
  };
  const result = await runFactChronologyForDocument(caseId, registered.document.id, {
    parseDocument: fakeParse as never,
    classifier: null,
    maxAttempts: 1
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'blocked');
  assert.match(result.message || '', /模型/);
  assert.equal(parseCalls, 0, '模型前置阻断必须发生在任何 OCR 调用之前');
  const view = getFactChronologyView(caseId);
  assert.equal(view.status, 'not_started');
  assert.equal(view.batches.length, 0, '前置阻断不得创建伪 blocked 批次或伪造候选');
});

test('真实长输出回归：单组模型 JSON 被截断时自动二分内容块重试，保留已成功块并完成候选', async () => {
  const created = createNewCase({ caseName: '合成事实梳理长输出拆分回归案', causeOfAction: '买卖合同纠纷' });
  const caseId = created.profile.caseId;
  const relPath = '06_待确认收件箱/待人工复核归档/合成拆分回归输入.pdf';
  const sourcePath = path.join(created.rootPath, ...relPath.split('/'));
  await makePdf(sourcePath, 2);
  const registered = await registerCaseFile(caseId, relPath, { previewOnly: true });
  const fakeParse = async () => ({
    pages: [
      { pageNumber: 1, text: '补充协议\n签约日期：2024年5月21日\n甲方：合成甲有限公司\n乙方：合成乙有限公司', locatorType: 'physical_page' as const },
      { pageNumber: 2, text: '第一条 合成乙应于2024年5月25日前向合成甲支付60000元。', locatorType: 'physical_page' as const }
    ],
    pageCount: 2,
    parseMethod: 'mineru_ocr' as const,
    parseStatus: 'ready' as const
  });
  let modelCalls = 0;
  const classifier = async (messages: Array<{ role: string; content: string }>) => {
    modelCalls += 1;
    const prompt = messages[1].content;
    if (modelCalls === 1) return '{"excerpts": [\n'; // 模拟输出被模型 token 上限截断的残缺 JSON
    const blockIds = Array.from(new Set(Array.from(prompt.matchAll(/【块 (B\d{6})｜/g)).map((match) => match[1])));
    assert.equal(blockIds.length, 1, '拆分后的每组应只包含一个内容块');
    const blockId = blockIds[0];
    const firstPage = prompt.includes('【块 B000001｜');
    const party = firstPage ? '合成甲有限公司' : '合成乙有限公司';
    const literal = firstPage ? '补充协议' : '2024年5月25日前';
    const statement = firstPage
      ? '《补充协议》载明甲方为合成甲有限公司。'
      : '《补充协议》载明乙方应于2024年5月25日前支付60000元。';
    return JSON.stringify({
      excerpts: [{ key: 'q1', block_ids: [blockId], locator: firstPage ? 'PDF页序 P1' : 'PDF页序 P2', literal_text: literal }],
      persons: [{
        key: 'p1', display_name: party, person_type: 'organization',
        name_variants: [{ value: party, source_excerpt_keys: ['q1'] }],
        roles: [{ value: firstPage ? '甲方' : '乙方', source_excerpt_keys: ['q1'] }],
        identity_status: 'active', pending: []
      }],
      facts: [{
        key: 'f1', statement, person_keys: ['p1'], excerpt_keys: ['q1'],
        time_text: firstPage ? '2024年5月21日' : '2024年5月25日前',
        sort_time: firstPage ? '2024-05-21T00:00:00+08:00' : '2024-05-25T00:00:00+08:00',
        time_precision: 'exact', evidence_form: 'documentary', content_nature: 'contractual_terms',
        proof_scope: 'content_recorded', reading_status: 'text_read', dispute_status: 'unknown'
      }],
      relations: [],
      coverage: [{ block_id: blockId, status: 'extracted', fact_keys: ['f1'], reason: '' }]
    });
  };
  const result = await runFactChronologyForDocument(caseId, registered.document.id, {
    parseDocument: fakeParse as never,
    classifier,
    maxAttempts: 1
  });
  assert.equal(result.ok, true, result.message || JSON.stringify(result.validation));
  assert.equal(result.status, 'ready', JSON.stringify(result.validation));
  assert.equal(modelCalls, 3, '首次残缺 JSON 后应二分两块各调用一次');
  assert.equal(result.validation?.errors.length, 0);
  assert.equal(result.batch?.facts?.length, 2);
  assert.equal(result.batch?.persons?.length, 2);
  assert.equal(result.batch?.coverage?.total, 2);
  assert.equal(result.batch?.coverage?.resolved, 2);
});

async function seedGovernanceCandidate(prefix: string, firstModelOutput?: (blockIds: string[]) => string) {
  const created = createNewCase({ caseName: `${prefix}测试案`, causeOfAction: '买卖合同纠纷' });
  const caseId = created.profile.caseId;
  const relPath = `06_待确认收件箱/待人工复核归档/${prefix}输入.pdf`;
  const sourcePath = path.join(created.rootPath, ...relPath.split('/'));
  await makePdf(sourcePath, 2);
  const registered = await registerCaseFile(caseId, relPath, { previewOnly: true });
  const fakeParse = async () => ({
    pages: [
      { pageNumber: 1, text: '补充协议\n签约日期：2024年5月21日\n甲方：合成甲\n乙方：合成乙', locatorType: 'physical_page' as const },
      { pageNumber: 2, text: '第一条 合成乙应于2024年5月25日前向合成甲支付60000元。', locatorType: 'physical_page' as const }
    ],
    pageCount: 2,
    parseMethod: 'mineru_ocr' as const,
    parseStatus: 'ready' as const
  });
  let modelCalls = 0;
  const classifier = async (messages: Array<{ role: string; content: string }>) => {
    const blockIds = Array.from(new Set(messages[1].content.match(/B\d{6}/g) || []));
    assert.equal(blockIds.length, 2, '治理测试夹具应始终有两块');
    modelCalls += 1;
    if (modelCalls === 1 && firstModelOutput) return firstModelOutput(blockIds);
    return buildModelOutput(blockIds);
  };
  const result = await runFactChronologyForDocument(caseId, registered.document.id, {
    parseDocument: fakeParse as never,
    classifier,
    maxAttempts: firstModelOutput ? 2 : 1
  });
  assert.equal(result.ok, true, `${result.message || ''} ${JSON.stringify(result.validation || {})}`);
  return { caseId, documentId: registered.document.id, sourcePath, relPath, batch: result.batch!, getModelCalls: () => modelCalls };
}

test('候选发布失败后重读保留原因和历史文字，不能再复核或跳转', async () => {
  for (const failure of ['changed', 'render']) {
    const created = createNewCase({ caseName: `合成候选失败${failure}`, causeOfAction: '买卖合同纠纷' });
    const caseId = created.profile.caseId;
    const relPath = '06_待确认收件箱/待人工复核归档/合成输入.pdf';
    const sourcePath = path.join(created.rootPath, relPath);
    await makePdf(sourcePath);
    const { document } = await registerCaseFile(caseId, relPath, { previewOnly: true });
    const run = runFactChronologyForDocument(caseId, document.id, {
      parseDocument: (async () => ({
        pages: [{ pageNumber: 1, text: '补充协议 合成甲' }, { pageNumber: 2, text: '2024年5月25日前 合成乙' }],
        pageCount: 2, parseMethod: 'mineru_ocr', parseStatus: 'ready'
      })) as never,
      classifier: async (messages) => {
        if (failure === 'changed') {
          // 模拟登记尚未刷新的原件变动。
          await makePdf(sourcePath, 3);
        } else {
          const batch = getFactChronologyView(caseId).batches[0];
          const revision = path.join(root, '.litigation_index', 'fact-chronology', caseId,
            batch.batchFolder, 'work', 'revisions', batch.revisionId);
          // 用临时同名目录令真实 render 写入报告失败。
          fs.mkdirSync(path.join(revision, `${batch.batchFolder}-案情大事记.md`));
        }
        return buildModelOutput([...new Set(messages[1].content.match(/B\d{6}/g) || [])]);
      },
      maxAttempts: 1
    });
    await assert.rejects(run, failure === 'changed' ? { code: 'SOURCE_CHANGED', statusCode: 409 } : { statusCode: 500 });
    const view = getFactChronologyView(caseId);
    const batch = view.batches[0];
    assert.equal(view.status, 'failed');
    assert.equal(batch.status, 'failed');
    assert.match(batch.error || '', failure === 'changed' ? /原 PDF 摘要发生变化/ : /生成候选事实投影失败/);
    assert.ok(!batch.error?.includes(root));
    assert.deepEqual(batch.validation?.errors, []);
    assert.equal(batch.exportAvailable, false);
    assert.equal(batch.excerpts?.[0].literal_text, '补充协议');
    assert.equal(batch.excerpts?.[0].source_citation?.ref, null);
    assert.equal(batch.excerpts?.[0].source_citation?.document_id, null);
  }
});

test('候选引用按本案登记及摘要核实，兼容旧元数据且不覆盖处理中状态', async () => {
  const { caseId, documentId, sourcePath, relPath, batch } = await seedGovernanceCandidate('合成引用登记');
  const metaPath = path.join(root, '.litigation_index', 'fact-chronology', caseId,
    batch.batchFolder, 'work', 'revisions', batch.revisionId, 'workbench-meta.json');
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
  const readWith = (changes: Record<string, unknown>) => {
    fs.writeFileSync(metaPath, JSON.stringify({ ...meta, ...changes }));
    return getFactChronologyView(caseId).batches[0];
  };
  assert.equal(batch.excerpts?.[0].source_citation?.document_id, documentId);
  assert.equal(readWith({ candidateStatus: 'processing' }).status, 'blocked');
  const oldMeta = { candidateStatus: undefined, sourceDocumentId: undefined, sourceMtimeMs: undefined, sourceCtimeMs: undefined };
  const legacy = readWith(oldMeta);
  assert.equal(legacy.status, 'ready');
  assert.equal(legacy.excerpts?.[0].source_citation?.document_id, documentId);
  const other = await seedGovernanceCandidate('合成另一案');
  for (const changes of [
    { sourceDocumentId: '未登记' },
    { sourceDocumentId: other.documentId, sourceSha256: other.batch.sourceSha256 },
    { sourceSha256: '0'.repeat(64) }
  ]) {
    const citation = readWith(changes).excerpts?.[0].source_citation;
    assert.equal(citation?.ref, null);
    assert.equal(citation?.document_id, null);
    assert.equal(citation?.quote, '补充协议');
    assert.equal(citation?.page, 1);
  }
  const original = fs.readFileSync(sourcePath);
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(sourcePath, later, later);
  assert.equal(readWith({}).excerpts?.[0].source_citation?.document_id, documentId, '触碰时间但内容一致');
  assert.equal(readWith(oldMeta).excerpts?.[0].source_citation?.document_id, documentId);
  fs.renameSync(sourcePath, sourcePath + '.moved');
  assert.equal(readWith({}).excerpts?.[0].source_citation?.ref, null, '原路径已无文件');
  fs.renameSync(sourcePath + '.moved', sourcePath);
  const changed = Buffer.from(original);
  changed[changed.length - 1] ^= 1;
  fs.writeFileSync(sourcePath, changed);
  fs.utimesSync(sourcePath, later, later);
  assert.equal(readWith({}).excerpts?.[0].source_citation?.ref, null, '等长换件未登记');
  assert.equal(readWith(oldMeta).excerpts?.[0].source_citation?.ref, null, '旧批次更换原件');
  await makePdf(sourcePath, 3);
  assert.equal(readWith({}).excerpts?.[0].source_citation?.ref, null, '大小变化未登记');
  const replacement = await registerCaseFile(caseId, relPath, { previewOnly: true });
  assert.equal(replacement.document.id, documentId);
  assert.notEqual(replacement.document.sha256, batch.sourceSha256);
  const history = readWith({ candidateStatus: undefined });
  assert.equal(history.excerpts?.[0].source_citation?.ref, null);
  assert.equal(history.excerpts?.[0].source_citation?.document_id, null);
  assert.equal(history.excerpts?.[0].literal_text, '补充协议');
});

function allReviewChecklistTrue(): Record<string, boolean> {
  return Object.fromEntries(FACT_CHRONOLOGY_REVIEW_CHECKLIST.map((item) => [item.key, true]));
}

test('候选质量门禁：虚构归属的 statement_made 触发模型格式重试，不自动补前缀伪装', async () => {
  const { batch, getModelCalls } = await seedGovernanceCandidate('事实治理归属重试', (blockIds) => {
    const invalid = JSON.parse(buildModelOutput(blockIds)) as { facts: Array<Record<string, unknown>> };
    invalid.facts[0].proof_scope = 'statement_made';
    invalid.facts[0].statement = '甲方为合成甲。';
    return JSON.stringify(invalid);
  });
  assert.equal(getModelCalls(), 2, '首次缺少真实归属应被拒绝并要求重试');
  assert.equal(batch.reviewed, false);
  assert.equal(batch.facts?.some((fact) => fact.statement.startsWith('材料记载：')), false);
  assert.equal(batch.facts?.[0]?.statement, '《补充协议》载明甲方为合成甲。');
});

test('单批事实治理：真实清单复核→独立二次确认封存→仅封存后导出确认版', async () => {
  const { caseId, documentId, batch } = await seedGovernanceCandidate('事实治理成功');
  const folder = batch.batchFolder;
  const revisionId = batch.revisionId;
  const digest = batch.revisionDigest;
  assert.equal(batch.excerpts?.length, 2);
  for (const excerpt of batch.excerpts || []) {
    const citation = excerpt.source_citation;
    assert.ok(citation, '候选视图应派生统一来源引用');
    assert.equal(citation.document_id, documentId);
    assert.ok(citation.page === 1 || citation.page === 2, '按各原块物理页生成引用');
    assert.equal(citation.verification_status, 'text_read');
    assert.match(citation.ref || '', new RegExp(`^\\[\\[ref:${documentId}#page=${citation.page}\\|.+\\.pdf·P${citation.page}\\]\\]$`));
  }
  const validBody = {
    revisionId,
    expectedRevisionDigest: digest,
    reviewer: '合成复核律师',
    confirmation: FACT_CHRONOLOGY_REVIEW_CONFIRMATION,
    checklist: allReviewChecklistTrue(),
    notes: '合成夹具：已逐项复核'
  };

  await assert.rejects(
    () => reviewFactChronology(caseId, folder, { ...validBody, checklist: { ...allReviewChecklistTrue(), legal_boundaries: false } }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FACT_REVIEW_CHECKLIST_INCOMPLETE'
  );
  await assert.rejects(
    () => reviewFactChronology(caseId, folder, { ...validBody, expectedRevisionDigest: '0'.repeat(64) }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FACT_REVISION_STALE'
  );
  await assert.rejects(
    () => exportFactChronologyBatch(caseId, folder, revisionId, digest, 'json'),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FACT_NOT_FINALIZED'
  );
  assert.equal(getFactChronologyView(caseId).batches[0].reviewed, false);

  const reviewed = await reviewFactChronology(caseId, folder, validBody);
  assert.equal(reviewed.reviewed, true);
  assert.equal(reviewed.reviewer, '合成复核律师');
  assert.equal(reviewed.revisionDigest, digest);
  const afterReview = getFactChronologyView(caseId).batches[0];
  assert.equal(afterReview.reviewStatus, 'reviewed');
  assert.equal(afterReview.reviewed, true);
  assert.equal(afterReview.finalized, false);
  assert.equal(afterReview.exportAvailable, false, '只有复核、尚未封存时不得导出');
  assert.equal(afterReview.reviewedBy, '合成复核律师');

  await assert.rejects(
    () => finalizeFactChronology(caseId, folder, { revisionId, expectedRevisionDigest: digest } as never),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FACT_FINALIZE_CONFIRM_REQUIRED'
  );
  const finalized = await finalizeFactChronology(caseId, folder, {
    revisionId, expectedRevisionDigest: digest, confirm: true
  });
  assert.equal(finalized.finalized, true);
  assert.equal(finalized.status, 'ready');
  assert.match(finalized.publicationDigest, /^[a-f0-9]{64}$/);

  const afterFinalize = getFactChronologyView(caseId).batches[0];
  assert.equal(afterFinalize.reviewStatus, 'finalized');
  assert.equal(afterFinalize.finalized, true);
  assert.equal(afterFinalize.reviewed, true);
  assert.equal(afterFinalize.exportAvailable, true);
  assert.equal(afterFinalize.confirmedExportAvailable, true);
  assert.equal(afterFinalize.revisionDigest, digest);
  assert.equal(afterFinalize.publicationDigest, finalized.publicationDigest);

  const revisionAbs = path.join(root, '.litigation_index', 'fact-chronology', caseId, folder, 'work', 'revisions', revisionId);
  assert.equal(fs.existsSync(path.join(revisionAbs, 'content_review.json')), true);
  assert.equal(fs.existsSync(path.join(root, '.litigation_index', 'fact-chronology', caseId, folder, 'output', 'current.json')), true);

  const jsonExport = await exportFactChronologyBatch(caseId, folder, revisionId, digest, 'json');
  assert.match(jsonExport.fileName, /\.json$/);
  assert.equal(jsonExport.revisionDigest, digest);
  assert.equal(jsonExport.publicationDigest, finalized.publicationDigest);
  const bundle = JSON.parse(jsonExport.content.toString('utf-8')) as Record<string, any>;
  assert.equal(bundle.exportKind, 'fact-chronology-confirmed-batch');
  assert.equal(bundle.revisionId, revisionId);
  assert.equal(bundle.revisionDigest, digest);
  assert.equal(bundle.publicationDigest, finalized.publicationDigest);
  assert.equal(bundle.review.reviewer, '合成复核律师');
  assert.equal(bundle.review.attestation, 'self_attested_local');
  assert.equal(bundle.review.identityVerified, false);
  assert.equal(bundle.facts.length, 2);
  assert.equal(bundle.excerpts.length, 2);
  assert.equal(bundle.persons.length, 2);
  assert.equal(bundle.chronology.events.length, 2);
  assert.equal(Array.isArray(bundle.relations), true);
  assert.equal(bundle.coverage.counts.total, 2);
  assert.equal(bundle.sourceCitationContract.totalExcerpts, 2);
  assert.equal(bundle.sourceCitationContract.clickableRefs, 2);
  assert.equal(bundle.excerpts[0].source_citation.document_id, documentId);
  assert.match(bundle.excerpts[0].source_citation.ref, new RegExp(`^\\[\\[ref:${documentId}#page=1\\|`));
  assert.ok(Array.isArray(bundle.validation.errors) && bundle.validation.errors.length === 0);
  assert.ok(String(bundle.report).includes('案情大事记'));
  assert.equal(JSON.stringify(bundle).includes(root), false, '确认版导出不得含内部绝对目录');

  const markdownExport = await exportFactChronologyBatch(caseId, folder, revisionId, digest, 'markdown');
  assert.match(markdownExport.fileName, /\.md$/);
  const markdownText = markdownExport.content.toString('utf-8');
  assert.match(markdownText, /> 复核声明：本确认版为律师本机自署复核记录（复核人：合成复核律师；复核时间：.+），不等同于账号、执业身份或电子签章认证。/);
  assert.ok(markdownText.endsWith(bundle.report), '自署声明后应保留封存报告原文');

  await assert.rejects(
    () => finalizeFactChronology(caseId, folder, { revisionId, expectedRevisionDigest: digest, confirm: true }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FACT_ALREADY_FINALIZED'
  );

  const auditRaw = fs.readFileSync(
    path.join(root, '.litigation_index', 'fact-chronology', caseId, 'workbench-audit.jsonl'),
    'utf-8'
  ).trim();
  const audit = auditRaw.split(/\r?\n/).map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.ok(audit.some((row) => row.action === 'review' && row.outcome === 'success'));
  assert.ok(audit.some((row) => row.action === 'finalize' && row.outcome === 'success'));
  assert.ok(audit.some((row) => row.action === 'export' && row.outcome === 'success'));
  assert.ok(audit.some((row) => row.outcome === 'failed' && row.code === 'FACT_REVISION_STALE'));
  assert.equal(auditRaw.includes(root), false, '审计日志不得含本机绝对路径');
});

test('partial 事实批次可复核/封存/导出，确认版 JSON 与 Markdown 保留 partial 与 warnings', async () => {
  const { caseId, batch } = await seedGovernanceCandidate('事实治理部分待核');
  const folder = batch.batchFolder;
  const revisionId = batch.revisionId;
  const revisionAbs = path.join(root, '.litigation_index', 'fact-chronology', caseId, folder, 'work', 'revisions', revisionId);
  const excerptsPath = path.join(revisionAbs, 'excerpts.jsonl');
  const excerpts = fs.readFileSync(excerptsPath, 'utf-8').trim().split(/\r?\n/).map((line) => JSON.parse(line) as Record<string, unknown>);
  excerpts[0].verification_status = 'unresolved';
  fs.writeFileSync(excerptsPath, excerpts.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf-8');
  const metaPath = path.join(revisionAbs, 'workbench-meta.json');
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, any>;
  meta.validation = { ...(meta.validation || {}), status: 'partial', errors: [], warnings: ['Q1: 原文或原件待核'] };
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8');

  const partialView = getFactChronologyView(caseId).batches.find((item) => item.batchFolder === folder);
  assert.ok(partialView);
  assert.equal(partialView.status, 'partial');
  assert.equal(partialView.reviewed, false);
  assert.ok((partialView.validation?.warnings || []).length > 0, 'partial 候选应带待核提示');
  const digest = partialView.revisionDigest;
  await assert.rejects(
    () => exportFactChronologyBatch(caseId, folder, revisionId, digest, 'json'),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FACT_NOT_FINALIZED'
  );

  await reviewFactChronology(caseId, folder, {
    revisionId,
    expectedRevisionDigest: digest,
    reviewer: '合成部分复核律师',
    confirmation: FACT_CHRONOLOGY_REVIEW_CONFIRMATION,
    checklist: allReviewChecklistTrue(),
    notes: '已知悉 partial 待核项'
  });
  const finalized = await finalizeFactChronology(caseId, folder, {
    revisionId, expectedRevisionDigest: digest, confirm: true
  });
  assert.equal(finalized.finalized, true);
  assert.equal(finalized.status, 'partial', 'partial 批次封存后仍应标注 partial');
  const afterFinalize = getFactChronologyView(caseId).batches.find((item) => item.batchFolder === folder);
  assert.ok(afterFinalize);
  assert.equal(afterFinalize.status, 'partial');
  assert.equal(afterFinalize.finalized, true);
  assert.equal(afterFinalize.exportAvailable, true);
  assert.ok((afterFinalize.validation?.warnings || []).length > 0, '封存后不得清除 warnings');

  const jsonExport = await exportFactChronologyBatch(caseId, folder, revisionId, digest, 'json');
  const bundle = JSON.parse(jsonExport.content.toString('utf-8')) as Record<string, any>;
  assert.equal(bundle.status, 'partial');
  assert.deepEqual(bundle.validation.errors, []);
  assert.ok(Array.isArray(bundle.validation.warnings) && bundle.validation.warnings.length > 0, '确认版导出不得剔除 warnings');
  assert.equal(bundle.review.attestation, 'self_attested_local');
  assert.equal(bundle.review.identityVerified, false);
  assert.equal(bundle.review.reviewer, '合成部分复核律师');

  const markdownExport = await exportFactChronologyBatch(caseId, folder, revisionId, digest, 'markdown');
  const markdownText = markdownExport.content.toString('utf-8');
  assert.match(markdownText, /当前修订状态为 partial（部分待核），封存不等于全部事实已核实；残余 warnings 仍保留。/);
  assert.match(markdownText, /本机自署复核记录/);
  assert.ok(markdownText.endsWith(bundle.report));
  assert.equal(markdownText.includes(root), false);
});

test('单批事实治理：复核后来源发生变化则摘要过期，拒绝封存且不能导出', async () => {
  const { caseId, batch } = await seedGovernanceCandidate('事实治理摘要过期');
  const folder = batch.batchFolder;
  const revisionId = batch.revisionId;
  const digest = batch.revisionDigest;
  await reviewFactChronology(caseId, folder, {
    revisionId,
    expectedRevisionDigest: digest,
    reviewer: '合成复核律师',
    confirmation: FACT_CHRONOLOGY_REVIEW_CONFIRMATION,
    checklist: allReviewChecklistTrue()
  });
  const revisionAbs = path.join(root, '.litigation_index', 'fact-chronology', caseId, folder, 'work', 'revisions', revisionId);
  fs.appendFileSync(path.join(revisionAbs, 'facts.jsonl'), '\n', 'utf-8');

  const stale = getFactChronologyView(caseId).batches[0];
  assert.notEqual(stale.revisionDigest, digest);
  assert.equal(stale.reviewed, false);
  assert.equal(stale.reviewStale, true);
  assert.equal(stale.reviewStatus, 'pending_lawyer');
  assert.equal(stale.exportAvailable, false);
  await assert.rejects(
    () => finalizeFactChronology(caseId, folder, { revisionId, expectedRevisionDigest: digest, confirm: true }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FACT_REVISION_STALE'
  );
  await assert.rejects(
    () => finalizeFactChronology(caseId, folder, { revisionId, expectedRevisionDigest: stale.revisionDigest, confirm: true }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FACT_NOT_REVIEWED'
  );
  assert.equal(getFactChronologyView(caseId).batches[0].reviewed, false);
});

test('R16/N16 识别尝试按 attemptId 持久记录：502 失败保留，重试成功标记已恢复，未授权零外呼零尝试', async () => {
  const created = createNewCase({ caseName: '合成尝试持久化测试案', causeOfAction: '买卖合同纠纷' });
  const caseId = created.profile.caseId;
  const relPath = '06_待确认收件箱/待人工复核归档/合成尝试测试.pdf';
  const sourcePath = path.join(created.rootPath, ...relPath.split('/'));
  await makePdf(sourcePath, 2);
  const registered = await registerCaseFile(caseId, relPath, { previewOnly: true });

  let parseCalls = 0;
  const blocked = await runFactChronologyForDocument(caseId, registered.document.id, {
    parseDocument: (async () => { parseCalls += 1; throw new Error('不应调用 OCR'); }) as never,
    classifier: null
  });
  assert.equal(blocked.status, 'blocked');
  assert.equal(parseCalls, 0, '未获授权或模型禁用时不得调用 OCR');
  assert.equal((getFactChronologyView(caseId).attempts || []).length, 0, '授权通过前不登记识别尝试');

  const failing = await runFactChronologyForDocument(caseId, registered.document.id, {
    parseDocument: (async () => { parseCalls += 1; throw new Error('合成网关 502'); }) as never,
    classifier: async () => '{}'
  }).then(() => null, (error) => error as Error);
  assert.ok(failing);
  assert.match(failing.message, /502/);
  const afterFail = getFactChronologyView(caseId).attempts || [];
  assert.equal(afterFail.length, 1);
  const failedAttempt = afterFail[0];
  assert.match(failedAttempt.attemptId, /^fact_[a-f0-9]{16}$/);
  assert.equal(failedAttempt.status, 'failed');
  assert.match(failedAttempt.message || '', /502/);

  // 模拟列表刷新只读取 view：失败尝试仍按原 attemptId 保留。
  const refreshed = getFactChronologyView(caseId);
  assert.equal(refreshed.attempts?.[0].attemptId, failedAttempt.attemptId);

  const fakeParse = async () => ({
    pages: [
      { pageNumber: 1, text: '补充协议\n签约日期：2024年5月21日\n甲方：合成甲\n乙方：合成乙', locatorType: 'physical_page' as const },
      { pageNumber: 2, text: '第一条 合成乙应于2024年5月25日前向合成甲支付60000元。', locatorType: 'physical_page' as const }
    ],
    pageCount: 2,
    parseMethod: 'mineru_ocr' as const,
    parseStatus: 'ready' as const,
    visualNotes: '合成 PRO 4000 OCR（测试注入）'
  });
  const classifier = async (messages: Array<{ role: string; content: string }>) => {
    const prompt = messages[1].content;
    const blockIds = Array.from(new Set(prompt.match(/B\d{6}/g) || []));
    return buildModelOutput(blockIds);
  };
  const success = await runFactChronologyForDocument(caseId, registered.document.id, {
    parseDocument: fakeParse as never,
    classifier,
    maxAttempts: 1
  });
  assert.equal(success.ok, true, success.message || JSON.stringify(success.validation));
  const afterSuccess = getFactChronologyView(caseId).attempts || [];
  assert.equal(afterSuccess.length, 2);
  const latest = afterSuccess[0];
  assert.notEqual(latest.attemptId, failedAttempt.attemptId);
  assert.equal(latest.status, 'completed');
  assert.equal(latest.recovered, true);
  assert.equal(latest.retriedFromAttemptId, failedAttempt.attemptId);
  assert.equal(latest.totalPages, 2);
  assert.deepEqual(latest.pageRange, { from: 1, to: 2 });
  assert.equal(afterSuccess.some((item) => item.attemptId === failedAttempt.attemptId && item.status === 'failed'), true, '旧失败尝试必须保留');
});
