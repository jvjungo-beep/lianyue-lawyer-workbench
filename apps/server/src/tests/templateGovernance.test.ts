import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mammoth from 'mammoth';
import { removeTempDir } from './helpers/winCompat.js';
import type { RetainerGenerateRequest } from '@litigation/shared';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-template-governance-')));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-template-governance-private-')));

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { createLawyer } = await import('../lawyerService.js');
const { generateRetainerDocuments } = await import('../retainerService.js');
const {
  getRetainerTemplateRegistryReport,
  listTemplateGenerationRecords,
  verifyRetainerTemplateRegistry
} = await import('../templateRegistry.js');
const { collectRetainerFieldIssues, inferRetainerFieldPaths } = await import('../retainerValidation.js');

const lawyer = createLawyer({ name: '模板治理律师', phone: '13800000111', title: '律师', isDefault: true });
let seq = 0;

function newCase(category: 'civil' | 'criminal' | 'retainer' = 'civil') {
  seq += 1;
  return createNewCase({
    caseName: `模板治理测试案${seq}`,
    businessCategory: category,
    causeOfAction: category === 'criminal' ? '盗窃罪' : '买卖合同纠纷',
    stage: '一审',
    ourParties: [{ name: '合成委托方', aliases: [] }],
    opponentParties: category === 'civil' ? [{ name: '合成相对方', aliases: [] }] : []
  });
}

function baseRequest(caseId: string): RetainerGenerateRequest {
  return {
    caseId,
    lawyerIds: [lawyer.id],
    caseType: 'civil',
    partyType: 'individual',
    feeType: 'fixed',
    feeAmount: '80000',
    upfrontFee: '',
    riskRate: '',
    plaintiff: '合成甲',
    defendant: '合成乙',
    cause: '买卖合同纠纷',
    feeDesc: '80000元',
    stage: '一审',
    court: '合成市合成区人民法院'
  };
}

after(async () => {
  await closeAllCaseWatchers();
  await removeTempDir(root);
  if (process.env.KINGLEX_DATA_ROOT) await removeTempDir(process.env.KINGLEX_DATA_ROOT);
});

test('模板注册表与实际模板文件一一对应（27 份、hash 一致、无未登记文件、必需槽位齐全）', () => {
  const report = getRetainerTemplateRegistryReport();
  assert.equal(report.registryVersion, 'retainer-templates-v1');
  assert.equal(report.templates.length, 27);
  assert.deepEqual(report.verification, {
    ok: true,
    missingFiles: [],
    hashMismatches: [],
    unregisteredFiles: [],
    missingRequiredSlots: []
  });
  for (const entry of report.templates) {
    assert.match(entry.sha256, /^[a-f0-9]{64}$/, entry.key);
    assert.equal(entry.version, 'v1', entry.key);
    assert.ok(entry.kind && entry.role, entry.key);
    assert.ok(Array.isArray(entry.requiredSlots), entry.key);
    assert.ok(entry.fieldSchema && Array.isArray(entry.fieldSchema.required) && Array.isArray(entry.fieldSchema.optional), entry.key);
    assert.ok(entry.fieldSchema.required.includes('lawyerIds'), entry.key);
    assert.equal(entry.defaultOutputFileName, entry.fileName, entry.key);
    assert.ok(entry.defaultArchiveDir.includes('01_委托合同与授权委托书'), entry.key);
    assert.match(entry.outputNamingRule, /禁止覆盖/, entry.key);
  }
  assert.equal(verifyRetainerTemplateRegistry().ok, true);
});

test('诉讼风险告知书为四个民事分支的固定条款模板；刑事/常法不包含', () => {
  const report = getRetainerTemplateRegistryReport();
  const expectedProfiles = ['个人-固定', '个人-半风险', '公司-固定', '公司-半风险'].sort();
  const entries = report.templates.filter((entry) => entry.kind === 'litigation_risk_notice');
  assert.deepEqual(entries.map((entry) => entry.profile).sort(), expectedProfiles);
  for (const entry of entries) {
    assert.equal(entry.fileName, '06诉讼风险告知书.docx');
    assert.equal(entry.role, '诉讼风险告知书');
    assert.deepEqual(entry.requiredSlots, []);
    assert.equal(entry.sha256, entries[0].sha256, '四个民事分支使用同一份固定文本');
  }
  for (const profile of ['刑事', '常年法律顾问']) {
    assert.ok(!report.templates.some((entry) => entry.profile === profile && entry.kind === 'litigation_risk_notice'), profile);
  }
});

test('生成前字段校验统一入口：一次返回多个缺项并带字段定位', () => {
  const empty = collectRetainerFieldIssues({});
  assert.equal(empty.ok, false);
  const fields = empty.issues.map((item) => item.field);
  assert.ok(fields.includes('lawyerIds'), JSON.stringify(empty.issues));
  assert.ok(fields.includes('plaintiff'));
  assert.ok(fields.includes('caseType'));
  assert.ok(empty.issues.every((item) => item.label && item.message));

  const relativeTarget = collectRetainerFieldIssues({
    ...baseRequest('case_x'),
    targetDir: 'relative/reject',
    defendant: '',
    cause: ''
  });
  assert.equal(relativeTarget.ok, false);
  assert.ok(relativeTarget.issues.some((item) => item.field === 'targetDir'));
  assert.ok(relativeTarget.issues.some((item) => item.field === 'defendant'));
  assert.ok(relativeTarget.issues.some((item) => item.field === 'cause'));

  const civil = collectRetainerFieldIssues(baseRequest('case_x'));
  assert.equal(civil.ok, true, JSON.stringify(civil.issues));

  const counsel = collectRetainerFieldIssues({
    ...baseRequest('case_x'),
    caseType: 'legal_counsel',
    partyType: undefined,
    defendant: undefined,
    cause: undefined,
    stage: '',
    plaintiff: '合成顾问有限公司',
    counselStartDate: '2026-01-01',
    counselEndDate: '2026-06-30',
    counselTerm: '六个月'
  });
  assert.equal(counsel.ok, true, JSON.stringify(counsel.issues));
  assert.deepEqual(inferRetainerFieldPaths('民事案由不能为空'), ['cause']);
  assert.ok(inferRetainerFieldPaths('案件案号必须包含数字').includes('caseNo'));
  const malformedCaseNo = collectRetainerFieldIssues({ ...baseRequest('case_x'), caseNo: '2026-777' });
  assert.equal(malformedCaseNo.ok, false);
  assert.ok(malformedCaseNo.issues.some((item) => item.field === 'caseNo' && /格式无法识别/.test(item.message)));
  const validCaseNo = collectRetainerFieldIssues({ ...baseRequest('case_x'), caseNo: '（2026）粤0305民初777号' });
  assert.equal(validCaseNo.ok, true, JSON.stringify(validCaseNo.issues));
});

test('生成失败 400 错误带字段定位（fieldPaths），且统一 preflight 与生成路径一致', async () => {
  const { generateRetainerDocuments, RetainerInputError } = await import('../retainerService.js');
  const created = newCase();
  const error = await generateRetainerDocuments({ ...baseRequest(created.profile.caseId), cause: '', defendant: '' }).then(
    () => null,
    (caught) => caught
  );
  assert.ok(error instanceof RetainerInputError);
  assert.ok(Array.isArray((error as InstanceType<typeof RetainerInputError>).fieldPaths));
  const fields = ((error as InstanceType<typeof RetainerInputError>).fieldPaths || []).map((item) => item.field);
  assert.ok(fields.includes('cause'), JSON.stringify(fields));
  assert.ok(fields.includes('defendant'), JSON.stringify(fields));
  const { listDocuments } = await import('../db.js');
  assert.equal(listDocuments(created.profile.caseId).length, 0, '校验失败不得产出文件或索引');
});

test('六分支真实生成：每份模板输出可回读、返回模板版本快照并写入本地生成留痕', async () => {
  const branches: Array<{ category: 'civil' | 'criminal' | 'retainer'; profile: string; request: Omit<RetainerGenerateRequest, 'caseId'>; count: number }> = [
    { category: 'civil', profile: '个人-固定', count: 5, request: baseRequest('') },
    { category: 'civil', profile: '个人-半风险', count: 5, request: { ...baseRequest(''), feeType: 'semi-risk', feeAmount: undefined, upfrontFee: '30000', riskRate: '12.50%', feeDesc: '前期30000元，按执行回款12.50%' } },
    { category: 'civil', profile: '公司-固定', count: 6, request: { ...baseRequest(''), partyType: 'organization', plaintiff: '合成甲科技有限公司', feeAmount: '80000', feeDesc: '8万元', legalRep: '合成法定代表人', legalRepPosition: '执行董事' } },
    { category: 'civil', profile: '公司-半风险', count: 6, request: { ...baseRequest(''), partyType: 'organization', plaintiff: '合成甲科技有限公司', feeType: 'semi-risk', feeAmount: undefined, upfrontFee: '30000', riskRate: '5%', feeDesc: '前期30000元，按执行回款5%', legalRep: '合成法定代表人', legalRepPosition: '执行董事' } },
    { category: 'criminal', profile: '刑事', count: 4, request: { ...baseRequest(''), caseType: 'criminal', partyType: undefined, plaintiff: '合成委托人家属', defendant: '合成嫌疑人', cause: undefined, crime: '盗窃', feeAmount: '50000', feeDesc: '50000元', detention: '合成看守所', clientRelationship: '父子' } },
    { category: 'retainer', profile: '常年法律顾问', count: 1, request: { ...baseRequest(''), caseType: 'legal_counsel', partyType: undefined, plaintiff: '合成顾问有限公司', defendant: undefined, cause: undefined, stage: '', counselStartDate: '2026-01-01', counselEndDate: '2026-06-30', counselTerm: '六个月' } }
  ];
  const registry = getRetainerTemplateRegistryReport();
  for (const branch of branches) {
    const created = newCase(branch.category);
    const result = await generateRetainerDocuments({ ...branch.request, caseId: created.profile.caseId });
    assert.equal(result.success, true, `${branch.profile}：${result.errors.join('；')}`);
    assert.equal(result.files.length, branch.count, branch.profile);
    assert.equal(result.templateRegistryVersion, 'retainer-templates-v1');
    assert.ok(result.templateSnapshot && result.templateSnapshot.length === branch.count, branch.profile);
    const expectedKeys = registry.templates.filter((entry) => entry.profile === branch.profile).map((entry) => entry.key).sort();
    assert.deepEqual((result.templateSnapshot || []).map((entry) => entry.key).sort(), expectedKeys, branch.profile);
    assert.ok(result.recordId, '生成结果必须带留痕 id');
    const records = listTemplateGenerationRecords(created.profile.caseId, created.rootPath);
    assert.equal(records.length, 1);
    assert.equal(records[0].id, result.recordId);
    assert.equal(records[0].templateSnapshot.length, branch.count);
    assert.equal(records[0].outputFiles.length, branch.count);
    assert.ok(records[0].inputsSnapshot && typeof records[0].inputsSnapshot === 'object');
    const snapshot = records[0].inputsSnapshot as Record<string, any>;
    assert.equal(snapshot.schemaVersion, 2, '留痕输入快照应为可追溯的 v2 结构');
    assert.deepEqual(snapshot.lawyerIds, [lawyer.id], `${branch.profile}：快照应保留所选律师 id`);
    assert.equal(snapshot.lawyers?.[0]?.id, lawyer.id, `${branch.profile}：快照应保留律师 id`);
    assert.equal(snapshot.lawyers?.[0]?.name, lawyer.name, `${branch.profile}：快照应保留律师姓名`);
    assert.equal(snapshot.lawyers?.[0]?.phone, lawyer.phone, `${branch.profile}：快照应保留律师电话`);
    assert.equal(snapshot.lawyers?.[0]?.title, lawyer.title, `${branch.profile}：快照应保留律师职务`);
    assert.equal(snapshot.fee?.feeMode, branch.request.feeType === 'semi-risk' ? 'risk' : 'fixed');
    if (branch.request.feeType === 'semi-risk') {
      assert.equal(snapshot.fee?.upfrontFeeCents, Math.round(Number(branch.request.upfrontFee) * 100), `${branch.profile}：快照应保留半风险前期金额（分）`);
      assert.equal(snapshot.fee?.riskPercent, Number(String(branch.request.riskRate).replace('%', '')), `${branch.profile}：快照应保留风险比例`);
      assert.equal(snapshot.fee?.feeAmountCents, null);
    } else {
      assert.equal(snapshot.fee?.feeAmountCents, Math.round(Number(branch.request.feeAmount) * 100), `${branch.profile}：快照应保留固定收费金额（分）`);
      assert.equal(snapshot.fee?.riskPercent, null);
    }
    if (branch.profile === '常年法律顾问') {
      assert.equal(snapshot.counselStartDate, '2026-01-01');
      assert.equal(snapshot.counselEndDate, '2026-06-30');
      assert.equal(snapshot.counselTerm, '六个月');
    }
    assert.ok(records[0].outputFiles.every((file) => /^[a-f0-9]{64}$/.test(file.sha256 || '')), '留痕输出应记录文件 SHA256');
    for (const file of result.files) {
      const abs = path.join(created.rootPath, file.relPath);
      assert.ok(fs.existsSync(abs), abs);
      const text = (await mammoth.extractRawText({ path: abs })).value;
      assert.doesNotMatch(text, /\{\{[^{}]+\}\}/, `${branch.profile}/${file.fileName} 不得残留模板占位符`);
      if (file.kind === 'litigation_risk_notice') {
        assert.ok(text.includes('诉讼风险告知书') && text.includes('委托人确认（签章）：'), `${branch.profile}/${file.fileName} 应为确认的固定条款文本`);
      } else {
        assert.ok(text.includes(branch.request.plaintiff) || text.includes(lawyer.name), `${branch.profile}/${file.fileName} 回读应有真实内容`);
      }
    }
  }
});

test('可单独生成诉讼风险告知书：确认条款固定、不做自动填充并记入模板快照', async () => {
  const created = newCase();
  const result = await generateRetainerDocuments({
    ...baseRequest(created.profile.caseId),
    caseId: created.profile.caseId,
    documentKinds: ['litigation_risk_notice']
  });
  assert.equal(result.success, true, result.errors.join('；'));
  assert.deepEqual(result.files.map(({ kind }) => kind), ['litigation_risk_notice']);
  assert.equal(result.files.length, 1);
  const text = (await mammoth.extractRawText({ path: path.join(created.rootPath, result.files[0].relPath) })).value;
  assert.match(text, /诉讼风险告知书/);
  assert.match(text, /7、诉讼时效风险。当事人应在法律规定的诉讼时效内向法院提起诉讼，逾期则其权利不受法律保护。（以下无正文）/);
  assert.match(text, /委托人确认（签章）：/);
  assert.match(text, /签署时间：202   年      月     日/);
  assert.doesNotMatch(text, /\{\{[^{}]+\}\}/);
  assert.equal(result.templateSnapshot?.[0]?.kind, 'litigation_risk_notice');
  assert.equal(result.templateSnapshot?.[0]?.sha256, getRetainerTemplateRegistryReport().templates.find((entry) => entry.kind === 'litigation_risk_notice')?.sha256);
});

test('留痕写入失败时文书仍如实返回成功，但必须带显式 traceWarning 且不伪报 recordId', async () => {
  const { getDb } = await import('../db.js');
  const created = newCase();
  const db = getDb();
  db.exec('ALTER TABLE template_generation_records RENAME TO template_generation_records_audit_fault');
  try {
    const result = await generateRetainerDocuments({ ...baseRequest(created.profile.caseId), caseId: created.profile.caseId });
    assert.equal(result.success, true);
    assert.equal(result.files.length, 5);
    assert.equal(result.recordId, undefined, '留痕失败不得返回伪造的 recordId');
    assert.match(result.traceWarning || '', /留痕写入失败|无留痕记录/);
    for (const file of result.files) {
      assert.ok(fs.existsSync(path.join(created.rootPath, file.relPath)));
    }
  } finally {
    db.exec('ALTER TABLE template_generation_records_audit_fault RENAME TO template_generation_records');
  }
  const records = listTemplateGenerationRecords(created.profile.caseId, created.rootPath);
  assert.equal(records.length, 0, '失败场景不应出现虚构留痕');
});
