import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mammoth from 'mammoth';
import type { RetainerGenerateRequest } from '@litigation/shared';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-retainer-342-')));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-retainer-342-private-')));

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { createLawyer } = await import('../lawyerService.js');
const { generateRetainer342Documents } = await import('../retainer342Service.js');
const { RetainerInputError } = await import('../retainerService.js');
const { listTemplateGenerationRecords } = await import('../templateRegistry.js');

const lawyerA = createLawyer({ name: '名册甲', phone: '13800000001', title: '律师', isDefault: true });
const lawyerB = createLawyer({ name: '名册乙', phone: '13800000002', title: '实习律师' });
const lawyerNoPhone = createLawyer({ name: '名册丙', phone: '', title: '律师' });

let seq = 0;
function newCase(category: 'civil' | 'criminal' | 'retainer' = 'civil') {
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

function baseRequest(caseId: string): RetainerGenerateRequest {
  return {
    contentVersion: '342' as const,
    caseId,
    lawyerIds: [lawyerA.id],
    caseType: 'civil' as const,
    partyType: 'individual' as const,
    plaintiff: '测试张三',
    defendant: '测试李四',
    cause: '买卖合同纠纷',
    stage: '一审、二审',
    court: '测试人民法院',
    feeType: 'fixed' as const,
    feeAmount: '25000',
    secondInstanceFee: '18000',
    feeDesc: '25000元'
  };
}

async function textOf(absPath: string): Promise<string> {
  return (await mammoth.extractRawText({ path: absPath })).value;
}

function absOf(created: { rootPath: string }, files: Array<{ fileName: string; relPath: string }>, name: string): string {
  const file = files.find((item) => item.fileName === name);
  assert.ok(file, name);
  return path.join(created.rootPath, file!.relPath);
}

after(async () => {
  await closeAllCaseWatchers();
  await removeTempDir(root);
  if (process.env.KINGLEX_DATA_ROOT) await removeTempDir(process.env.KINGLEX_DATA_ROOT);
});

test('多组织身份证明按明细逐件绑定，长同前缀与调换顺序均不串件', async () => {
  const organizations = ['甲', '乙'].map((tag) => ({
    name: '合成组织'.repeat(8) + tag, partyType: 'organization' as const,
    creditCode: 'TEST-' + tag, legalRep: '代表' + tag, legalRepPosition: '职务' + tag
  }));
  for (const ordered of [organizations, [...organizations].reverse(), organizations.slice(0, 1)]) {
    const created = newCase();
    const caseId = created.profile.caseId;
    const parties = [{ name: '合成个人', partyType: 'individual' as const }, ...ordered];
    const result = await generateRetainer342Documents({
      ...baseRequest(caseId), partyType: 'organization', parties,
      plaintiff: parties.map((party) => party.name).join('、'), documentKinds: ['legal_rep_certificate']
    });
    assert.equal(result.files.length, ordered.length);
    assert.equal(new Set(result.files.map((file) => file.relPath)).size, ordered.length);
    assert.equal(result.templateSnapshot?.length, 1);
    assert.equal(listTemplateGenerationRecords(caseId, created.rootPath)[0].outputFiles.length, ordered.length);
    if (ordered.length === 1) assert.equal(result.files[0].fileName, '3 法定代表人身份证明.docx');
    for (const [index, file] of result.files.entries()) {
      const text = await textOf(path.join(created.rootPath, file.relPath));
      const org = ordered[index];
      for (const value of [org.name, org.creditCode, org.legalRep, org.legalRepPosition]) assert.ok(text.includes(value), value);
      assert.ok(!text.includes('合成个人') && !text.includes(organizations.find((item) => item !== org)!.creditCode));
    }
  }
});

test('单组织明细未重复填写代表人时，证明保留原单一字段的姓名和职务', async () => {
  const created = newCase();
  const result = await generateRetainer342Documents({
    ...baseRequest(created.profile.caseId), partyType: 'organization', plaintiff: '合成组织',
    parties: [{ name: '合成组织', partyType: 'organization', creditCode: 'TEST-ONE' }],
    legalRep: '合成代表人', legalRepPosition: '合成职务', documentKinds: ['legal_rep_certificate']
  });
  assert.equal(result.files.length, 1);
  const text = await textOf(absOf(created, result.files, '3 法定代表人身份证明.docx'));
  for (const value of ['合成组织', 'TEST-ONE', '合成代表人', '合成职务']) assert.ok(text.includes(value), value);
  const multi = await generateRetainer342Documents({
    ...baseRequest(created.profile.caseId), partyType: 'organization', plaintiff: '合成组织、另一组织',
    parties: [
      { name: '合成组织', partyType: 'organization', creditCode: 'TEST-ONE' },
      { name: '另一组织', partyType: 'organization', creditCode: 'TEST-TWO', legalRep: '另一代表人' }
    ],
    legalRep: '合成代表人', legalRepPosition: '合成职务', documentKinds: ['legal_rep_certificate']
  });
  assert.equal(multi.files.length, 2);
  const first = await textOf(path.join(created.rootPath, multi.files[0].relPath));
  assert.match(first, /TEST-ONE/);
  assert.doesNotMatch(first, /合成代表人|合成职务|另一代表人/);
});

test('单组织明细与顶层代表人字段逐项补缺，证明与授权书同源，多组织不分摊', async () => {
  const created = newCase();
  const documentKinds = ['legal_rep_certificate', 'civil_authorization_org'] as const;
  for (const details of [{}, { legalRep: '明细代表' }, { legalRepPosition: '明细职务' }, { legalRep: '明细代表', legalRepPosition: '明细职务' }]) {
    const result = await generateRetainer342Documents({
      ...baseRequest(created.profile.caseId), partyType: 'organization', plaintiff: '合成组织',
      parties: [{ name: '合成组织', partyType: 'organization', creditCode: 'TEST-ONE', ...details }],
      legalRep: '合成代表人', legalRepPosition: '合成职务', documentKinds: [...documentKinds], caseNo: '（2026）粤03民初123号'
    });
    assert.equal(result.files.length, 2);
    assert.equal(result.files.filter((file) => file.kind === 'legal_rep_certificate').length, 1);
    assert.deepEqual(result.pendingItems, []);
    for (const file of result.files) {
      const text = await textOf(path.join(created.rootPath, file.relPath));
      for (const value of ['合成组织', 'TEST-ONE', details.legalRep || '合成代表人', details.legalRepPosition || '合成职务']) assert.ok(text.includes(value), value);
      if (details.legalRep) assert.doesNotMatch(text, /合成代表人/);
      if (details.legalRepPosition) assert.doesNotMatch(text, /合成职务/);
    }
  }
  const multi = await generateRetainer342Documents({
    ...baseRequest(created.profile.caseId), partyType: 'organization', plaintiff: '合成组织、另一组织',
    parties: [
      { name: '合成组织', partyType: 'organization', creditCode: 'TEST-ONE' },
      { name: '另一组织', partyType: 'organization', creditCode: 'TEST-TWO', legalRep: '另一代表人' }
    ],
    legalRep: '合成代表人', legalRepPosition: '合成职务', documentKinds: [...documentKinds]
  });
  const certs = multi.files.filter((file) => file.kind === 'legal_rep_certificate');
  assert.equal(certs.length, 2);
  const first = await textOf(path.join(created.rootPath, certs[0].relPath));
  assert.match(first, /TEST-ONE/);
  assert.doesNotMatch(first, /合成代表人|合成职务|另一代表人/);
  const auth = multi.files.find((file) => file.kind === 'civil_authorization_org')!;
  const text = await textOf(path.join(created.rootPath, auth.relPath));
  assert.match(text, /另一代表人/);
  assert.doesNotMatch(text, /合成代表人|合成职务/);
});

test('常法拒绝倒序日期且保留同日与正序输入', async () => {
  const created = newCase('retainer');
  const request: RetainerGenerateRequest = {
    ...baseRequest(created.profile.caseId), caseType: 'legal_counsel', partyType: undefined, secondInstanceFee: '',
    counselStartDate: '2026-10-15', counselEndDate: '2026-10-14', counselTerm: '约定期间'
  };
  await assert.rejects(generateRetainer342Documents(request), /结束日不得早于开始日/);
  assert.equal(listTemplateGenerationRecords(request.caseId, created.rootPath).length, 0);
  for (const end of ['2026-10-15', '2026-10-16']) {
    const result = await generateRetainer342Documents({ ...request, counselEndDate: end });
    assert.ok((await textOf(path.join(created.rootPath, result.files[0].relPath))).includes(end));
  }
});

test('会见信按实际选择与监管场所缺失提示待补', async () => {
  const created = newCase('criminal');
  const request: RetainerGenerateRequest = {
    ...baseRequest(created.profile.caseId), caseType: 'criminal', partyType: undefined, secondInstanceFee: '',
    cause: '盗窃罪', stage: '侦查', documentKinds: ['meeting_letter']
  };
  const missing = await generateRetainer342Documents(request);
  assert.ok(missing.pendingItems.some((item) => item.includes('监管场所')));
  assert.match(await textOf(path.join(created.rootPath, missing.files[0].relPath)), /______看守所/);
  const filled = await generateRetainer342Documents({ ...request, detention: '合成看守所' });
  const other = await generateRetainer342Documents({ ...request, documentKinds: ['client_checklist_criminal'] });
  for (const result of [filled, other]) assert.ok(!result.pendingItems.some((item) => item.includes('监管场所')));
});

test('刑事授权书按实际空栏提示证件、电话和关系，选其他文书或本人资料齐全时不误报', async () => {
  const created = newCase('criminal');
  const request: RetainerGenerateRequest = {
    ...baseRequest(created.profile.caseId), caseType: 'criminal', partyType: undefined, secondInstanceFee: '',
    cause: '盗窃罪', stage: '侦查', documentKinds: ['criminal_authorization'], caseNo: '（2026）粤03刑初123号'
  };
  const blank = await generateRetainer342Documents(request);
  const auth = await textOf(absOf(created, blank.files, '2、刑事授权委托书.docx'));
  assert.match(auth, /身份证号码：______；联系电话：______/);
  assert.match(auth, /是______关系/);
  assert.equal(blank.pendingItems.length, 3);
  for (const field of ['身份证号码', '联系电话', '在押人员关系']) {
    assert.ok(blank.pendingItems.some((item) => item.includes(field) && item.includes('刑事授权委托书')));
  }
  const other = await generateRetainer342Documents({ ...request, documentKinds: ['client_checklist_criminal'] });
  const self = await generateRetainer342Documents({
    ...request, defendant: request.plaintiff, clientRelationship: '本人', clientPhone: '13000000009', clientIdNo: 'TEST-SELF'
  });
  assert.deepEqual(other.pendingItems, []);
  assert.deepEqual(self.pendingItems, []);
  assert.doesNotMatch(await textOf(path.join(created.rootPath, self.files[0].relPath)), /是______关系/);
});

test('民事授权书逐人提示证件空栏，单选清单或授权书不提示合同二审费用', async () => {
  const created = newCase();
  const request = { ...baseRequest(created.profile.caseId), secondInstanceFee: '', caseNo: '（2026）粤03民初123号' };
  const checklist = await generateRetainer342Documents({ ...request, documentKinds: ['client_checklist'] });
  assert.deepEqual(checklist.pendingItems, []);
  const auth = await generateRetainer342Documents({ ...request, documentKinds: ['civil_authorization'] });
  assert.match(await textOf(absOf(created, auth.files, '2 授权委托书.docx')), /身份证号：______/);
  assert.equal(auth.pendingItems.length, 1);
  assert.match(auth.pendingItems[0], /测试张三的身份证号码/);
  const mixed = await generateRetainer342Documents({
    ...request, plaintiff: '合成个人、合成组织', partyType: 'organization', documentKinds: ['civil_authorization_org'],
    parties: [
      { name: '合成个人', partyType: 'individual', idNo: 'TEST-ID' },
      { name: '合成组织', partyType: 'organization', legalRep: '明细代表' }
    ], legalRepPosition: '合成职务'
  });
  assert.equal(mixed.pendingItems.length, 1);
  assert.match(mixed.pendingItems[0], /合成组织的统一社会信用代码/);
  assert.match(await textOf(path.join(created.rootPath, mixed.files[0].relPath)), /统一社会信用代码：______；法定代表人：明细代表；法定代表人职务：合成职务/);
});

test('合同和授权书缺案号时提示一次，立案前所函只核对机关，混选仍可出草稿', async () => {
  const created = newCase();
  const req = baseRequest(created.profile.caseId);
  const mixed = await generateRetainer342Documents({ ...req, court: '', documentKinds: ['law_firm_letter', 'civil_contract'] });
  assert.equal(mixed.pendingItems.length, 2);
  assert.ok(mixed.pendingItems.some((item) => item.includes('办案机关')));
  assert.ok(mixed.pendingItems.some((item) => item.includes('案号')));
  assert.match(await textOf(absOf(created, mixed.files, '3 所函.docx')), /______人民法院/);
  const letter = await generateRetainer342Documents({ ...req, documentKinds: ['law_firm_letter'] });
  assert.deepEqual(letter.pendingItems, []);
  await assert.rejects(generateRetainer342Documents({ ...req, court: '', documentKinds: ['law_firm_letter'] }), /办案机关/);

  for (const input of [
    { ...req, documentKinds: ['civil_contract', 'civil_authorization'] },
    { ...req, partyType: 'organization', documentKinds: ['civil_contract_org', 'civil_authorization_org'] },
    { ...req, caseType: 'criminal', cause: '盗窃罪', secondInstanceFee: '', documentKinds: ['criminal_contract', 'criminal_authorization'] }
  ] satisfies RetainerGenerateRequest[]) {
    const result = await generateRetainer342Documents(input);
    assert.equal(result.pendingItems.filter((item) => item.includes('案号')).length, 1);
    assert.equal(result.files.length, 2);
    for (const file of result.files) {
      const text = await textOf(path.join(created.rootPath, file.relPath));
      assert.match(text, /案号[：:\s]*______/);
    }
  }
});

test('证明按最终组织逐份提示，清单和其他文种仅提示实际用到的律师电话', async () => {
  const created = newCase();
  const req = { ...baseRequest(created.profile.caseId), lawyerIds: [lawyerNoPhone.id], caseNo: '（2026）粤03民初123号' };
  const full = { name: '合成甲组织', partyType: 'organization' as const, creditCode: 'TEST-ONE', legalRep: '代表甲', legalRepPosition: '职务甲' };
  const partial = { name: '合成乙组织', partyType: 'organization' as const };
  const cert: RetainerGenerateRequest = { ...req, partyType: 'organization', plaintiff: full.name, parties: [full], documentKinds: ['legal_rep_certificate'] };
  const ready = await generateRetainer342Documents(cert);
  assert.deepEqual(ready.pendingItems, []);
  const both = await generateRetainer342Documents({ ...cert, parties: [full, partial], plaintiff: full.name + '、' + partial.name });
  assert.equal(both.pendingItems.length, 3);
  for (const field of ['统一社会信用代码', '法定代表人姓名', '法定代表人职务']) {
    assert.ok(both.pendingItems.some((item) => item.includes(partial.name) && item.includes(field) && item.includes('身份证明')));
  }
  assert.equal(both.files.length, 2);
  for (const file of both.files) {
    const doc = await textOf(path.join(created.rootPath, file.relPath));
    assert.equal(doc.match(/_{6,}/g)?.length ?? 0, doc.includes(partial.name) ? 3 : 0);
  }
  const unused = await generateRetainer342Documents({ ...req, documentKinds: ['civil_contract', 'litigation_risk_notice'] });
  assert.deepEqual(unused.pendingItems, []);
  const check = await generateRetainer342Documents({ ...req, documentKinds: ['client_checklist'] });
  assert.equal(check.pendingItems.length, 1);
  assert.match(check.pendingItems[0], /名册丙.*手机号为空/);
  const pair = { ...req, lawyerIds: [lawyerA.id, lawyerNoPhone.id] };
  const one = await generateRetainer342Documents({ ...pair, documentKinds: ['client_checklist'] });
  assert.deepEqual(one.pendingItems, []);
  const two = await generateRetainer342Documents({ ...pair, documentKinds: ['client_checklist', 'law_firm_letter'] });
  assert.equal(two.pendingItems.length, 1);
  assert.match(two.pendingItems[0], /名册丙.*手机号为空/);
  assert.match(await textOf(absOf(created, two.files, '3 所函.docx')), /名册丙，电话：______/);
});

test('3.4.2 小闭环：名册律师(单人选)→个人委托+风险告知书+A1→登记与留痕', async () => {
  const created = newCase();
  const caseId = created.profile.caseId;
  const result = await generateRetainer342Documents({
    ...baseRequest(caseId),
    caseNo: '（2026）粤0305民初1234号',
    parties: [{ name: '测试张三', partyType: 'individual', idNo: 'TEST-COMPLETE' }],
    proceduralTemplateIds: ['A1']
  });
  assert.equal(result.success, true);
  assert.equal(result.templateRegistryVersion, 'retainer-offline-342-v1');
  const names = result.files.map((file) => file.fileName);
  assert.equal(result.files.length, 6);
  for (const name of ['1 民事委托代理合同.docx', '2 授权委托书.docx', '3 所函.docx', '⭐️当事人需提供的材料清单.docx', '06诉讼风险告知书.docx', 'A1 财产保全申请书.docx']) {
    assert.ok(names.includes(name), name);
  }
  assert.ok(result.files.every((file) => file.relPath.startsWith('01_基础信息与代理手续/01_委托合同与授权委托书/')));
  assert.equal(result.pendingItems.length, 0);
  assert.equal(result.templateSnapshot?.length, 6);
  assert.ok(result.templateSnapshot?.some((entry) => entry.key.includes('/06诉讼风险告知书.docx')));
  assert.ok(result.templateSnapshot?.some((entry) => entry.key === '342/procedural/A1'));
  assert.ok(result.recordId);
  const contractText = await textOf(absOf(created, result.files, '1 民事委托代理合同.docx'));
  assert.match(contractText, /固定收费模式/);
  assert.match(contractText, /1\.甲方应在本合同签订后三日内支付一审阶段律师费25000元/);
  assert.match(contractText, /二审阶段律师费18000元/);
  assert.match(contractText, /乙方同意为甲方免费提起强制执行申请/);
  assert.match(contractText, /权利义务即时全部终止/);
  assert.doesNotMatch(contractText, /60%|三个工作日|甲方以现金以外的方式受偿/);
  assert.match(contractText, /名册甲律师/);
  assert.match(contractText, /（2026）粤0305民初1234号/);
  assert.doesNotMatch(contractText, /周海沺|郭宇航|居君|张文刚|\{\{/);
  const authText = await textOf(absOf(created, result.files, '2 授权委托书.docx'));
  assert.match(authText, /身份证号：TEST-COMPLETE/);
  assert.match(authText, /受委托人：姓  名：名册甲/);
  assert.match(authText, /职  务：律师/);
  assert.doesNotMatch(authText, /名册乙|受委托人：姓  名：\s+工作单位/);
  assert.match(authText, /（2026）粤0305民初1234号/);
  assert.match(authText, /上列受托人代理权限为特别授权：即代为收集、调查、提交证据；代为查档；代为提起财产保全；代为起诉；代为出庭应诉、申请回避、申请鉴定、提出异议；代为承认、放弃、变更诉讼请求；代为调解、和解；代为提起撤诉；代为签署、收发法律文书；代为提起上诉和代理案件二审阶段；代为申请强制执行；代为提起执行异议；代为执行和解；代为申请参与执行分配；代为办理领取执行款项与退费款项事宜。/);
  assert.match(authText, /代理人行使上述权限的期限是自盖章或签字授权之日起至本案执行程序中人民法院第一次终结本次执行程序之日止。/);
  assert.doesNotMatch(authText, /仲裁|包括但不限于/);
  const letterText = await textOf(absOf(created, result.files, '3 所函.docx'));
  assert.match(letterText, /名册甲律师/);
  assert.match(letterText, /经办律师：名册甲，电话：13800000001/);
  assert.doesNotMatch(letterText, /名册乙|；经办律师：|\{\{/);
  const checklistText = await textOf(absOf(created, result.files, '⭐️当事人需提供的材料清单.docx'));
  assert.match(checklistText, /承办律师微信/);
  assert.match(checklistText, /名册甲/);
  assert.match(checklistText, /13800000001/);
  assert.doesNotMatch(checklistText, /周海沺|周律师微信/);
  const riskText = await textOf(absOf(created, result.files, '06诉讼风险告知书.docx'));
  assert.doesNotMatch(riskText, /\{\{/);
  const a1Text = await textOf(absOf(created, result.files, 'A1 财产保全申请书.docx'));
  assert.match(a1Text, /测试人民法院/);
  assert.match(a1Text, /申请人：测试张三，身份证号\/统一社会信用代码：________，住址：________，联系电话：________。/);
  assert.match(a1Text, /被申请人：测试李四，身份证号\/统一社会信用代码：________，住址：________，联系电话：________。/);
  assert.match(a1Text, /1\.请求依法查封、冻结、扣押各被申请人名下价值人民币________元的财产/);
  assert.match(a1Text, /2\.保全费由各被申请人承担/);
  assert.match(a1Text, /申请人：测试张三/);
  assert.doesNotMatch(a1Text, /财产线索清单|第一百零三条|\{\{/);
  const records = listTemplateGenerationRecords(caseId, created.rootPath);
  assert.equal(records.length, 1);
  assert.equal(records[0].id, result.recordId);
  assert.equal(records[0].registryVersion, 'retainer-offline-342-v1');
  assert.equal(records[0].templateSnapshot.length, 6);
  assert.equal(records[0].inputsSnapshot.contentVersion, '342');
  assert.deepEqual(records[0].inputsSnapshot.proceduralTemplateIds, ['A1']);
  assert.equal(records[0].inputsSnapshot.caseNo, '（2026）粤0305民初1234号');
  assert.deepEqual(records[0].inputsSnapshot.lawyerIds, [lawyerA.id]);
  assert.equal((records[0].inputsSnapshot.lawyers as Array<{ name: string }>)[0].name, '名册甲');
  assert.equal(records[0].outputFiles.length, 6);
  assert.ok(records[0].outputFiles.every((file) => file.sha256));
});

test('3.4.2 双律师与空手机号：两律师按序出现；缺手机号留空并列入 pendingItems', async () => {
  const created = newCase();
  const result = await generateRetainer342Documents({
    ...baseRequest(created.profile.caseId), lawyerIds: [lawyerA.id, lawyerB.id], documentKinds: ['civil_contract', 'civil_authorization', 'law_firm_letter']
  });
  const contractText = await textOf(absOf(created, result.files, '1 民事委托代理合同.docx'));
  assert.match(contractText, /指派名册甲律师、名册乙实习律师为甲方的代理人/);
  const authText = await textOf(absOf(created, result.files, '2 授权委托书.docx'));
  assert.match(authText, /受委托人：姓  名：名册甲/);
  assert.match(authText, /受委托人：姓  名：名册乙/);
  assert.match(authText, /职  务：实习律师/);
  const letterText = await textOf(absOf(created, result.files, '3 所函.docx'));
  assert.match(letterText, /名册甲律师、名册乙实习律师/);
  assert.match(letterText, /经办律师：名册甲，电话：13800000001/);
  assert.match(letterText, /经办律师：名册乙，电话：13800000002/);
  const noPhoneCase = newCase();
  const noPhone = await generateRetainer342Documents({ ...baseRequest(noPhoneCase.profile.caseId), lawyerIds: [lawyerNoPhone.id], documentKinds: ['law_firm_letter'] });
  assert.ok(noPhone.pendingItems.some((item) => item.includes('名册丙') && item.includes('手机号为空')));
  const noPhoneLetter = await textOf(absOf(noPhoneCase, noPhone.files, '3 所函.docx'));
  assert.match(noPhoneLetter, /经办律师：名册丙，电话：______/);
});

test('3.4.2 多委托方/案号：逐人明细、信用代码与案号进入授权/身份证明', async () => {
  const created = newCase();
  const result = await generateRetainer342Documents({
    ...baseRequest(created.profile.caseId),
    partyType: undefined,
    plaintiff: '共甲、共乙公司',
    parties: [
      { name: '共甲', partyType: 'individual', idNo: '440300199001010011', relationship: '本人' },
      { name: '共乙公司', partyType: 'organization', creditCode: '91440300TEST000001', legalRep: '共乙法代', legalRepPosition: '执行董事' }
    ],
    caseNo: '（2026）粤0305民初1234号'
  });
  const contractText = await textOf(absOf(created, result.files, '1 民事委托代理合同.docx'));
  assert.match(contractText, /甲方： 共甲、共乙公司/);
  assert.match(contractText, /（2026）粤0305民初1234号/);
  const authText = await textOf(absOf(created, result.files, '2 民事授权委托书.docx'));
  assert.match(authText, /委托人（1）：共甲（自然人；身份证号：440300199001010011；与委托人关系：本人）/);
  assert.match(authText, /委托人（2）：共乙公司（组织；统一社会信用代码：91440300TEST000001；法定代表人：共乙法代；法定代表人职务：执行董事）/);
  const certText = await textOf(absOf(created, result.files, '3 法定代表人身份证明.docx'));
  assert.match(certText, /单位全称（盖章）：共乙公司/);
  assert.match(certText, /统一社会信用代码：91440300TEST000001/);
  assert.match(certText, /共乙法代/);
  const letterText = await textOf(absOf(created, result.files, '4 所函.docx'));
  assert.match(letterText, /名册甲律师/);
  assert.doesNotMatch(letterText, /\{\{/);
});

test('3.4.2 授权委托书：stage 含仲裁时追加仲裁阶段代理权限（个人/公司同样）', async () => {
  const created = newCase();
  const caseId = created.profile.caseId;
  const personal = await generateRetainer342Documents({ ...baseRequest(caseId), stage: '仲裁', documentKinds: ['civil_authorization'] });
  const personalAuth = await textOf(absOf(created, personal.files, '2 授权委托书.docx'));
  assert.match(personalAuth, /作为我方\s+仲裁阶段的代理人/);
  assert.match(personalAuth, /代为起诉；/);
  assert.match(personalAuth, /仲裁阶段，上列受托人另有权代为提起仲裁、反仲裁；代为选定仲裁庭组成方式；代为选定仲裁庭组庭人员与选定仲裁员；代为承认、放弃、变更仲裁请求；代为撤回仲裁申请；代为处理撤销仲裁裁决；代为申请执行仲裁裁决。/);
  assert.match(personalAuth, /代理人行使上述权限的期限是自盖章或签字授权之日起至本案执行程序中人民法院第一次终结本次执行程序之日止。/);
  const company = await generateRetainer342Documents({
    ...baseRequest(caseId), partyType: 'organization', plaintiff: '测试甲有限公司', defendant: '测试乙有限公司',
    legalRep: '测试王五', legalRepPosition: '经理', stage: '仲裁', documentKinds: ['civil_authorization_org']
  });
  const companyAuth = await textOf(absOf(created, company.files, '2 民事授权委托书.docx'));
  assert.match(companyAuth, /仲裁阶段，上列受托人另有权代为提起仲裁、反仲裁/);
  assert.match(companyAuth, /代为处理撤销仲裁裁决；代为申请执行仲裁裁决。/);
});

test('3.4.2 固定收费二审阶段律师费可留空待补；风险收费不接受该字段', async () => {
  const created = newCase();
  const caseId = created.profile.caseId;
  const result = await generateRetainer342Documents({ ...baseRequest(caseId), secondInstanceFee: '' });
  const contractText = await textOf(absOf(created, result.files, '1 民事委托代理合同.docx'));
  assert.match(contractText, /一审阶段律师费25000元/);
  assert.match(contractText, /二审阶段律师费______元/);
  assert.ok(result.pendingItems.some((item) => item.includes('二审阶段律师费未填写')));
  await assert.rejects(
    () => generateRetainer342Documents({
      ...baseRequest(caseId), feeType: 'semi-risk', feeAmount: '', secondInstanceFee: '10000',
      feeDesc: '', upfrontFee: '20000', riskRate: '12.5'
    }),
    RetainerInputError
  );
  const criminal = newCase('criminal');
  await assert.rejects(
    () => generateRetainer342Documents({
      ...baseRequest(criminal.profile.caseId), caseType: 'criminal', partyType: undefined,
      plaintiff: '委托人甲', defendant: '嫌疑人乙', cause: '诈骗罪', stage: '一审', detention: '测试看守所',
      clientIdNo: '440300199001010022', clientPhone: '13900000003', clientRelationship: '父子',
      feeAmount: '30000', secondInstanceFee: '18000', feeDesc: '30000元'
    }),
    RetainerInputError
  );
  const counsel = newCase('retainer');
  await assert.rejects(
    () => generateRetainer342Documents({
      ...baseRequest(counsel.profile.caseId), caseType: 'legal_counsel', partyType: undefined,
      plaintiff: '测试顾问客户', cause: '', defendant: '', stage: '',
      counselStartDate: '2026-01-01', counselEndDate: '2026-12-31', counselTerm: '一年',
      feeAmount: '50000', secondInstanceFee: '18000', feeDesc: '50000元'
    }),
    RetainerInputError
  );
});

test('3.4.2 收费方式：公司委托 固定/半风险/全风险 + 刑事(+委托人身份/关系) + 常年顾问补充', async () => {
  for (const [label, patch] of [
    ['fixed', { feeType: 'fixed' as const, feeAmount: '50000', secondInstanceFee: '18000', feeDesc: '50000元' }],
    ['semi_risk', { feeType: 'semi-risk' as const, feeAmount: '', secondInstanceFee: '', feeDesc: '', upfrontFee: '20000', riskRate: '12.5' }],
    ['pure_risk', { feeType: 'pure-risk' as const, feeAmount: '', secondInstanceFee: '', feeDesc: '', upfrontFee: '', riskRate: '15' }]
  ] as const) {
    const created = newCase();
    const result = await generateRetainer342Documents({
      ...baseRequest(created.profile.caseId), partyType: 'organization', plaintiff: '测试甲有限公司', defendant: '测试乙有限公司',
      legalRep: '测试王五', legalRepPosition: '经理', ...patch
    });
    assert.equal(result.files.length, 6, label);
    assert.ok(result.files.some((file) => file.fileName === '06诉讼风险告知书.docx'));
    const contractText = await textOf(absOf(created, result.files, '1 民事委托代理合同.docx'));
    assert.doesNotMatch(contractText, /\{\{/, label);
    assert.match(contractText, /指派 名册甲律师 为甲方的代理人/);
    const certText = await textOf(absOf(created, result.files, '3 法定代表人身份证明.docx'));
    assert.match(certText, /统一社会信用代码：______/);
    if (label === 'fixed') {
      assert.match(contractText, /固定收费模式/);
      assert.match(contractText, /一审阶段律师费50000元/);
      assert.match(contractText, /二审阶段律师费18000元/);
      assert.doesNotMatch(contractText, /甲方以现金以外的方式受偿/);
    }
    if (label === 'semi_risk') {
      assert.match(contractText, /半风险代理收费模式/);
      assert.match(contractText, /2\.半风险代理模式收费。甲方应在本合同签订后三日内支付前期律师费20000元/);
      assert.match(contractText, /实际回款总额的12\.5%/);
      assert.match(contractText, /4\.甲方以现金以外的方式受偿/);
      assert.match(contractText, /三者中的最高者作为风险代理律师费的计算基数/);
      assert.doesNotMatch(contractText, /百分之十二点五|60%/);
    }
    if (label === 'pure_risk') {
      assert.match(contractText, /全风险代理收费模式/);
      assert.match(contractText, /3\.全风险代理模式收费。甲方在收到执行回款或应收款项后3日内按照实际回款总额的15%/);
      assert.match(contractText, /4\.甲方以现金以外的方式受偿/);
      assert.doesNotMatch(contractText, /百分之十五|60%/);
    }
  }
  const criminal = newCase('criminal');
  const criminalResult = await generateRetainer342Documents({
    ...baseRequest(criminal.profile.caseId), lawyerIds: [lawyerA.id, lawyerB.id], caseType: 'criminal', partyType: undefined,
    plaintiff: '委托人甲', defendant: '嫌疑人乙', cause: '诈骗罪', stage: '一审', detention: '测试看守所',
    clientIdNo: '440300199001010022', clientPhone: '13900000003', clientRelationship: '父子',
    feeAmount: '30000', secondInstanceFee: '', feeDesc: '30000元'
  });
  assert.equal(criminalResult.files.length, 4);
  assert.ok(criminalResult.files.some((file) => file.fileName === '会见信.docx'));
  const contractText = await textOf(absOf(criminal, criminalResult.files, '1、刑事辩护委托合同.docx'));
  assert.doesNotMatch(contractText, /\{\{/);
  assert.match(contractText, /叁万元整/);
  assert.match(contractText, /诈骗罪/);
  const authText = await textOf(absOf(criminal, criminalResult.files, '2、刑事授权委托书.docx'));
  assert.match(authText, /委托人 委托人甲（身份证号码：440300199001010022；联系电话：13900000003）/);
  assert.match(authText, /名册甲律师、名册乙实习律师/);
  assert.match(authText, /委托人 委托人甲 与在押人员 嫌疑人乙 是父子关系/);
  assert.match(authText, /名册乙实习律师联系方式（电话）： 13800000002/);
  const meetingText = await textOf(absOf(criminal, criminalResult.files, '会见信.docx'));
  assert.match(meetingText, /指派我所 名册甲律师、名册乙实习律师 前往/);
  assert.match(meetingText, /经办律师：名册甲，电话：13800000001/);
  assert.doesNotMatch(meetingText, /居君|张文刚|\{\{/);
  const counsel = newCase('retainer');
  const counselResult = await generateRetainer342Documents({
    ...baseRequest(counsel.profile.caseId), lawyerIds: [lawyerA.id, lawyerB.id], caseType: 'legal_counsel', partyType: undefined,
    plaintiff: '测试顾问客户', cause: '', defendant: '', stage: '',
    counselStartDate: '2026-01-01', counselEndDate: '2026-12-31', counselTerm: '一年',
    feeAmount: '50000', secondInstanceFee: '', feeDesc: '50000元'
  });
  assert.equal(counselResult.files.length, 1);
  const counselText = await textOf(absOf(counsel, counselResult.files, '01常年法律顾问服务合同.docx'));
  assert.doesNotMatch(counselText, /\{\{/);
  assert.match(counselText, /聘请方（甲方）：测试顾问客户/);
  assert.match(counselText, /名册甲律师、名册乙实习律师团队/);
  assert.match(counselText, /2026-01-01起至2026-12-31止/);
});

test('3.4.2 生成律师事务所函：不填收费字段也可生成，仍带案号与名册律师', async () => {
  const created = newCase();
  const result = await generateRetainer342Documents({
    ...baseRequest(created.profile.caseId), feeAmount: '', secondInstanceFee: '', feeDesc: '', documentKinds: ['law_firm_letter'], caseNo: '（2026）粤0305民初1234号'
  });
  assert.equal(result.files.length, 1);
  const text = await textOf(absOf(created, result.files, '3 所函.docx'));
  assert.doesNotMatch(text, /\{\{/);
  assert.match(text, /名册甲律师/);
  assert.match(text, /（2026）粤0305民初1234号/);
  assert.equal(result.templateSnapshot?.length, 1);
  const rec = listTemplateGenerationRecords(created.profile.caseId, created.rootPath)[0];
  assert.equal(rec.inputsSnapshot.letterOnly, true);
});

test('3.4.2 输入校验：律师缺失/重复、全风险缺费率、未知程序性模板、跨组文书种类均拒绝', async () => {
  const created = newCase();
  const caseId = created.profile.caseId;
  await assert.rejects(() => generateRetainer342Documents({ ...baseRequest(caseId), lawyerIds: [] }), RetainerInputError);
  await assert.rejects(() => generateRetainer342Documents({ ...baseRequest(caseId), lawyerIds: [lawyerA.id, lawyerA.id] }), RetainerInputError);
  await assert.rejects(() => generateRetainer342Documents({ ...baseRequest(caseId), feeType: 'pure-risk', feeAmount: '', secondInstanceFee: '', feeDesc: '', riskRate: '' }), RetainerInputError);
  await assert.rejects(() => generateRetainer342Documents({ ...baseRequest(caseId), feeType: 'pure-risk', feeAmount: '', feeDesc: '', riskRate: '15' }), RetainerInputError);
  await assert.rejects(() => generateRetainer342Documents({ ...baseRequest(caseId), proceduralTemplateIds: ['Z9'] }), RetainerInputError);
  await assert.rejects(() => generateRetainer342Documents({ ...baseRequest(caseId), documentKinds: ['criminal_contract'] }), RetainerInputError);
  await assert.rejects(() => generateRetainer342Documents({ ...baseRequest(caseId), parties: [{ name: '共甲', partyType: 'individual' }], plaintiff: '别人' }), RetainerInputError);
});
