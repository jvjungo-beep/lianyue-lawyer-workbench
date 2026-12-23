import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mammoth from 'mammoth';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-retainer-342-')));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-retainer-342-private-')));

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { generateRetainer342Documents } = await import('../retainer342Service.js');
const { RetainerInputError } = await import('../retainerService.js');
const { listTemplateGenerationRecords } = await import('../templateRegistry.js');

let seq = 0;
function newCase(category: 'civil' | 'criminal' = 'civil') {
  seq += 1;
  return createNewCase({
    caseName: `3.4.2内容闭环测试案${seq}`,
    businessCategory: category,
    causeOfAction: category === 'criminal' ? '诈骗罪' : '买卖合同纠纷',
    stage: '一审',
    ourParties: [{ name: '测试张三', aliases: [] }],
    opponentParties: category === 'civil' ? [{ name: '测试李四', aliases: [] }] : []
  });
}

function baseRequest(caseId: string) {
  return {
    contentVersion: '342' as const,
    caseId,
    caseType: 'civil' as const,
    partyType: 'individual' as const,
    plaintiff: '测试张三',
    defendant: '测试李四',
    cause: '买卖合同纠纷',
    stage: '一审、二审',
    court: '测试人民法院',
    feeType: 'fixed' as const,
    feeAmount: '25000',
    feeDesc: '25000元'
  };
}

async function textOf(absPath: string): Promise<string> {
  return (await mammoth.extractRawText({ path: absPath })).value;
}

after(async () => {
  await closeAllCaseWatchers();
  await removeTempDir(root);
  if (process.env.KINGLEX_DATA_ROOT) await removeTempDir(process.env.KINGLEX_DATA_ROOT);
});

test('3.4.2 内容小闭环：个人委托固定收费 4 份 + A1 程序性 → 文档登记 + SQLite 留痕', async () => {
  const created = newCase();
  const caseId = created.profile.caseId;
  const result = await generateRetainer342Documents({
    ...baseRequest(caseId),
    proceduralTemplateIds: ['A1']
  });
  assert.equal(result.success, true);
  assert.equal(result.templateRegistryVersion, 'retainer-offline-342-v1');
  assert.equal(result.files.length, 5);
  const names = result.files.map((file) => file.fileName);
  assert.ok(names.includes('1 民事委托代理合同.docx'));
  assert.ok(names.includes('2 授权委托书.docx'));
  assert.ok(names.includes('3 所函.docx'));
  assert.ok(names.includes('⭐️当事人需提供的材料清单.docx'));
  assert.ok(names.includes('A1 财产保全申请书.docx'));
  assert.ok(result.files.every((file) => file.relPath.startsWith('01_基础信息与代理手续/01_委托合同与授权委托书/')));
  assert.equal(result.templateSnapshot?.length, 5);
  assert.ok(result.templateSnapshot?.some((entry) => entry.key.startsWith('342/procedural/A1')));
  assert.ok(result.recordId);
  const contractAbs = path.join(created.rootPath, result.files.find((file) => file.fileName === '1 民事委托代理合同.docx')!.relPath);
  const contractText = await textOf(contractAbs);
  assert.match(contractText, /固定收费模式/);
  assert.match(contractText, /贰万伍仟元整/);
  assert.doesNotMatch(contractText, /\{\{/);
  assert.match(contractText, /测试张三/);
  assert.match(contractText, /测试李四/);
  const a1Abs = path.join(created.rootPath, result.files.find((file) => file.fileName === 'A1 财产保全申请书.docx')!.relPath);
  const a1Text = await textOf(a1Abs);
  assert.match(a1Text, /测试人民法院/);
  assert.match(a1Text, /测试张三/);
  assert.doesNotMatch(a1Text, /\{\{/);
  const records = listTemplateGenerationRecords(caseId, created.rootPath);
  assert.equal(records.length, 1);
  assert.equal(records[0].id, result.recordId);
  assert.equal(records[0].registryVersion, 'retainer-offline-342-v1');
  assert.equal(records[0].templateSnapshot.length, 5);
  assert.equal(records[0].inputsSnapshot.contentVersion, '342');
  assert.deepEqual(records[0].inputsSnapshot.proceduralTemplateIds, ['A1']);
  assert.equal(records[0].outputFiles.length, 5);
  assert.ok(records[0].outputFiles.every((file) => file.sha256));
});

test('3.4.2 收费方式：公司委托 固定/半风险/全风险 + 刑事固定 + 程序性生成均无残留占位符', async () => {
  for (const [label, patch] of [
    ['fixed', { feeType: 'fixed' as const, feeAmount: '50000', feeDesc: '50000元' }],
    ['semi_risk', { feeType: 'semi_risk' as const, feeAmount: '', feeDesc: '', upfrontFee: '20000', riskRate: '12.5' }],
    ['pure_risk', { feeType: 'pure_risk' as const, feeAmount: '', feeDesc: '', upfrontFee: '', riskRate: '15' }]
  ] as const) {
    const created = newCase();
    const result = await generateRetainer342Documents({
      ...baseRequest(created.profile.caseId), partyType: 'organization', plaintiff: '测试甲有限公司', defendant: '测试乙有限公司',
      legalRep: '测试王五', legalRepPosition: '经理', ...patch
    });
    assert.equal(result.files.length, 5, label);
    const contract = result.files.find((file) => file.fileName === '1 民事委托代理合同.docx')!;
    const txt = await textOf(path.join(created.rootPath, contract.relPath));
    assert.doesNotMatch(txt, /\{\{/, label);
    if (label === 'fixed') assert.match(txt, /固定收费模式/);
    if (label === 'semi_risk') { assert.match(txt, /半风险代理收费模式/); assert.match(txt, /百分之十二点五（12.5%）/); }
    if (label === 'pure_risk') { assert.match(txt, /全风险代理收费模式/); assert.match(txt, /百分之十五（15%）/); }
  }
  const criminal = newCase('criminal');
  const result = await generateRetainer342Documents({
    ...baseRequest(criminal.profile.caseId), caseType: 'criminal', partyType: undefined, cause: '诈骗罪', stage: '一审',
    detention: '测试看守所', feeAmount: '30000', feeDesc: '30000元'
  });
  assert.equal(result.files.length, 4);
  const names = result.files.map((file) => file.fileName);
  assert.ok(names.includes('会见信.docx'));
  const contract = result.files.find((file) => file.fileName === '1、刑事辩护委托合同.docx')!;
  const txt = await textOf(path.join(criminal.rootPath, contract.relPath));
  assert.doesNotMatch(txt, /\{\{/);
  assert.match(txt, /叁万元整/);
  assert.match(txt, /诈骗罪/);
});

test('3.4.2 输入校验：全风险缺费率/未知程序性模板/跨组文书种类均拒绝', async () => {
  const created = newCase();
  const caseId = created.profile.caseId;
  await assert.rejects(() => generateRetainer342Documents({ ...baseRequest(caseId), feeType: 'pure_risk', feeAmount: '', feeDesc: '', riskRate: '' }), RetainerInputError);
  await assert.rejects(() => generateRetainer342Documents({ ...baseRequest(caseId), proceduralTemplateIds: ['Z9'] }), RetainerInputError);
  await assert.rejects(() => generateRetainer342Documents({ ...baseRequest(caseId), documentKinds: ['criminal_contract'] }), RetainerInputError);
});
