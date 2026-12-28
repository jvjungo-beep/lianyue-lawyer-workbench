import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { PDFDocument } from 'pdf-lib';
import type { CaseProfileExtraction } from '../caseProfileExtractor.js';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-profile-pipeline-'));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers, updateCaseProfile } = await import('../caseManager.js');
const { closeDb, getCaseRow, getDb, updateSinglePageText } = await import('../db.js');
const { registerCaseFile } = await import('../wordEditor.js');
const { runCaseIncrementalOcr, OCR_MANIFEST_REL, OCR_LOG_REL } = await import('../caseOcrService.js');
const { CRIMINAL_REVIEW_ROOT } = await import('../criminalReviewExporter.js');
const { listTemplateGenerationRecords, templateGenerationRecordsDir } = await import('../templateRegistry.js');
const { extractCaseProfileFromMaterials } = await import('../caseProfileExtractor.js');
const {
  acceptProfileCandidate,
  listProfileCandidates,
  listProfileCandidateViews,
  rejectProfileCandidate,
  reopenProfileCandidate,
  writeProfileFieldManualEdits
} = await import('../profileCandidates.js');

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  removeTempDir(root);
});

function writeMaterial(caseRoot: string, relPath: string, content: string): void {
  const absPath = path.join(caseRoot, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, content, 'utf-8');
}

function extraction(overrides: Partial<CaseProfileExtraction>): CaseProfileExtraction {
  return { confidence: 0.9, ...overrides };
}

test('概况读取登记页和磁盘时只跳过本案转正清单的三类审查生成稿', async () => {
  const insert = getDb().prepare(`INSERT INTO temp_projects
    (id, name, original_file_name, original_sha256, original_file_path, temp_root_path,
     status, converted_case_id, converted_artifacts_json, created_at, updated_at)
    VALUES (?, '合成项目', '原件.txt', '合成摘要', '原件.txt', 'temp', 'converted', ?, ?, '2026-12-27', '2026-12-27')`);
  for (const registered of [true, false]) {
    const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成转正取材' + registered });
    const artifacts = ['original', 'redline', 'clean', 'report'].map(kind => ({
      kind, caseRelPath: `审查/${kind}.txt`
    }));
    const extra = ['审查/另行提交.txt', '其他/clean.txt'];
    for (const rel of [...artifacts.map(item => item.caseRelPath), ...extra]) {
      const original = rel === artifacts[0].caseRelPath;
      const text = original ? '合成甲区人民法院' : extra.includes(rel) ? '另行提交的合同' : '合成乙区人民法院';
      writeMaterial(rootPath, rel, '受理通知书。' + text);
      if (registered) await registerCaseFile(caseId, rel, { previewOnly: true });
    }
    insert.run(caseId, caseId, JSON.stringify(artifacts));
    insert.run(caseId + '-other', '另一案件', JSON.stringify([{ kind: 'clean', caseRelPath: extra[1] }]));
    const seen: string[] = [];
    const report = await extractCaseProfileFromMaterials(caseId, async ({ materials }) => {
      seen.push(materials.split('】')[0].slice(4));
      const court = materials.match(/合成[甲乙]区人民法院/)?.[0];
      return court ? extraction({ court }) : {};
    });
    assert.deepEqual(seen.sort(), [artifacts[0].caseRelPath, ...extra].sort());
    assert.equal(report.diskReadCount, registered ? 0 : 3);
    assert.equal(getCaseRow(caseId)?.profile.court, '合成甲区人民法院');
  }
});

test('M6-46 置信度为零的待定法院仍阻断后批案号，驳回后解除', async () => {
  const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成未决冲突' });
  const add = async (i: number, value: string) => {
    const file = i + '受理通知书.txt';
    writeMaterial(rootPath, file, '民事受理通知书。' + value);
    await registerCaseFile(caseId, file, { previewOnly: true });
  };
  const courts = ['北京市合成甲区人民法院', '上海市合成乙区人民法院'];
  for (const [i, court] of courts.entries()) await add(97 + i, court);
  const first = await extractCaseProfileFromMaterials(caseId, async ({ materials }) => {
    const court = courts.find(name => materials.includes(name))!;
    return extraction({ court, confidence: 0, evidence: [{ field: 'court', quote: court }] });
  });
  const ids = first.candidates.map(item => item.id);
  assert.equal(ids.length, 2);
  for (let i = 10; i < 15; i++) await add(i, '本案案号：（2028）沪0115民初728号');
  const next = () => extractCaseProfileFromMaterials(caseId, async () => extraction({}));
  for (const id of ids) {
    const report = await next();
    assert.equal(report.profile.caseNumber, '');
    if (id === ids[0]) assert.deepEqual(new Set(report.conflicts[0].candidates.map(c => c.id)), new Set(ids));
    assert.match(report.candidates.find(c => c.field === 'caseNumber')?.reason ?? '', /法院尚待确认/);
    rejectProfileCandidate(caseId, id);
  }
  assert.equal((await next()).profile.caseNumber, '(2028)沪0115民初728号');
});

test('M6-38 同路径恢复生成记录后，缺版本的旧候选须由现稿同页同时支持引文和取值', async () => {
  const old = '北京市合成旧区人民法院', fresh = '上海市合成新区人民法院';
  const notice = (court: string) => Packer.toBuffer(new Document({ sections: [{ children: [
    new Paragraph('受理通知书'),
    new Paragraph({ children: [new TextRun(court.slice(0, 4)), new TextRun(court.slice(4))] })
  ] }] }));
  const letter = await notice(old);
  const current = await notice(fresh);
  for (const keepKind of [true, false]) for (const independent of [false, true]) {
    const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成旧版未登记通知' });
    const relPath = '通知书.docx';
    const file = path.join(rootPath, relPath);
    fs.writeFileSync(file, independent ? current : letter);
    const run = (court: string) => extractCaseProfileFromMaterials(caseId, async ({ materials }) => {
      assert.ok(materials.includes(court));
      return extraction({ court, confidence: 0.28, evidence: [{ field: 'court', quote: court }] });
    });
    const id = (await run(independent ? fresh : old)).candidates[0].id;
    getDb().prepare("UPDATE case_profile_candidates SET source_kind=?, locator_type='line_range' WHERE id=?")
      .run(keepKind ? 'disk_preview' : '', id);
    const dir = templateGenerationRecordsDir(rootPath);
    fs.mkdirSync(dir, { recursive: true });
    const record = JSON.stringify({ id: caseId, caseId, registryVersion: 'test', templateSnapshot: [],
      inputsSnapshot: {}, createdAt: '2026-12-27', batchDirRelPath: '',
      outputFiles: [{ relPath, sha256: createHash('sha256').update(letter).digest('hex') }] });
    fs.writeFileSync(path.join(dir, 'legacy.json'), record);
    if (!independent) fs.writeFileSync(file, current);
    const view = () => listProfileCandidateViews(caseId).find(item => item.id === id)!;
    assert.equal(view().quoteVerified, independent);
    if (!independent) {
      assert.equal(view().sourceChanged, true);
      assert.equal(acceptProfileCandidate(caseId, id, { overwriteManual: true }).ok, false);
      getDb().prepare("UPDATE case_profile_candidates SET quote='受理通知书' WHERE id=?").run(id);
      assert.equal(acceptProfileCandidate(caseId, id).ok, false, '共同引文不能给旧院背书');
      assert.equal(getCaseRow(caseId)?.profile.court, '');
      const next = (await run(fresh)).candidates.find(item => item.value === fresh)!;
      assert.equal(view().sourceChanged, true);
      assert.ok(acceptProfileCandidate(caseId, next.id).ok);
    } else {
      const setPage = getDb().prepare('UPDATE case_profile_candidates SET page_number=? WHERE id=?');
      for (const page of [0, 2]) {
        setPage.run(page, id);
        assert.equal(acceptProfileCandidate(caseId, id).ok, false);
      }
      setPage.run(1, id);
      fs.writeFileSync(file, '受理通知书' + fresh);
      assert.equal(acceptProfileCandidate(caseId, id).ok, false, '损坏的 Word 不能当作纯文本');
      fs.writeFileSync(file, current);
      assert.ok(acceptProfileCandidate(caseId, id).ok);
    }
    assert.equal(getCaseRow(caseId)?.profile.court, fresh);
    assert.equal(fs.readFileSync(path.join(dir, 'legacy.json'), 'utf8'), record);
    assert.deepEqual(fs.readFileSync(file), current);
  }
});

test('M6-38 再现同号完整留痕后拒绝旧候选与等待中生成件，独立通知仍可用', async () => {
  for (const registered of [false, true]) for (const during of [false, true]) {
    const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成留痕恢复' });
    const relPath = '手续/旧所函.txt';
    const court = '合成旧区人民法院';
    const old = '程序所函。' + court;
    writeMaterial(rootPath, relPath, old);
    if (registered) await registerCaseFile(caseId, relPath, { previewOnly: true });
    const original = JSON.stringify([{ relPath }]);
    getDb().prepare(`INSERT INTO template_generation_records
      (id, case_id, registry_version, template_snapshot_json, inputs_snapshot_json, output_files_json, batch_dir_rel_path, created_at)
      VALUES (?, ?, 'test', '[]', '{}', ?, '', '2026-12-27')`).run(caseId, caseId, original);
    const dir = templateGenerationRecordsDir(rootPath);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'legacy.json');
    const legacy = JSON.stringify({ id: caseId, caseId, registryVersion: 'test', templateSnapshot: [],
      inputsSnapshot: {}, createdAt: '2026-12-27', batchDirRelPath: '手续',
      outputFiles: [{ relPath, sha256: createHash('sha256').update(old).digest('hex') }] });
    const first = await extractCaseProfileFromMaterials(caseId, async () => {
      if (during) fs.writeFileSync(file, legacy);
      return extraction({ court, confidence: during ? 0.99 : 0.35, evidence: [{ field: 'court', quote: court }] });
    });
    assert.equal(first.profile.court, '');
    if (during) assert.deepEqual(first.candidates, []);
    else {
      const id = first.candidates[0].id;
      fs.writeFileSync(file, legacy);
      assert.equal(acceptProfileCandidate(caseId, id, { overwriteManual: true }).ok, false);
      const stored = listProfileCandidateViews(caseId)[0];
      assert.equal(stored.sourceChanged, true);
      assert.equal(stored.quoteVerified, false);
      assert.equal(getCaseRow(caseId)?.profile.court, '');
    }
    const next = '上海市合成乙区人民法院';
    writeMaterial(rootPath, '通知书.txt', '受理通知书。' + next);
    const report = await extractCaseProfileFromMaterials(caseId, async () => extraction({ court: next }));
    assert.equal(report.profile.court, next);
    assert.deepEqual(report.conflicts, []);
    assert.deepEqual(report.candidates, []);
    assert.equal(fs.readFileSync(file, 'utf8'), legacy);
    assert.equal(getDb().prepare('SELECT output_files_json FROM template_generation_records WHERE case_id=?')
      .get(caseId)?.output_files_json, original);
  }
});


test('概况在取材限额和案号聚类前排除本案原出件，保留异目录、换稿与独立通知', async () => {
  const record = getDb().prepare(`INSERT INTO template_generation_records
    (id, case_id, registry_version, template_snapshot_json, inputs_snapshot_json, output_files_json, batch_dir_rel_path, created_at)
    VALUES (?, ?, 'test', '[]', '{}', ?, '', '2026-12-27')`);
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  const old = '委托合同。案号：（2026）沪0115民初123号，合成旧区人民法院。';
  const notice = '受理通知书，合成新区人民法院已受理。';
  for (const registered of [false, true]) {
    const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成出件取材' + registered });
    const files = Array.from({ length: 10 }, (_, index) => ({
      relPath: `手续/${index}委托合同.txt`, sha256: digest(old)
    }));
    for (const file of files) {
      writeMaterial(rootPath, file.relPath, old);
      if (registered) await registerCaseFile(caseId, file.relPath, { previewOnly: true });
    }
    const outputs = [...files, { ...files[1], sha256: digest('另一批次') }, { relPath: '受理通知书.txt' }];
    record.run(caseId, caseId, JSON.stringify(outputs));
    record.run(caseId + '-other', '另一案件', JSON.stringify([{ relPath: '受理通知书.txt', sha256: digest(notice) }]));
    const expected = [files[0].relPath, '其他/0委托合同.txt', '受理通知书.txt'];
    for (const rel of expected) writeMaterial(rootPath, rel, notice);
    if (registered) await registerCaseFile(caseId, expected[2], { previewOnly: true });
    const seen: string[] = [];
    const report = await extractCaseProfileFromMaterials(caseId, async ({ materials }) => {
      seen.push(materials.split('】')[0].slice(4));
      return extraction({ court: '合成新区人民法院' });
    });
    assert.deepEqual(seen.sort(), expected.sort());
    assert.equal(report.profile.court, '合成新区人民法院');
    assert.equal(report.profile.caseNumber, '');
    assert.deepEqual(report.candidates, []);
    assert.equal(report.truncated, false);
    assert.equal(getDb().prepare('SELECT output_files_json FROM template_generation_records WHERE case_id = ?')
      .get(caseId)?.output_files_json, JSON.stringify(outputs));
  }
});

test('概况只读合规旧 JSON 留痕，损坏的同 ID 本机记录不遮蔽它，也不触发回填', async () => {
  for (const broken of [false, true]) {
    const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成旧留痕' + broken });
    const id = 'legacy-' + caseId;
    const dir = templateGenerationRecordsDir(rootPath);
    fs.mkdirSync(dir, { recursive: true });
    const relPath = '手续/所函.txt';
    const text = '受理通知书。合成旧区人民法院。（2026）沪0115民初123号。';
    const sha256 = createHash('sha256').update(text).digest('hex');
    const output = { relPath, sha256, kind: 'law_firm_letter', role: '所函', fileName: '所函.txt' };
    const record = JSON.stringify({ id, caseId, registryVersion: 'test', templateSnapshot: [], inputsSnapshot: {},
      createdAt: '2026-12-27', batchDirRelPath: '手续',
      outputFiles: broken ? [null, output, { relPath: '原件/所函.txt', sha256: '无摘要' }] : [output] });
    const file = path.join(dir, 'legacy.json');
    fs.writeFileSync(file, record);
    fs.writeFileSync(path.join(dir, 'unreadable.json'), '{');
    writeMaterial(rootPath, relPath, text);
    writeMaterial(rootPath, '原件/所函.txt', '受理通知书。合成新区人民法院。');
    if (broken) getDb().prepare(`INSERT INTO template_generation_records
      (id, case_id, registry_version, template_snapshot_json, inputs_snapshot_json, output_files_json, batch_dir_rel_path, created_at)
      VALUES (?, ?, 'test', '[]', '{}', '{', '', '2026-12-27')`).run(id, caseId);
    const rows = () => getDb().prepare('SELECT * FROM template_generation_records WHERE case_id = ?').all(caseId);
    const before = rows();
    const seen: string[] = [];
    const result = await extractCaseProfileFromMaterials(caseId, async ({ materials }) => {
      seen.push(materials.split('】')[0].slice(4));
      return {};
    });
    assert.deepEqual(seen, ['原件/所函.txt']);
    assert.equal(result.profile.caseNumber, '');
    assert.deepEqual(rows(), before);
    assert.equal(fs.readFileSync(file, 'utf8'), record);
  }
});

test('M6-38 登记与磁盘在打开留痕前后均排除坏项遮蔽的旧所函，提取不回填', async () => {
  for (const registered of [false, true]) for (const openFirst of [false, true]) {
    const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成旧所函' });
    const old = '所函。合成旧区人民法院。';
    const outputs = Array.from({ length: 8 }, (_, i) => ({
      relPath: `手续/${i}所函.txt`, sha256: createHash('sha256').update(old).digest('hex')
    }));
    const dir = templateGenerationRecordsDir(rootPath);
    fs.mkdirSync(dir, { recursive: true });
    const legacy = JSON.stringify({ id: caseId, caseId, registryVersion: 'test', templateSnapshot: [],
      inputsSnapshot: {}, createdAt: '2026-12-27', batchDirRelPath: '手续', outputFiles: outputs });
    const file = path.join(dir, 'legacy.json');
    fs.writeFileSync(file, legacy);
    for (const { relPath } of outputs) {
      writeMaterial(rootPath, relPath, old);
      if (registered) await registerCaseFile(caseId, relPath, { previewOnly: true });
    }
    const notice = '受理通知书。合成新区人民法院。';
    writeMaterial(rootPath, outputs[0].relPath, notice);
    writeMaterial(rootPath, '通知.txt', notice);
    if (registered) await registerCaseFile(caseId, '通知.txt', { previewOnly: true });
    getDb().prepare(`INSERT INTO template_generation_records
      (id, case_id, registry_version, template_snapshot_json, inputs_snapshot_json, output_files_json, batch_dir_rel_path, created_at)
      VALUES (?, ?, 'test', '[]', '{}', ?, '', '2026-12-27')`)
      .run(caseId, caseId, JSON.stringify([null, {}, { ...outputs[1], sha256: '坏摘要' }]));
    if (openFirst) listTemplateGenerationRecords(caseId, rootPath);
    const rows = () => getDb().prepare('SELECT * FROM template_generation_records WHERE case_id = ?').all(caseId);
    const before = rows();
    const seen: string[] = [];
    const result = await extractCaseProfileFromMaterials(caseId, async ({ materials }) => {
      seen.push(materials.split('】')[0].slice(4));
      return extraction({ court: materials.includes(old) ? '合成旧区人民法院' : '合成新区人民法院' });
    });
    assert.deepEqual(rows(), before);
    assert.match(result.warnings.join(''), /本机留痕/);
    assert.deepEqual(seen.sort(), [outputs[0].relPath, '通知.txt'].sort());
    assert.equal(result.truncated, false);
    assert.equal(result.profile.court, '合成新区人民法院');
    assert.deepEqual(result.candidates, []);
    assert.equal(listTemplateGenerationRecords(caseId, rootPath)[0].outputFiles.length, outputs.length);
    assert.equal(fs.readFileSync(file, 'utf8'), legacy);
  }
});

test('六段管线：本地材料直写六字段并记录核验引文，响应补齐新字段', async () => {
  const created = createNewCase({ caseName: '管线直写测试案' });
  const caseId = created.profile.caseId;
  writeMaterial(
    created.rootPath,
    '02_我方提交材料/起诉状.txt',
    '民事起诉状：原告星海科技有限公司，被告远航物流有限公司。案号：（2026）沪0115民初123号。案由：运输合同纠纷。此致上海市浦东新区人民法院。'
  );
  const report = await extractCaseProfileFromMaterials(caseId, async () => extraction({
    caseNumber: '（2026）沪0115民初123号',
    court: '上海市浦东新区人民法院',
    causeOfAction: '运输合同纠纷',
    ourParties: ['星海科技有限公司'],
    opponentParties: ['远航物流有限公司'],
    evidence: [
      { field: 'caseNumber', quote: '（2026）沪0115民初123号' },
      { field: 'court', quote: '上海市浦东新区人民法院' }
    ]
  }));
  assert.equal(report.sourceDocumentCount, 1);
  assert.equal(report.diskReadCount, 1);
  assert.deepEqual(report.updatedFields, ['caseNumber', 'court', 'causeOfAction', 'ourParties', 'opponentParties']);
  assert.equal(report.profile.caseNumber, '（2026）沪0115民初123号');
  assert.equal(report.profile.court, '上海市浦东新区人民法院');
  assert.equal(report.profile.causeOfAction, '运输合同纠纷');
  assert.deepEqual(report.profile.ourParties.map((party) => party.name), ['星海科技有限公司']);
  assert.deepEqual(report.profile.opponentParties.map((party) => party.name), ['远航物流有限公司']);
  assert.deepEqual(report.sources.map((item) => item.field).sort(), ['caseNumber', 'court']);
  assert.deepEqual(report.candidates, []);
  assert.deepEqual(report.conflicts, []);
  assert.deepEqual(report.rejected, []);
  assert.equal(report.truncated, false);
  assert.match(report.message, /补充 5 项概况/);
});

test('两份未登记材料的相同法院逐份保留出处，数量与实际待确认列表一致', async () => {
  const created = createNewCase({ caseName: '虚构同值来源测试' });
  for (const name of ['甲', '乙']) {
    writeMaterial(created.rootPath, `卷/${name}起诉状.txt`, `民事起诉状\n原告：${name}公司\n此致示例人民法院`);
  }
  const report = await extractCaseProfileFromMaterials(created.profile.caseId, async ({ materials }) => ({
    court: '示例人民法院', confidence: 0.3,
    evidence: [{ field: 'court', quote: `原告：${materials.includes('甲公司') ? '甲' : '乙'}公司 此致示例人民法院` }]
  }));
  assert.match(report.message, /2 条候选待确认/);
  assert.equal(report.candidates.length, 2);
  for (const candidate of report.candidates) {
    assert.equal(candidate.quoteVerified, true);
    const content = fs.readFileSync(path.join(created.rootPath, candidate.source), 'utf8');
    assert.ok(content.replace(/\s/g, '').includes(candidate.quote.replace(/\s/g, '')));
  }
});

test('案号聚类保留已登记来源，根目录未登记材料不借用子卷同名文档 ID', async () => {
  const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成案号来源' });
  writeMaterial(rootPath, '子卷/起诉状.txt', '民事起诉状，原告甲公司');
  await registerCaseFile(caseId, '子卷/起诉状.txt', { previewOnly: true });
  writeMaterial(rootPath, '起诉状.txt', '本案案号：（2026）沪0115民初123号。');
  writeMaterial(rootPath, '传票.txt', '本案案号：（2026）沪0115民初456号。');
  const registered = await registerCaseFile(caseId, '传票.txt', { previewOnly: true });
  await extractCaseProfileFromMaterials(caseId, async () => extraction({}));
  const clusters = listProfileCandidates(caseId, 'pending').filter(item => item.sourceKind === 'case_number_cluster');
  assert.equal(clusters.length, 2);
  const local = clusters.find(item => item.source === '起诉状.txt');
  assert.equal(local?.docId, '');
  assert.match(local?.quote || '', /123号/);
  assert.equal(clusters.find(item => item.source === '传票.txt')?.docId, registered.document.id);
});

test('候选与引文逐值绑定，原窗支持但未单列引文的成员仍可直写', async () => {
  const created = createNewCase({ caseName: '虚构画像逐值核验', ourPosition: 'plaintiff' });
  writeMaterial(created.rootPath, '起诉状.txt', '原告：示例甲公司、示例乙公司。被告：示例丁公司。案由：买卖合同纠纷。此致示例甲区人民法院。');
  const report = await extractCaseProfileFromMaterials(created.profile.caseId, async () => extraction({
    court: '虚构丙区人民法院', causeOfAction: '买卖合同纠纷',
    ourParties: ['示例甲公司', '示例乙公司', '虚构丙公司'], opponentParties: ['示例丁公司'],
    evidence: [
      { field: 'court', quote: '示例甲区人民法院' },
      { field: 'ourParties', value: '示例甲公司', quote: '原告：示例甲公司' },
      { field: 'opponentParties', value: '示例丁公司', quote: '原告：示例甲公司' }
    ]
  }));
  assert.deepEqual(report.updatedFields, ['causeOfAction', 'ourParties']);
  assert.deepEqual(report.profile.ourParties.map(party => party.name), ['示例甲公司', '示例乙公司']);
  assert.deepEqual(report.sources.map(item => item.quote), ['原告：示例甲公司']);
  assert.deepEqual(report.candidates.map(item => item.value), ['虚构丙区人民法院', '虚构丙公司', '示例丁公司']);
  for (const candidate of report.candidates) {
    assert.equal(candidate.quote, '');
    assert.equal(candidate.quoteVerified, false);
    assert.match(candidate.reason || '', candidate.value === '示例丁公司' ? /引文.*不对应/ : /原文窗口未包含/);
  }
});

test('同字段的多条引文按实际值匹配，案号沿用 OCR 归一，材料名不算原窗', async () => {
  const created = createNewCase({ caseName: '虚构逐条引文', ourPosition: 'plaintiff' });
  writeMaterial(created.rootPath, '虚构丙区人民法院起诉状.txt',
    '民事起诉状。案号：（2026）沪O115民初123号。原告：甲公司、乙公司。此致上海市浦东新区人民法院。');
  const report = await extractCaseProfileFromMaterials(created.profile.caseId, async () => extraction({
    caseNumber: '（2026）沪0115民初123号', court: '虚构丙区人民法院', ourParties: ['甲公司', '乙公司'],
    evidence: [
      { field: 'ourParties', value: '乙公司', quote: '乙公司' },
      { field: 'ourParties', value: '甲公司', quote: '原告：甲公司' }
    ]
  }));
  assert.deepEqual(report.updatedFields, ['caseNumber', 'ourParties']);
  assert.deepEqual(report.sources.map(item => item.quote), ['原告：甲公司', '乙公司']);
  assert.equal(report.candidates[0].field, 'court');
  assert.match(report.candidates[0].reason || '', /原文窗口未包含/);
});

test('分类期间切换地位不发布旧分组，独立字段和重提后的新分组仍能直写', async () => {
  const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成地位切换', ourPosition: 'plaintiff' });
  writeMaterial(rootPath, '起诉状.txt', '原告：甲公司。被告：乙公司。此致示例人民法院。');
  const result = extraction({
    ourParties: ['甲公司'], opponentParties: ['乙公司'], partyRoles: { 甲公司: '原告', 乙公司: '被告' },
    court: '示例人民法院'
  });
  const report = await extractCaseProfileFromMaterials(caseId, async () => {
    updateCaseProfile(caseId, { ourPosition: 'defendant' });
    return result;
  });
  assert.match(report.message, /诉讼地位已变更.*重新提取/);
  assert.deepEqual(report.updatedFields, ['court']);
  assert.deepEqual(listProfileCandidates(caseId), []);
  const retry = await extractCaseProfileFromMaterials(caseId, async () => result);
  assert.deepEqual(retry.profile.ourParties.map(item => item.name), ['乙公司']);
  assert.deepEqual(retry.profile.opponentParties.map(item => item.name), ['甲公司']);
});

test('换件、重新登记或校对正文会使本轮旧取材失效，含无独立引文的直写及案号聚类', async () => {
  for (const change of ['before', 'during', 'reregister', 'correct', 'disk']) {
    const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成换件' + change });
    const file = '受理通知书.txt';
    writeMaterial(rootPath, file, '受理通知书。甲区人民法院。（2026）沪0115民初123号。');
    const doc = change === 'disk' ? undefined : (await registerCaseFile(caseId, file, { previewOnly: true })).document;
    const replace = () => writeMaterial(rootPath, file, '受理通知书。乙区人民法院。（2026）沪0115民初456号。');
    if (change === 'before') replace();
    let calls = 0;
    const report = await extractCaseProfileFromMaterials(caseId, async () => {
      calls++;
      if (change === 'correct') updateSinglePageText(doc!.id, 1, '乙区人民法院。');
      else replace();
      if (change === 'reregister') assert.equal((await registerCaseFile(caseId, file, { previewOnly: true })).document.id, doc!.id);
      return extraction({ court: '甲区人民法院' });
    });
    assert.equal(calls, change === 'before' ? 0 : 1, change);
    assert.match(report.message, /重新提取/);
    assert.deepEqual(report.updatedFields, []);
    assert.deepEqual(report.candidates, []);
    assert.equal(getCaseRow(caseId)?.profile.court, '');
    assert.equal(getCaseRow(caseId)?.profile.caseNumber, '');
  }
});

test('概况核对自动稿对应的源 PDF，换件后不直写或采纳，独立人工稿仍可读', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const old = await pdf.save();
  pdf.addPage();
  const next = await pdf.save();
  for (const when of ['before', 'registered', 'during', 'accept', 'manual']) {
    const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成自动稿' + when });
    const source = '卷/受理通知书.pdf';
    const original = path.join(rootPath, source);
    fs.mkdirSync(path.dirname(original), { recursive: true });
    fs.writeFileSync(original, old);
    const court = '合成甲区人民法院';
    const ocr = await runCaseIncrementalOcr(caseId, { folderRelPath: '卷', selectedPaths: [source] }, {
      parsePdf: async () => ({ markdown: '受理通知书。' + court, pageCount: 1 })
    });
    const md = ocr.summary.entries[0].outputRelPath;
    if (when === 'registered' || when === 'accept') await registerCaseFile(caseId, md, { previewOnly: true });
    if (when === 'manual') fs.appendFileSync(path.join(rootPath, md), '\n人工核对版');
    if (when !== 'during' && when !== 'accept') fs.writeFileSync(original, next);
    let calls = 0;
    const report = await extractCaseProfileFromMaterials(caseId, async ({ materials }) => {
      if (!materials.includes(court)) return {};
      calls++;
      if (when === 'during') fs.writeFileSync(original, next);
      return extraction({ court, confidence: when === 'accept' ? 0.3 : 0.95, evidence: [{ field: 'court', quote: court }] });
    });
    assert.equal(calls, ['before', 'registered'].includes(when) ? 0 : 1, when);
    assert.equal(report.profile.court, when === 'manual' ? court : '', when);
    assert.equal(report.candidates.length, when === 'accept' ? 1 : 0, when);
    if (when === 'accept') {
      const candidate = report.candidates[0];
      assert.equal(candidate.quoteVerified, true);
      fs.writeFileSync(original, next);
      assert.equal(listProfileCandidateViews(caseId)[0].quoteVerified, false);
      assert.equal(acceptProfileCandidate(caseId, candidate.id).ok, false);
      assert.equal(getCaseRow(caseId)?.profile.court, '');
      fs.writeFileSync(original, old);
      assert.equal(acceptProfileCandidate(caseId, candidate.id).ok, true);
    }
  }
});

test('M6-43 旧清单及缺清单核对来源头、正文位置和源件，换件不采纳，人工改稿独立', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const old = await pdf.save();
  pdf.addPage();
  const next = await pdf.save();
  for (const mode of ['missing', 'legacy', 'during', 'badPath', 'manual', 'legacyManual']) {
    const { profile: { caseId }, rootPath } = createNewCase({ caseName: '旧识别稿' + mode });
    const source = '卷/受理通知书.pdf';
    const original = path.join(rootPath, source);
    fs.mkdirSync(path.dirname(original), { recursive: true });
    fs.writeFileSync(original, old);
    const court = '合成旧区人民法院';
    const run = () => runCaseIncrementalOcr(caseId, { folderRelPath: '卷', selectedPaths: [source] }, {
      parsePdf: async () => ({ markdown: '受理通知书。' + court, pageCount: 1 })
    });
    const md = (await run()).summary.entries[0].outputRelPath;
    const file = path.join(rootPath, md);
    const manifest = path.join(rootPath, OCR_MANIFEST_REL);
    if (mode === 'manual' || mode === 'legacyManual') {
      if (mode === 'legacyManual') {
        const parsed = JSON.parse(fs.readFileSync(manifest, 'utf8'));
        delete parsed.entries[0].outputBasis;
        fs.writeFileSync(manifest, JSON.stringify(parsed));
      }
      fs.appendFileSync(file, '\n人工改版');
      fs.writeFileSync(original, next);
      await run();
      const versions = await extractCaseProfileFromMaterials(caseId, async () => extraction({ court, confidence: 0.3, evidence: [{ field: 'court', quote: court }] }));
      assert.ok(versions.candidates.some(item => item.source === md && item.quoteVerified));
      continue;
    }
    if (mode === 'legacy') {
      const parsed = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      delete parsed.entries[0].outputSha256;
      fs.writeFileSync(manifest, JSON.stringify(parsed));
      await registerCaseFile(caseId, md, { previewOnly: true });
    } else fs.renameSync(manifest, manifest + '.old');
    if (mode === 'badPath') fs.renameSync(file, path.join(path.dirname(file), '异名.md'));
    const report = await extractCaseProfileFromMaterials(caseId, async () => {
      if (mode === 'during') fs.writeFileSync(original, next);
      return extraction({ court, evidence: [{ field: 'court', quote: court }], confidence: mode === 'during' || mode === 'badPath' ? 0.99 : 0.3 });
    });
    assert.equal(report.profile.court, '');
    if (mode === 'during' || mode === 'badPath') {
      assert.deepEqual(report.candidates, []);
      continue;
    }
    assert.equal(report.candidates[0].quoteVerified, true);
    fs.writeFileSync(original, next);
    assert.equal(listProfileCandidateViews(caseId)[0].quoteVerified, false);
    assert.equal(acceptProfileCandidate(caseId, report.candidates[0].id).ok, false);
    assert.equal((await extractCaseProfileFromMaterials(caseId, async () => extraction({ court }))).profile.court, '');
  }
});

test('M6-43 自动稿格式变动、待核附注与恢复旧版不能证明人工改正文', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const old = await pdf.save();
  pdf.addPage();
  const next = await pdf.save();
  const a = '合成甲区人民法院';
  const b = '合成乙区人民法院';
  for (const registered of [false, true]) for (const mode of [
    'restore', 'restoreLegacy', 'format', 'legacyFormat', 'missing', 'note', 'edit', 'editLegacy', 'blankCurrent',
    'restorePreface', 'missingPreface', 'bodyNote', 'legacyGap', 'legacyNote', 'rewrite'
  ]) {
    const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成来源' + mode });
    const source = '卷/受理通知书.pdf';
    const original = path.join(rootPath, source);
    fs.mkdirSync(path.dirname(original), { recursive: true });
    fs.writeFileSync(original, old);
    const run = (court: string) => runCaseIncrementalOcr(caseId, { folderRelPath: '卷', selectedPaths: [source] }, {
      parsePdf: async () => ({ markdown: '通知书。' + court, pageCount: 1 })
    });
    const md = (await run(a)).summary.entries[0].outputRelPath;
    const file = path.join(rootPath, md);
    const auto = fs.readFileSync(file, 'utf8');
    const manifest = path.join(rootPath, OCR_MANIFEST_REL);
    if (mode !== 'blankCurrent') fs.writeFileSync(original, next);
    if (mode.startsWith('restore')) await run(b);
    if (mode.startsWith('missing') || mode === 'blankCurrent') fs.renameSync(manifest, manifest + '.old');
    if (/legacy/i.test(mode)) {
      const parsed = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      delete parsed.entries[0].outputBasis;
      fs.writeFileSync(manifest, JSON.stringify(parsed));
    }
    const pending = '人工校对，待核。\n';
    const text = mode.endsWith('Preface') ? pending + auto
      : mode === 'legacyGap' ? auto.replace('\n\n', '\n\n\n')
      : mode === 'rewrite' ? '受理通知书。' + b
      : mode === 'bodyNote' || mode === 'legacyNote' ? auto.replace('通知书。', pending + '通知书。')
      : mode.startsWith('edit') ? auto.replace(a, b)
      : mode.startsWith('restore') ? auto
      : mode === 'note' ? auto + '\n人工校对，待核。'
      : '\ufeff \n' + auto.replaceAll('\n', '\r\n');
    fs.writeFileSync(file, text);
    if (registered) await registerCaseFile(caseId, md, { previewOnly: true });
    const result = await extractCaseProfileFromMaterials(caseId, async ({ materials }) => {
      const court = [a,b].find(c => materials.includes(c));
      return court ? extraction({ court, evidence: [{ field: 'court', quote: court }] }) : extraction({});
    });
    assert.equal(result.profile.court, mode === 'rewrite' || mode.startsWith('edit') ? b : mode === 'blankCurrent' ? a : '', mode);
    assert.deepEqual(result.candidates, [], mode);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
});

test('M6-43 旧版整稿摘要保留正文内部空白和折行的来源约束，换件不能直写或采纳', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const one = await pdf.save();
  pdf.addPage();
  const two = await pdf.save();
  const court = '合成甲区人民法院';
  for (const registered of [false, true]) for (const mode of ['blank', 'wrap', 'multi', 'invisible', 'pending', 'during', 'candidate', 'reviewed', 'changed']) {
    const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成格式' + mode });
    const source = '卷/受理通知书.pdf';
    const original = path.join(rootPath, source);
    fs.mkdirSync(path.dirname(original), { recursive: true });
    fs.writeFileSync(original, one);
    const { summary } = await runCaseIncrementalOcr(caseId, { folderRelPath: '卷', selectedPaths: [source] }, {
      parsePdf: async () => ({ markdown: court + '\n受理通知书\n经审查，现已受理。\n说明仅供参考。', pageCount: 1 })
    });
    const md = summary.entries[0].outputRelPath;
    const file = path.join(rootPath, md);
    const src = fs.readFileSync(file, 'utf8');
    const manifest = path.join(rootPath, OCR_MANIFEST_REL);
    const parsed = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    delete parsed.entries[0].outputBasis;
    const old = JSON.stringify(parsed);
    fs.writeFileSync(manifest, old);
    const blank = src.replace(court, court + '\n');
    const other = '合成乙区人民法院';
    const current = mode === 'changed' ? other : court;
    const text = mode === 'changed' ? src.replace(court, other)
      : mode === 'wrap' ? src.replace('审查', '审\n查')
      : mode === 'invisible' ? blank.replace('审查', '审\u200b查').replace('仅供', '仅\u2060供')
      : mode === 'multi' ? src.replace('审查', '审\n查').replace('仅供', '仅\n供')
      : mode === 'reviewed' ? blank + '\n已人工核对，已确认。'
      : mode === 'pending' ? blank + '\n尚待复核。'
      : mode === 'during' ? blank.replace('审查', '审　查').replaceAll('\n', '\r\n') : blank;
    fs.writeFileSync(file, text);
    if (registered) await registerCaseFile(caseId, md, { previewOnly: true });
    if (mode !== 'candidate' && mode !== 'during') fs.writeFileSync(original, two);
    const report = await extractCaseProfileFromMaterials(caseId, async ({ materials }) => {
      if (!materials.includes(current)) return extraction({});
      if (mode === 'during') fs.writeFileSync(original, two);
      return extraction({ court: current, confidence: mode === 'candidate' ? 0.35 : 0.96,
        evidence: [{ field: 'court', quote: current }] });
    });
    assert.equal(report.profile.court, ['changed', 'reviewed'].includes(mode) ? current : '', mode);
    if (mode === 'candidate') {
      const id = report.candidates[0].id;
      fs.writeFileSync(original, two);
      assert.equal(listProfileCandidateViews(caseId)[0].quoteVerified, false);
      assert.equal(acceptProfileCandidate(caseId, id).ok, false);
      assert.equal(getCaseRow(caseId)?.profile.court, '');
      fs.writeFileSync(original, one);
      assert.equal(acceptProfileCandidate(caseId, id).ok, true);
    } else if (report.profile.court === '') {
      assert.deepEqual(report.candidates, []);
      assert.match(report.warnings.join(' '), /源 PDF/);
    }
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.equal(fs.readFileSync(manifest, 'utf8'), old);
  }
});

test('机器头和识别日志的案号不作依据，OCR 正文保留实际行号和登记核验', async () => {
  for (const registered of [true, false]) {
    const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成来源头' + registered });
    const source = '卷/（2026）沪0115民初123号受理通知书.pdf';
    const pdf = await PDFDocument.create();
    pdf.addPage();
    fs.mkdirSync(path.join(rootPath, '卷'));
    fs.writeFileSync(path.join(rootPath, source), await pdf.save());
    const court = '合成甲区人民法院';
    const run = await runCaseIncrementalOcr(caseId, { folderRelPath: '卷', selectedPaths: [source] }, {
      parsePdf: async () => ({ markdown: '受理通知书。' + court, pageCount: 1 })
    });
    const md = run.summary.entries[0].outputRelPath;
    if (registered) {
      await registerCaseFile(caseId, md, { previewOnly: true });
      await registerCaseFile(caseId, OCR_LOG_REL, { previewOnly: true });
    }
    const bodies: string[] = [];
    const report = await extractCaseProfileFromMaterials(caseId, async ({ materials }) => {
      bodies.push(materials.split('\n').slice(1).join('\n'));
      return extraction({ court, confidence: 0.3, evidence: [{ field: 'court', quote: court }] });
    });
    assert.equal(bodies.length, 1);
    assert.doesNotMatch(bodies[0], /OCR_SOURCE|123号|识别日志/);
    assert.equal(report.profile.caseNumber, '');
    assert.deepEqual(report.candidates.map(item => item.field), ['court']);
    const [candidate] = listProfileCandidateViews(caseId);
    assert.equal(candidate.startLine, 3);
    assert.equal(candidate.quoteVerified, true);
    assert.equal(acceptProfileCandidate(caseId, candidate.id).ok, true);
  }
});

test('按本案批次排除刑事分析与过程文件，保留批次外同名件、同目录独立材料和普通日志同名件', async () => {
  const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成旧批次' });
  const dir = `${CRIMINAL_REVIEW_ROOT}/阶段/旧批次`;
  const analysis = '合成乙区人民法院，待核实案号（2026）沪0115民初123号。';
  const report = `${dir}/辩护要点.md`;
  const progress = `${dir}/_阅卷进度.md`;
  writeMaterial(rootPath, `${dir}/_run.json`, JSON.stringify({
    caseId, schemaVersion: 1, runId: 'virtual', outputDir: dir, generatedFilePaths: { defense: report },
    generatedSha256: { [progress]: createHash('sha256').update(analysis).digest('hex') }, summary: analysis
  }));
  for (const file of [report, progress, `${dir}/scope.json`, `${dir}/source-sha.json`]) writeMaterial(rootPath, file, analysis);
  await registerCaseFile(caseId, report, { previewOnly: true });
  const originals = ['材料/辩护要点.md', `${dir}/受理通知书.txt`, OCR_LOG_REL];
  for (const file of originals) writeMaterial(rootPath, file, '受理通知书，合成甲区人民法院。');
  const seen: string[] = [];
  const extracted = await extractCaseProfileFromMaterials(caseId, async ({ materials }) => {
    seen.push(materials.split('】')[0].slice(4));
    return extraction({ court: materials.includes('合成乙') ? '合成乙区人民法院' : '合成甲区人民法院' });
  });
  assert.deepEqual(seen.sort(), originals.sort());
  assert.equal(extracted.profile.caseNumber, '');
  assert.equal(extracted.profile.court, '合成甲区人民法院');
});

test('低置信度只生成候选不直写，候选附待确认原因', async () => {
  const created = createNewCase({ caseName: '管线低置信测试案' });
  const caseId = created.profile.caseId;
  writeMaterial(created.rootPath, '起诉状.txt', '本院系低置信人民法院审理。');
  const report = await extractCaseProfileFromMaterials(caseId, async () => extraction({
    court: '低置信人民法院',
    confidence: 0.4,
    evidence: [{ field: 'court', quote: '低置信人民法院' }]
  }));
  assert.deepEqual(report.updatedFields, []);
  assert.equal(report.profile.court, '');
  const courtCandidate = report.candidates.find((item) => item.field === 'court');
  assert.ok(courtCandidate);
  assert.equal(courtCandidate.status, 'pending');
  assert.match(courtCandidate.reason || '', /置信度不足/);
  assert.equal(courtCandidate.quoteVerified, true);
  assert.equal(courtCandidate.locatorLabel, '第1至1行');
  assert.equal(listProfileCandidates(caseId, 'pending').some((item) => item.field === 'court'), true);
});

test('手填账本锁定字段：不直写，候选保留且采纳命中 409', async () => {
  const created = createNewCase({ caseName: '管线手填锁定测试案' });
  const caseId = created.profile.caseId;
  writeProfileFieldManualEdits(caseId, {
    court: {
      value: '手动法院',
      source: 'manual_edit',
      decidedAt: '2026-01-01T00:00:00.000Z',
      decidedBy: 'workbench'
    }
  });
  writeMaterial(created.rootPath, '起诉状.txt', '此致候选人民法院。');
  const report = await extractCaseProfileFromMaterials(caseId, async () => extraction({
    court: '候选人民法院',
    evidence: [{ field: 'court', quote: '候选人民法院' }]
  }));
  assert.deepEqual(report.updatedFields, []);
  assert.equal(getCaseRow(caseId)?.profile.court, '');
  const candidate = report.candidates.find((item) => item.field === 'court');
  assert.ok(candidate);
  assert.match(candidate.reason || '', /手动修改/);
  const stored = listProfileCandidates(caseId, 'pending').find((item) => item.field === 'court');
  assert.ok(stored);
  const result = acceptProfileCandidate(caseId, stored!.id);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'manual_conflict');
});

test('跨材料冲突并列全部候选、不自动选边、不直写', async () => {
  const created = createNewCase({ caseName: '管线冲突测试案' });
  const caseId = created.profile.caseId;
  writeMaterial(created.rootPath, '材料A/起诉状.txt', '原告：甲公司。此致甲市第一人民法院。');
  writeMaterial(created.rootPath, '材料B/答辩状.txt', '答辩人：乙公司。此致甲市第二人民法院。');
  const report = await extractCaseProfileFromMaterials(caseId, async ({ materials }) => {
    const first = materials.includes('第一');
    return extraction({
      court: first ? '甲市第一人民法院' : '甲市第二人民法院',
      evidence: [{ field: 'court', quote: first ? '甲市第一人民法院' : '甲市第二人民法院' }]
    });
  });
  assert.deepEqual(report.updatedFields, []);
  assert.equal(report.profile.court, '');
  assert.equal(report.conflicts.length, 1);
  assert.equal(report.conflicts[0].field, 'court');
  assert.equal(report.conflicts[0].resolution, 'pending_manual');
  assert.equal(report.conflicts[0].candidates.length, 2);
  const storedCourt = report.candidates.filter((item) => item.field === 'court');
  assert.equal(storedCourt.length, 2);
  for (const candidate of storedCourt) assert.match(candidate.reason || '', /不一致/);
  const ids = new Set(storedCourt.map((item) => item.id));
  for (const candidate of report.conflicts[0].candidates) assert.ok(ids.has(candidate.id), '冲突候选 id 应映射为落库 id');
});

test('引文未逐字命中：进入 rejected、阻挡直写、候选不存引文', async () => {
  const created = createNewCase({ caseName: '管线引文测试案' });
  const caseId = created.profile.caseId;
  writeMaterial(created.rootPath, '起诉状.txt', '此致核验人民法院。');
  const report = await extractCaseProfileFromMaterials(caseId, async () => extraction({
    court: '核验人民法院',
    evidence: [{ field: 'court', quote: '并不存在的引文内容' }]
  }));
  assert.deepEqual(report.updatedFields, []);
  assert.equal(report.profile.court, '');
  assert.equal(report.rejected.length, 1);
  assert.equal(report.rejected[0].field, 'court');
  assert.match(report.rejected[0].reason, /未在|未.*命中/);
  const candidate = report.candidates.find((item) => item.field === 'court');
  assert.ok(candidate);
  assert.equal(candidate.quote, '');
  assert.equal(candidate.quoteVerified, false);
  assert.match(candidate.reason || '', /引文未逐字命中/);
});

test('按角色改分当事人仍核对原字段引文和失败，保留有据成员的来源', async () => {
  for (const { quote, value, issue } of [
    { quote: '原告：示例甲公司', value: '示例乙公司', issue: /不对应/ },
    { quote: '原告：示例甲公司', value: undefined, issue: /不对应/ },
    { quote: '原告：示例丁公司', value: '示例乙公司', issue: /未逐字命中/ },
    { quote: '被告：示例乙公司', value: '示例乙公司', issue: undefined }
  ]) {
    const { rootPath, profile: { caseId } } = createNewCase({ caseName: '合成角色改分', ourPosition: 'plaintiff' });
    writeMaterial(rootPath, '起诉状.txt', '原告：示例甲公司。被告：示例乙公司、示例丙公司。');
    const report = await extractCaseProfileFromMaterials(caseId, async () => extraction({
      opponentParties: ['示例乙公司', '示例丙公司'],
      partyRoles: { 示例乙公司: '原告', 示例丙公司: '原告' },
      evidence: [{ field: 'opponentParties', value, quote }]
    }));
    const written = getCaseRow(caseId)?.profile.ourParties.map(party => party.name);
    if (issue) {
      assert.ok(!written?.includes('示例乙公司'));
      const pending = report.candidates.find(item => item.value === '示例乙公司');
      assert.equal(pending?.field, 'ourParties');
      assert.match(pending?.reason || '', issue);
      assert.equal(pending?.quoteVerified, false);
      if (value) assert.deepEqual(written, ['示例丙公司']);
      assert.deepEqual(report.sources, []);
    } else {
      assert.deepEqual(written, ['示例乙公司', '示例丙公司']);
      assert.deepEqual(report.sources, [{ field: 'ourParties', source: '起诉状.txt', quote }]);
    }
  }
});

test('当事人角色按 ourPosition 归类，代称进 rejected', async () => {
  const created = createNewCase({ caseName: '管线角色测试案', ourPosition: 'plaintiff' });
  const caseId = created.profile.caseId;
  writeMaterial(created.rootPath, '起诉状.txt', '原告：上述被告。被告：星海科技有限公司。');
  const report = await extractCaseProfileFromMaterials(caseId, async () => extraction({
    ourParties: ['上述被告'],
    opponentParties: ['星海科技有限公司'],
    partyRoles: { 星海科技有限公司: '原告' }
  }));
  assert.ok(report.updatedFields.includes('ourParties'));
  assert.deepEqual(report.profile.ourParties.map((party) => party.name), ['星海科技有限公司']);
  assert.deepEqual(report.rejected.map((item) => item.value), ['上述被告']);
  assert.match(report.rejected[0].reason, /代称/);
});

test('驳回沉淀抑制重新抽取，恢复后可重新成为候选或直写', async () => {
  const created = createNewCase({ caseName: '管线驳回恢复测试案' });
  const caseId = created.profile.caseId;
  writeMaterial(created.rootPath, '起诉状.txt', '此致候选人民法院。');
  const first = await extractCaseProfileFromMaterials(caseId, async () => extraction({
    court: '候选人民法院',
    confidence: 0.4
  }));
  const candidate = first.candidates.find((item) => item.field === 'court');
  assert.ok(candidate);
  assert.equal(rejectProfileCandidate(caseId, candidate!.id)?.status, 'rejected');

  const second = await extractCaseProfileFromMaterials(caseId, async () => extraction({ court: '候选人民法院' }));
  assert.deepEqual(second.updatedFields, []);
  assert.equal(second.candidates.some((item) => item.field === 'court'), false, '驳回值在重新抽取时被抑制');
  assert.equal(getCaseRow(caseId)?.profile.court, '');

  assert.equal(reopenProfileCandidate(caseId, candidate!.id)?.status, 'pending');
  const third = await extractCaseProfileFromMaterials(caseId, async () => extraction({ court: '候选人民法院' }));
  assert.ok(third.updatedFields.includes('court'));
  assert.equal(third.profile.court, '候选人民法院');
});

test('案号聚类可在模型未给出案号时生成候选并直写；非诉/常法不抽案号', async () => {
  const created = createNewCase({ caseName: '管线聚类测试案' });
  const caseId = created.profile.caseId;
  writeMaterial(created.rootPath, '起诉状.txt', '本案案号：（2026）沪0115民初123号。此致上海市浦东新区人民法院。');
  const clusterReport = await extractCaseProfileFromMaterials(caseId, async () => extraction({}));
  assert.ok(clusterReport.updatedFields.includes('caseNumber'));
  assert.equal(clusterReport.profile.caseNumber, '(2026)沪0115民初123号');

  const retainer = createNewCase({ caseName: '常年顾问测试案', businessCategory: 'retainer' });
  writeMaterial(retainer.rootPath, '合同.txt', '合同编号：（2026）沪0115民初123号。甲方：星海科技有限公司。');
  const retainerReport = await extractCaseProfileFromMaterials(retainer.profile.caseId, async () => extraction({
    caseNumber: '（2026）沪0115民初123号'
  }));
  assert.equal(retainerReport.updatedFields.includes('caseNumber'), false);
  assert.equal(retainerReport.profile.caseNumber, '');
  assert.equal(retainerReport.candidates.some((item) => item.field === 'caseNumber'), false);
});

test('本地抽取链路不发起任何外部网络请求（C1 零外呼守卫）', async () => {
  const created = createNewCase({ caseName: '管线零外呼测试案' });
  const caseId = created.profile.caseId;
  writeMaterial(created.rootPath, '起诉状.txt', '此致零外呼人民法院。');
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error('抽取链路不应发起外部请求');
  };
  try {
    const report = await extractCaseProfileFromMaterials(caseId, async () => extraction({
      court: '零外呼人民法院',
      evidence: [{ field: 'court', quote: '零外呼人民法院' }]
    }));
    assert.equal(report.profile.court, '零外呼人民法院');
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls, 0);
});

test('M6-46 四份新通知不挤掉有效旧候选，未决法院不为案号背书', async () => {
  for (const state of ['conflict', 'same', 'stale', 'rejected', 'low']) {
    const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成跨批法院' + state });
    const a = '北京市合成甲区人民法院';
    const b = '上海市合成乙区人民法院';
    const number = '（2026）沪0115民初123号';
    const add = async (rel: string, text: string) => {
      writeMaterial(rootPath, rel, '民事受理通知书。' + text);
      await registerCaseFile(caseId, rel, { previewOnly: true });
    };
    const old = '99受理通知书.txt';
    await add(old, state === 'same' || state === 'low' ? b : a);
    const classifier = async ({ materials }: { materials: string }) => {
      const court = materials.includes(a) ? a : b;
      return extraction({ court, confidence: materials.includes(number) && state !== 'low' ? 0.96 : 0.3,
        evidence: [{ field: 'court', quote: court }] });
    };
    const first = await extractCaseProfileFromMaterials(caseId, classifier);
    const id = first.candidates[0].id;
    if (state === 'stale') writeMaterial(rootPath, old, '已换件');
    if (state === 'rejected') rejectProfileCandidate(caseId, id);
    for (let i = 1; i <= 4; i++) await add(`1${i}受理通知书.txt`, b + '。本案案号：' + number);
    const second = await extractCaseProfileFromMaterials(caseId, classifier);
    if (state === 'conflict' || state === 'low') {
      assert.equal(second.profile.court, '', state);
      assert.equal(second.profile.caseNumber, '', state);
      assert.match(second.candidates.find(item => item.field === 'caseNumber')?.reason ?? '', /法院尚待确认/);
      const ids = second.candidates.filter(item => item.field === 'court').map(item => item.id);
      assert.ok(ids.includes(id));
      assert.equal(new Set(ids).size, 5);
      if (state === 'conflict') assert.deepEqual(new Set(second.conflicts[0].candidates.map(item => item.id)), new Set(ids));
      else assert.deepEqual(second.conflicts, []);
    } else {
      assert.equal(second.profile.court, b, state);
      assert.equal(second.profile.caseNumber, '(2026)沪0115民初123号', state);
      assert.deepEqual(second.conflicts, []);
      if (state === 'stale') assert.equal(listProfileCandidateViews(caseId).find(item => item.id === id)?.sourceChanged, true);
    }
  }
});

test('M6-43 仅存旧整稿摘要时，删段、移行和未知改动均须核源，核对过的版本可恢复', async () => {
  const court = '合成甲区人民法院', revised = '合成乙区人民法院';
  const source = '材料/受理通知书.pdf', md = 'OCR_Markdown/材料/受理通知书.md';
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const one = Buffer.from(await pdf.save());
  pdf.addPage();
  const two = Buffer.from(await pdf.save());
  const digest = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
  const header = '<!-- OCR_SOURCE: ' + source + ' | SHA256: ' + digest(one) + ' | PAGES: 1 | OCR_AT: 2026-01-01 12:00:00 -->';
  const auto = header + '\n\n' + court + '\n受理通知书\n\n经审查，予以受理。\n另行通知。\n';
  const compact = auto.replace('书\n\n', '书\n');
  const { saveTextContent } = await import('../textEditor.js');
  for (const registered of [false, true]) for (const [mode, text] of Object.entries({
    collapse: compact, move: compact.replace('受理。\n', '受理。').replace('审查', '审\n查'),
    flat: header + '\n\n' + compact.slice(header.length).replaceAll('\n', ''), pending: compact + '已校对，尚待人工核实。',
    unproven: auto.replace(court, revised), review: auto + '\n人工核对版，已确认。', current: compact,
    during: compact, vote: compact, legacyVote: compact,
    ...(registered && { saved: compact.replace(court, revised), savedLayout: compact,
      savedReview: compact + '\n人工修订版，已核对。', lostBackup: compact.replace(court, revised) })
  })) {
    const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成整稿依据' + mode });
    const original = path.join(rootPath, source);
    fs.mkdirSync(path.dirname(original), { recursive: true });
    fs.writeFileSync(original, one);
    // 直接构造旧记录，不能从当前生产者获得补充依据。
    const manifest = JSON.stringify({ schemaVersion: 1, caseId, runs: [], entries: [{
      sourceRelPath: source, outputRelPath: md, sha256: digest(one), outputSha256: digest(auto), status: 'done'
    }] });
    writeMaterial(rootPath, OCR_MANIFEST_REL, manifest);
    if (mode.startsWith('saved') || mode === 'lostBackup') {
      writeMaterial(rootPath, md, auto);
      const { document } = await registerCaseFile(caseId, md, { previewOnly: true });
      const { backupPath } = await saveTextContent(document.id, text, digest(auto));
      assert.equal(fs.readFileSync(backupPath, 'utf8'), auto);
      if (mode === 'lostBackup') fs.writeFileSync(backupPath, '无对应原稿');
    } else {
      writeMaterial(rootPath, md, text);
      if (registered) await registerCaseFile(caseId, md, { previewOnly: true });
    }
    const vote = mode === 'vote' || mode === 'legacyVote';
    if (!vote && mode !== 'during' && mode !== 'current') fs.writeFileSync(original, two);
    const value = text.includes(revised) ? revised : court;
    let calls = 0;
    const report = await extractCaseProfileFromMaterials(caseId, async ({ materials }) => {
      if (!materials.includes(value)) return {};
      calls++;
      if (mode === 'during') fs.writeFileSync(original, two);
      return extraction({ court: value, confidence: vote ? 0.3 : 0.96, evidence: [{ field: 'court', quote: value }] });
    });
    assert.equal(report.profile.court, ['review', 'current', 'saved', 'savedReview'].includes(mode) ? value : '', mode);
    if (mode === 'during') assert.equal(calls, 1);
    if (vote) {
      const [{ id }] = report.candidates;
      if (mode === 'legacyVote') getDb().prepare("UPDATE case_profile_candidates SET locator_type='line_range',source_kind='' WHERE id=?").run(id);
      fs.writeFileSync(original, two);
      assert.equal(listProfileCandidateViews(caseId)[0].quoteVerified, false);
      assert.equal(acceptProfileCandidate(caseId, id).ok, false);
      fs.writeFileSync(original, one);
      assert.equal(acceptProfileCandidate(caseId, id).ok, true);
    } else if (!report.profile.court) {
      assert.deepEqual(report.candidates, []);
      assert.match(report.warnings.join(' '), /核对源 PDF/);
    }
    assert.equal(fs.readFileSync(path.join(rootPath, md), 'utf8'), text);
    assert.equal(fs.readFileSync(path.join(rootPath, OCR_MANIFEST_REL), 'utf8'), manifest);
  }
});

test('M6-43 残缺依据不遮挡同版记录或编辑备份，依据冲突不单凭改版推断手改', async () => {
  const source = '卷/通知书.pdf', old = '合成甲区人民法院', court = '合成乙区人民法院';
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const one = await pdf.save();
  pdf.addPage();
  const two = await pdf.save();
  const { saveTextContent } = await import('../textEditor.js');
  for (const mode of ['entry', 'run', 'second', 'saved', 'layout', 'none', 'conflict', 'wrong']) {
    const { profile: { caseId }, rootPath } = createNewCase({ caseName: '合成残缺依据' + mode });
    const file = path.join(rootPath, source);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, one);
    await runCaseIncrementalOcr(caseId, { folderRelPath: '卷', selectedPaths: [source] }, {
      parsePdf: async () => ({ pageCount: 1, markdown: old + '\n受理通知书\n\n经审查，予以受理。' })
    });
    const data = JSON.parse(fs.readFileSync(path.join(rootPath, OCR_MANIFEST_REL), 'utf8'));
    const entry = data.entries[0], row = data.runs[0].outputs[0], md = entry.outputRelPath;
    const auto = fs.readFileSync(path.join(rootPath, md), 'utf8');
    const text = mode === 'conflict' || mode === 'layout' ? auto.replace('书\n\n', '书\n') : auto.replace(old, court);
    if (mode === 'conflict') entry.outputBasis.textSha = '0'.repeat(64);
    else delete entry.outputBasis.textSha;
    if (mode === 'second') data.runs[0].outputs.unshift({ ...row, basis: { ...row.basis, headerSha: [] } });
    if (mode === 'wrong') row.outputRelPath = '其他/通知书.md';
    if (['run', 'none', 'layout'].includes(mode)) row.basis.textLength = 0;
    if (mode === 'saved') row.basis.textSha = [row.basis.textSha];
    const manifest = JSON.stringify(data);
    writeMaterial(rootPath, OCR_MANIFEST_REL, manifest);
    if (['run', 'saved', 'layout'].includes(mode)) {
      const { document } = await registerCaseFile(caseId, md, { previewOnly: true });
      await saveTextContent(document.id, text, entry.outputSha256);
    } else writeMaterial(rootPath, md, text);
    const value = text.includes(court) ? court : old;
    const before = await extractCaseProfileFromMaterials(caseId, async ({ materials }) => materials.includes(value)
      ? extraction({ court: value, confidence: 0.28, evidence: [{ field: 'court', quote: value }] }) : {});
    assert.equal(before.candidates.length, 1, mode);
    fs.writeFileSync(file, two);
    const usable = ['entry', 'run', 'second', 'saved'].includes(mode);
    assert.equal(listProfileCandidateViews(caseId)[0].quoteVerified, usable, mode);
    assert.equal(acceptProfileCandidate(caseId, before.candidates[0].id).ok, usable, mode);
    assert.equal(getCaseRow(caseId)!.profile.court, usable ? court : '', mode);
    assert.equal(fs.readFileSync(path.join(rootPath, md), 'utf8'), text);
    assert.equal(fs.readFileSync(path.join(rootPath, OCR_MANIFEST_REL), 'utf8'), manifest);
  }
});
