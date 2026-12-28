import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import mammoth from 'mammoth';
import { removeTempDir } from './helpers/winCompat.js';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'retainer-routes-')));
process.env.CASE_STORAGE_ROOT = path.join(tmp, 'cases');
process.env.KINGLEX_DATA_ROOT = path.join(tmp, 'private');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, listDocuments } = await import('../db.js');
const { createLawyer, listLawyers } = await import('../lawyerService.js');
const { listTemplateGenerationRecords } = await import('../templateRegistry.js');
const { resolveCaseNo } = await import('../retainerService.js');
const { registerRetainerRoutes } = await import('../routes/retainer.js');
const { registerTemplateRoutes } = await import('../routes/templates.js');

const app = Fastify();
registerRetainerRoutes(app);
registerTemplateRoutes(app);
const lawyer = createLawyer({ name: '合成甲', phone: '13800000001', isDefault: true });
const colleague = createLawyer({ name: '合成乙', phone: '13800000002' });
const letter = {
  lawyerIds: [lawyer.id], caseType: 'civil', partyType: 'individual',
  plaintiff: '合成丙', defendant: '合成丁', cause: '买卖合同纠纷', stage: '一审',
  court: '合成区人民法院', documentKinds: ['law_firm_letter']
};
let serial = 0;
function fixture(caseNumber = '') {
  const { profile, rootPath } = createNewCase({
    caseName: '合成委托路由' + ++serial, causeOfAction: letter.cause, court: letter.court, caseNumber
  });
  const { caseId } = profile;
  const url = '/api/cases/' + caseId + '/retainer/';
  const records = () => listTemplateGenerationRecords(caseId, rootPath);
  const initialDocs = listDocuments(caseId).length;
  return {
    rootPath,
    generate: (payload: object) => app.inject({ method: 'POST', url: url + 'generate', payload }),
    validate: (payload: object) => app.inject({ method: 'POST', url: url + 'validate', payload }),
    records,
    untouched() {
      assert.equal(records().length, 0);
      assert.equal(listDocuments(caseId).length, initialDocs);
      assert.equal(fs.readdirSync(rootPath, { recursive: true }).some((item) => String(item).endsWith('.docx')), false);
    }
  };
}

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(tmp);
});

test('向导预检按需回读案件出件字段，不采信表单覆盖值，也不回传其他资料', async () => {
  const ctx = fixture('（2026）粤0305民初123号');
  const input = { ...letter, contentVersion: '342', court: '拟改机关' };
  assert.deepEqual((await ctx.validate(input)).json(), { ok: true, issues: [] });
  const check = (await ctx.validate({ ...input, includeIntakeProfile: true })).json();
  assert.deepEqual(check.intakeProfile, {
    businessCategory: 'civil', stage: '一审', causeOfAction: letter.cause, caseNumber: '（2026）粤0305民初123号',
    court: letter.court, attorney: '', ourParties: [], opponentParties: []
  });
  ctx.untouched();
});

test('M5-38 两版预检及生成核对旧档独改，返回冲突字段，同值待保存和独立备注可重试', async () => {
  const { legacyProfilePath } = await import('../casePortableMetadata.js');
  for (const contentVersion of ['342', 'legacy']) {
    const ctx = fixture();
    const input = { ...letter, contentVersion, includeIntakeProfile: true };
    const before = (await ctx.validate(input)).json();
    const file = legacyProfilePath(ctx.rootPath);
    const current = JSON.parse(fs.readFileSync(file, 'utf8'));
    const pending = { ...current, court: '旧档独改法院', notes: '另窗备注' };
    fs.writeFileSync(file, JSON.stringify(pending));
    const checked = { ...input, ...before.target, expectedProfile: before.intakeProfile };
    for (const result of [await ctx.validate(input), await ctx.validate(checked), await ctx.generate(checked), await ctx.generate(input)]) {
      assert.equal(result.statusCode, 409, result.body);
      assert.equal(result.json().code, 'CASE_PROFILE_CONFLICT');
      assert.deepEqual(result.json().fields, ['court']);
      assert.match(result.json().message, /旧档案/);
    }
    const retry = { ...input, court: pending.court, proposedPatch: { court: pending.court } };
    assert.equal((await ctx.validate(retry)).json().ok, true);
    assert.equal((await ctx.generate(retry)).statusCode, 409);
    ctx.untouched();
    assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify(pending));
    const note = JSON.stringify({ ...current, notes: pending.notes });
    fs.writeFileSync(file, note);
    assert.equal((await ctx.validate(checked)).json().ok, true);
    const result = await ctx.generate(checked);
    assert.equal(result.statusCode, 200, result.body);
    assert.equal(fs.readFileSync(file, 'utf8'), note);
    assert.equal(ctx.records().length, 1);
  }
});

test('默认主办仅接受布尔值，错误创建和更新都保留原名册，合法切换仍唯一', async () => {
  const before = listLawyers();
  for (const isDefault of ['false', 1, null]) {
    const create = await app.inject({ method: 'POST', url: '/api/lawyers', payload: { name: '合成肖', isDefault } });
    const update = await app.inject({ method: 'PATCH', url: '/api/lawyers/' + colleague.id, payload: { isDefault } });
    assert.equal(create.statusCode, 400);
    assert.equal(update.statusCode, 400);
    assert.deepEqual(listLawyers(), before);
  }
  const patch = (id: string, isDefault: boolean) =>
    app.inject({ method: 'PATCH', url: '/api/lawyers/' + id, payload: { isDefault } });
  assert.equal((await patch(colleague.id, true)).statusCode, 200);
  assert.deepEqual(listLawyers().filter((item) => item.isDefault).map((item) => item.id), [colleague.id]);
  assert.equal((await patch(lawyer.id, false)).statusCode, 200);
  assert.deepEqual(listLawyers().filter((item) => item.isDefault).map((item) => item.id), [colleague.id]);
});

test('版本、目录和选择非法时两版统一在出件前返回 400 并定位字段，缺省版本仍走旧版', async () => {
  const ctx = fixture();
  const invalid: Array<[string, unknown]> = [
    ['contentVersion', '3.4.2'], ['contentVersion', null], ['targetDir', []], ['targetDir', 'relative'],
    ['lawyerIds', lawyer.id], ['lawyerIds', [lawyer.id, ' ']], ['lawyerIds', [lawyer.id, ' ' + lawyer.id]],
    ['documentKinds', 'law_firm_letter'], ['documentKinds', [['law_firm_letter']]],
    ['proceduralTemplateIds', 'A8'], ['proceduralTemplateIds', [' ']], ['proceduralTemplateIds', [1]]
  ];
  for (const contentVersion of ['legacy', '342']) {
    for (const [field, value] of invalid) {
      const input = { ...letter, contentVersion, [field]: value };
      const check = await ctx.validate(input);
      assert.equal(check.json().issues[0].field, field);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().fieldPaths[0].field, field);
    }
  }
  assert.equal((await ctx.generate({ ...letter, proceduralTemplateIds: ['A8'] })).statusCode, 400);
  ctx.untouched();
  const valid = await ctx.generate(letter);
  assert.equal(valid.statusCode, 200, valid.body);
  assert.equal(valid.json().files.length, 1);
  assert.equal(ctx.records().length, 1);
});

test('按选中顺序核对预期姓名，名册改名或顺序错误不出件，旧调用和新姓名均可生成', async () => {
  const ctx = fixture();
  const changed = createLawyer({ name: '合成戊' });
  const update = await app.inject({ method: 'PATCH', url: '/api/lawyers/' + changed.id, payload: { name: '合成己' } });
  assert.equal(update.statusCode, 200);
  const input = { ...letter, lawyerIds: [changed.id, lawyer.id] };
  for (const contentVersion of ['legacy', '342']) {
    for (const expectedLawyerNames of [['合成戊', lawyer.name], [lawyer.name, '合成己'], ['合成己']]) {
      const result = await ctx.generate({ ...input, contentVersion, expectedLawyerNames });
      assert.equal(result.statusCode, 400);
      assert.equal(result.json().fieldPaths[0].field, 'lawyerIds');
    }
  }
  ctx.untouched();
  for (const expectedLawyerNames of [undefined, ['合成己', lawyer.name]]) {
    const result = await ctx.generate({ ...input, contentVersion: '342', expectedLawyerNames });
    assert.equal(result.statusCode, 200, result.body);
  }
  assert.equal(ctx.records().length, 2);
});

test('两版出件与预检均拒绝空名单和刑事多签约方，保留民事多人及仅填明细', async () => {
  const criminal = {
    ...letter, caseType: 'criminal', crime: '盗窃罪', cause: undefined, feeAmount: '8000',
    clientIdNo: 'TEST-ONE', clientPhone: '13000000009', clientRelationship: '朋友', documentKinds: ['criminal_authorization']
  };
  for (const contentVersion of ['legacy', '342']) {
    const ctx = fixture();
    for (const [payload, field] of [
      [{ ...letter, plaintiff: '、 \n；' }, 'plaintiff'], [{ ...letter, defendant: '；' }, 'defendant'],
      [{ ...criminal, plaintiff: '、' }, 'plaintiff'], [{ ...criminal, defendant: ';' }, 'defendant'],
      ...['、', ';', '；', '\n'].map((separator) => [{ ...criminal, plaintiff: '合成丙' + separator + '合成戊' }, 'plaintiff'] as const)
    ] as const) {
      const input = { ...payload, contentVersion };
      assert.equal((await ctx.validate(input)).json().issues[0].field, field);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().fieldPaths[0].field, field);
    }
    ctx.untouched();
    const names = ['合成丙', '合成戊'];
    for (const input of [
      { ...letter, contentVersion, plaintiff: names.join('、') },
      { ...letter, contentVersion, plaintiff: names.join('\r\n') },
      { ...letter, contentVersion, plaintiff: undefined, parties: names.map((name) => ({ name, partyType: 'individual' })) }
    ]) {
      assert.equal((await ctx.validate(input)).json().ok, true);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 200, result.body);
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, result.json().files[0].relPath) });
      for (const name of names) assert.ok(doc.value.includes(name));
    }
  }
});

test('3.4.2 刑事与常顾预检、直接生成均拒绝当事人明细，省略与空数组照常出件', async () => {
  const common = { contentVersion: '342', lawyerIds: [lawyer.id], plaintiff: '合成甲方', feeAmount: '8000' };
  for (const request of [
    { ...common, caseType: 'criminal', crime: '盗窃罪', stage: '一审', defendant: '合成乙方', documentKinds: ['criminal_authorization'] },
    { ...common, caseType: 'legal_counsel', counselStartDate: '2027-01-01', counselEndDate: '2027-12-31', counselTerm: '壹年' }
  ]) {
    const ctx = fixture();
    for (const parties of [[{ name: '合成另一人', partyType: 'individual' }], '合成甲方、合成另一人', {}]) {
      const input = { ...request, parties };
      const problem = (await ctx.validate(input)).json().issues[0];
      assert.equal(problem.field, 'parties');
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().message, problem.message);
    }
    ctx.untouched();
    for (const input of [request, { ...request, parties: [] }]) {
      assert.equal((await ctx.validate(input)).json().ok, true);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 200, result.body);
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, result.json().files[0].relPath) });
      assert.ok(doc.value.includes(common.plaintiff));
    }
    assert.equal(ctx.records().length, 2);
  }
});

test('M5-35 两版逐项核对代理阶段，拒绝被清洗为空的项目，保留自由填写', async () => {
  const ctx = fixture();
  const input = { ...letter, contentVersion: '342', includeIntakeProfile: true };
  for (const stage of ['阶段', '阶段待填', '（待填）阶段', '待填阶段。', '一审阶段、（待填）阶段', '一审／阶段：待补充', '代理阶段 暂缺', '一审\n待填阶段', '一审、、二审', '、、', '阶段、 / 仲裁阶段，和解磋商；', '待填阶段', '一审/待填阶段', '阶段 、 阶段，,；; / \n阶段阶段']) {
    const check = (await ctx.validate({ ...input, stage })).json();
    assert.equal(check.ok, false);
    assert.deepEqual(check.issues.map((item: { field: string }) => item.field), ['stage']);
    assert.equal(check.intakeProfile, undefined);
    const generated = await ctx.generate({ ...input, stage });
    assert.equal(generated.statusCode, 400, generated.body);
    assert.match(generated.json().message, /代理阶段不能为空/);
  }
  ctx.untouched();
  for (const stage of ['阶段', '/', '阶段待填', '（待填）阶段', '待填阶段。', '一审阶段、（待填）阶段', '代理阶段：待核实', '一审/阶段待定', '一审\n待填阶段', '一审、、二审', '待填阶段', '一审、待核实阶段', '待补充阶段，二审']) {
    const legacy = { ...letter, contentVersion: 'legacy', stage };
    assert.equal((await ctx.validate(legacy)).json().issues[0]?.field, 'stage');
    assert.equal((await ctx.generate(legacy)).statusCode, 400);
  }
  ctx.untouched();
  for (const stage of ['一审阶段', '仲裁阶段，和解磋商']) {
    const check = (await ctx.validate({ ...input, stage })).json();
    assert.ok(check.ok && check.intakeProfile);
    const generated = await ctx.generate({ ...input, stage });
    assert.equal(generated.statusCode, 200, generated.body);
    assert.equal(generated.json().files.length, 1);
    const { recordId, files } = generated.json();
    assert.equal(ctx.records().find((record) => record.id === recordId)?.inputsSnapshot.stage, stage);
    const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, files[0].relPath) });
    assert.ok(doc.value.includes(stage.split('，')[0]), doc.value);
  }
});

test('预检和两版逐人核对占位姓名，民事对方与案由使用同一规则', async () => {
  const criminal = { ...letter, caseType: 'criminal', cause: undefined, crime: '盗窃罪', feeAmount: '8000', documentKinds: ['criminal_authorization'] };
  for (const contentVersion of ['legacy', '342']) {
    const ctx = fixture();
    for (const [payload, field] of [
      ...['合成甲，待填', '待补充,合成乙', '合成甲/待核实', '合成甲\r待填', '合成甲，合成乙'].flatMap((name) => [
        [{ ...letter, plaintiff: name }, 'plaintiff'] as const, [{ ...letter, defendant: name }, 'defendant'] as const
      ]),
      [{ ...letter, defendant: '对方当事人、' }, 'defendant'], [{ ...letter, defendant: '；对方' }, 'defendant'],
      [{ ...letter, defendant: '合成甲; 对方当事人' }, 'defendant'], [{ ...letter, defendant: '对方' }, 'defendant'],
      [{ ...letter, plaintiff: '待核实、' }, 'plaintiff'], [{ ...letter, plaintiff: '合成甲、待补充' }, 'plaintiff'],
      [{ ...letter, cause: '案由' }, 'cause'], [{ ...letter, cause: '民事案件' }, 'cause'],
      [{ ...criminal, defendant: '合成丙\r\n待核实' }, 'defendant'],
      [{ ...criminal, plaintiff: '；待填' }, 'plaintiff'],
      [{ ...letter, caseType: 'legal_counsel', plaintiff: '合成甲；待核实' }, 'plaintiff']
    ] as const) {
      const input = { ...payload, contentVersion };
      const check = await ctx.validate(input);
      assert.equal(check.json().issues[0]?.field, field, check.body);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().fieldPaths[0]?.field, field);
    }
    ctx.untouched();
    const input = { ...letter, contentVersion, plaintiff: '合成甲，乙有限公司', defendant: '合成对方、合成丁' };
    assert.equal((await ctx.validate(input)).json().ok, true);
    const ok = await ctx.generate(input);
    assert.equal(ok.statusCode, 200, ok.body);
    const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, ok.json().files[0].relPath) });
    assert.ok(doc.value.includes(input.plaintiff) && doc.value.includes(input.defendant));
  }
});

test('M5-28、29 两版组织名称保留成对括注与英文逗号，代表人证明逐行核对', async () => {
  for (const contentVersion of ['342', 'legacy']) {
    const ctx = fixture();
    const base = { ...letter, partyType: 'organization', contentVersion, feeAmount: '2000', documentKinds: undefined };
    for (const name of ['合成甲，待填', '甲公司,乙公司', '（待 填）', '待 填，甲有限公司', '甲公司（深圳），乙公司']) {
      const bad = { ...base, plaintiff: undefined, parties: [{ name, partyType: 'organization' }] };
      assert.equal((await ctx.validate(bad)).json().issues[0]?.field, 'parties');
      assert.equal((await ctx.generate(bad)).statusCode, 400);
    }
    ctx.untouched();
    for (const name of ['合成乙、待 填', '甲、（待填）', '待 填，合成甲有限公司']) {
      for (const key of ['plaintiff', 'defendant']) {
        const bad = { ...letter, contentVersion, [key]: name };
        assert.equal((await ctx.validate(bad)).json().issues[0]?.field, key);
        assert.equal((await ctx.generate(bad)).statusCode, 400);
      }
    }
    ctx.untouched();
    for (const name of ['合成甲（设备、材料）有限公司', 'Example Co., Ltd.', 'Northwind Trading, Ltd.（深圳分公司）', 'Example Co., Ltd. (Shenzhen Branch)']) {
      const party = { name, partyType: 'organization', legalRep: '合成代表', creditCode: 'TEST-X' };
      const payload = { ...base, plaintiff: name, parties: [party] };
      assert.equal((await ctx.validate(payload)).json().ok, true);
      const result = await ctx.generate(payload);
      assert.equal(result.statusCode, 200, result.body);
      const { files, recordId } = result.json();
      assert.equal(files.length, 6);
      const certs = files.filter((file: { kind: string }) => file.kind === 'legal_rep_certificate');
      assert.equal(certs.length, 1);
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, certs[0].relPath) });
      for (const value of [name, party.legalRep, party.creditCode]) assert.ok(doc.value.includes(value), doc.value);
      assert.equal(ctx.records().find((item) => item.id === recordId)?.inputsSnapshot.plaintiff, name);
    }
  }
});

test('M5-28 两版清单的六字简称不截断双方成对括注，普通简称与刑事标题不变', async () => {
  for (const contentVersion of ['legacy', '342']) {
    const ctx = fixture();
    const base = { ...letter, contentVersion, feeAmount: '2000', partyType: 'organization', documentKinds: ['client_checklist_org'] };
    for (const [plaintiff, defendant, expected] of [
      ['虚构星环（器件、配套）有限公司', '虚构乙（原料、集成）有限公司', '虚构星环（器件、配套）vs虚构乙（原料、集成）'],
      ['合成甲乙丙(机电、维护)商行', '合成乙【材料〔集成〕】商行', '合成甲乙丙(机电、维护)vs合成乙【材料〔集成〕】'],
      ['合成（甲）乙科技有限公司', '虚构机构名称（深圳）有限公司', '合成（甲）乙vs虚构机构名称'],
      ['普通甲有限公司', '普通乙有限责任公司', '普通甲vs普通乙']
    ]) {
      const parties = [{ name: plaintiff, partyType: 'organization' }];
      const result = await ctx.generate({ ...base, plaintiff, defendant, parties });
      assert.equal(result.statusCode, 200, result.body);
      const { files, recordId } = result.json();
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, files[0].relPath) });
      assert.ok(doc.value.includes(expected + ' ' + letter.cause), doc.value);
      const record = ctx.records().find(row => row.id === recordId)!;
      assert.equal(record.inputsSnapshot.plaintiff, plaintiff);
      assert.equal(record.inputsSnapshot.defendant, defendant);
      assert.equal(record.outputFiles[0].sha256, files[0].sha256);
    }
    const result = await ctx.generate({ contentVersion, caseType: 'criminal', lawyerIds: letter.lawyerIds, stage: '一审',
      plaintiff: '合成李甲', defendant: '合成刑事当事人甲', crime: '盗窃罪', feeAmount: '2000',
      clientRelationship: '朋友', documentKinds: ['client_checklist_criminal'] });
    assert.equal(result.statusCode, 200, result.body);
    const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, result.json().files[0].relPath) });
    assert.ok(doc.value.includes('合成刑事当事人甲涉嫌盗窃罪一案'), doc.value);
  }
});

test('刑事双方各一人时按有效姓名核对本人关系，授权书与留痕去掉空分隔项', async () => {
  const client = '合成陈甲';
  const other = '合成吴乙';
  for (const contentVersion of ['legacy', '342']) {
    const ctx = fixture();
    const base = {
      lawyerIds: [lawyer.id], contentVersion, caseType: 'criminal', crime: '盗窃罪', stage: '一审',
      feeAmount: '8000', documentKinds: ['criminal_authorization']
    };
    for (const [plaintiff, defendant, clientRelationship] of [
      [client, client + '、', '朋友'], ['；' + client, client, '朋友'], [client + ';', client + '、', ''],
      [client, other + '、', '本人'], [client + '；', other, '本人']
    ]) {
      const input = { ...base, plaintiff, defendant, clientRelationship };
      const check = await ctx.validate(input);
      assert.equal(check.json().issues[0]?.field, 'clientRelationship', check.body);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().fieldPaths[0].field, 'clientRelationship');
    }
    ctx.untouched();
    for (const [plaintiff, defendant, clientRelationship, printedDefendant] of [
      [client, client, '本人', client], [client + '、', '；' + client, '本人', client],
      [client, other, '朋友', other], ['; ' + client, other + '；', '朋友', other],
      [client, other + '、合成周丙', '朋友', other + '、合成周丙']
    ]) {
      const input = { ...base, plaintiff, defendant, clientRelationship };
      const check = await ctx.validate(input);
      assert.equal(check.json().ok, true, check.body);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 200, result.body);
      const { files, recordId } = result.json();
      const snapshot = ctx.records().find((record) => record.id === recordId)?.inputsSnapshot;
      assert.deepEqual([snapshot?.plaintiff, snapshot?.defendant, snapshot?.clientRelationship], [client, printedDefendant, clientRelationship]);
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, files[0].relPath) });
      assert.ok(doc.value.includes('委托人 ' + client));
      assert.doesNotMatch(doc.value, /[；;、]\s*合成陈甲|合成陈甲[、；;]/);
      if (clientRelationship === '本人') assert.doesNotMatch(doc.value, /是本人关系/);
      else assert.ok(doc.value.includes('与在押人员 ' + printedDefendant + ' 是朋友关系'));
    }
  }
});

test('两版仅在出具法定代表人身份证明时要求多位委托方逐人核对，保留单家和仅出所函', async () => {
  const plaintiff = '合成合同管理公司、合成乙公司';
  const parties = plaintiff.split('、').map((name, i) => ({
    name, partyType: 'organization', legalRep: '合成代表' + i, creditCode: 'TEST-' + i
  }));
  for (const contentVersion of ['legacy', '342']) {
    const ctx = fixture();
    const payload = {
      ...letter, contentVersion, partyType: 'organization', plaintiff, legalRep: '全局代表',
      feeType: 'fixed', feeAmount: '1000', documentKinds: ['legal_rep_certificate']
    };
    for (const separator of ['\n', '\r\n']) {
      const name = plaintiff.replace('、', separator);
      const input = {
        ...payload, plaintiff: separator === '\n' ? name : undefined, parties: [{ ...parties[0], name, legalRep: '' }],
        documentKinds: ['civil_authorization_org', 'legal_rep_certificate']
      };
      const check = await ctx.validate(input);
      assert.equal(check.json().issues[0]?.field, 'parties', check.body);
      assert.match(check.json().issues[0].message, /分隔符/);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().fieldPaths[0].field, 'parties');
      assert.match(result.json().message, /分隔符/);
    }
    for (const input of [payload, { ...payload, documentKinds: undefined, parties: [], plaintiff: plaintiff.replace('、', '；') }]) {
      const check = await ctx.validate(input);
      assert.equal(check.json().issues[0]?.field, 'parties', check.body);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().fieldPaths[0].field, 'parties');
    }
    ctx.untouched();
    for (const input of [{ ...payload, plaintiff: parties[0].name }, { ...payload, documentKinds: ['law_firm_letter'] }]) {
      assert.equal((await ctx.validate(input)).json().ok, true);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 200, result.body);
      assert.deepEqual(result.json().files.map((file: { kind: string }) => file.kind), input.documentKinds);
    }
    const split = await ctx.generate({ ...payload, parties });
    assert.equal(split.statusCode, 200, split.body);
    const { files } = split.json();
    assert.equal(files.length, parties.length);
    for (const [i, party] of parties.entries()) {
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, files[i].relPath) });
      assert.ok(doc.value.includes(party.name) && doc.value.includes(party.legalRep) && doc.value.includes(party.creditCode));
      assert.ok(!doc.value.includes('全局代表') && !doc.value.includes(parties[1 - i].name));
    }
  }
});

test('342 直接出件与预检按分核对固定收费和二审金额，规范值入合同，原文留痕', async () => {
  const ctx = fixture();
  const base = { ...letter, contentVersion: '342', feeType: 'fixed', documentKinds: ['civil_contract'], feeAmount: '2000' };
  for (const [patch, field] of [
    [{ feeAmount: '2千元' }, 'feeAmount'], [{ feeAmount: '1亿' }, 'feeAmount'],
    [{ feeAmount: '1万5' }, 'feeAmount'], [{ feeAmount: '0' }, 'feeAmount'],
    [{ feeDesc: '9000元' }, 'feeDesc'], [{ feeDesc: '2000.01' }, 'feeDesc'], [{ feeDesc: '2千元' }, 'feeDesc'],
    [{ feeAmount: 9000, feeDesc: '2000元' }, 'feeAmount'], [{ feeDesc: 9000 }, 'feeDesc'],
    [{ secondInstanceFee: '1,23' }, 'secondInstanceFee'], [{ secondInstanceFee: '0' }, 'secondInstanceFee'],
    [{ secondInstanceFee: '2千元' }, 'secondInstanceFee'], [{ secondInstanceFee: '1.001' }, 'secondInstanceFee'],
    [{ secondInstanceFee: 9000 }, 'secondInstanceFee']
  ] as const) {
    const input = { ...base, ...patch };
    const check = await ctx.validate(input);
    assert.equal(check.json().issues[0]?.field, field, check.body);
    const result = await ctx.generate(input);
    assert.equal(result.statusCode, 400, result.body);
    assert.equal(result.json().fieldPaths[0]?.field, field);
  }
  ctx.untouched();
  for (const [feeAmount, feeDesc, secondInstanceFee, first, second] of [
    ['8，000', '0.8万元', '6，000.25', '8000', '6000.25'],
    ['2000.01', '2,000.01元', '0.01', '2000.01', '0.01'],
    ['', '3万元', '0.5万', '30000', '5000']
  ]) {
    const input = { ...base, feeAmount, feeDesc, secondInstanceFee };
    const check = await ctx.validate(input);
    assert.equal(check.json().ok, true, check.body);
    const result = await ctx.generate(input);
    assert.equal(result.statusCode, 200, result.body);
    const { files, recordId } = result.json();
    const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, files[0].relPath) });
    assert.ok(doc.value.includes('一审阶段律师费' + first + '元'));
    assert.ok(doc.value.includes('二审阶段律师费' + second + '元'));
    const snapshot = ctx.records().find((item) => item.id === recordId)?.inputsSnapshot;
    assert.equal(snapshot?.feeDesc, feeAmount || feeDesc);
    assert.equal(snapshot?.secondInstanceFee, secondInstanceFee);
  }
});

test('342 半风险合同使用规范金额与比例，直接出件与预检均拒绝单位截断或矛盾描述', async () => {
  const base = { ...letter, contentVersion: '342', feeType: 'semi-risk', feeDesc: '', upfrontFee: '2000', riskRate: '5' };
  for (const [partyType, kind] of [['individual', 'civil_contract'], ['organization', 'civil_contract_org']]) {
    const ctx = fixture();
    const contract = { ...base, partyType, documentKinds: [kind] };
    for (const [patch, field] of [
      [{ upfrontFee: '2千元' }, 'upfrontFee'], [{ upfrontFee: '2亿元' }, 'upfrontFee'],
      [{ upfrontFee: '9.001' }, 'upfrontFee'], [{ upfrontFee: '3,00' }, 'upfrontFee'],
      [{ upfrontFee: 2000, feeDesc: '前期2万元加回款5%' }, 'upfrontFee'],
      [{ riskRate: '1,5' }, 'riskRate'], [{ riskRate: '5%%' }, 'riskRate'],
      [{ riskRate: '', feeDesc: '前期2000元加回款5%' }, 'riskRate'],
      [{ feeDesc: '前期3万元加回款8%' }, 'feeDesc'], [{ feeDesc: '前期2000元加回款5.01%' }, 'feeDesc'],
      [{ feeDesc: '前期2千元加回款5%' }, 'feeDesc'], [{ feeAmount: '3000' }, 'feeAmount']
    ] as const) {
      const input = { ...contract, ...patch };
      const preflight = await ctx.validate(input);
      assert.equal(preflight.json().issues[0]?.field, field, preflight.body);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().fieldPaths[0]?.field, field);
    }
    ctx.untouched();
    for (const [upfrontFee, riskRate, feeDesc, amount, rate] of [
      ['2万元', '5%', '前期2万元加回款5%', '20000', '5'],
      ['2，000.15元', '12.50％', '', '2000.15', '12.5'],
      ['2000', '5', '前期2000元，按执行回款5%', '2000', '5']
    ]) {
      const input = { ...contract, upfrontFee, riskRate, feeDesc };
      assert.equal((await ctx.validate(input)).json().ok, true);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 200, result.body);
      const { files, recordId } = result.json();
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, files[0].relPath) });
      assert.ok(doc.value.includes('前期律师费' + amount + '元'), doc.value);
      assert.ok(doc.value.includes(rate + '%'));
      const snapshot = ctx.records().find((record) => record.id === recordId)?.inputsSnapshot;
      assert.equal(snapshot?.feeDesc, '前期' + amount + '元，按执行回款' + rate + '%');
    }
    const old = await ctx.generate({ ...contract, upfrontFee: undefined, riskRate: undefined, feeDesc: '前期2万元加回款5%' });
    assert.equal(old.statusCode, 200, old.body);
    const text = await mammoth.extractRawText({ path: path.join(ctx.rootPath, old.json().files[0].relPath) });
    assert.match(text.value, /前期律师费20000元/);
    const freeLetter = await ctx.generate({ ...letter, contentVersion: '342', partyType, feeType: 'semi-risk' });
    assert.equal(freeLetter.statusCode, 200, freeLetter.body);
  }
});

test('342 半风险合同旧描述不能截取金额片段，完整金额和中文比例仍可直接出件', async () => {
  const base = { ...letter, contentVersion: '342', feeType: 'semi-risk' };
  for (const [partyType, kind] of [['individual', 'civil_contract'], ['organization', 'civil_contract_org']]) {
    const ctx = fixture();
    const contract = { ...base, partyType, documentKinds: [kind] };
    for (const amount of [
      '2千元', '2亿元', '2 千 元', '2.5億', '2万亿', '2百万元', '2美元', '2k', '2加元', '.5万元',
      '2万亿元', '2万加元', '2万人民币加元', '2万整亿元'
    ]) {
      const input = { ...contract, feeDesc: '前期' + amount + '加回款5%' };
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 400, result.body);
      assert.match(result.json().message, /金额.*单位|单位.*金额/);
    }
    for (const amount of ['2,00元', '2.005万元', '2万另计2000元']) {
      const result = await ctx.generate({ ...contract, feeDesc: '前期' + amount + '加回款5%' });
      assert.equal(result.statusCode, 400, result.body);
    }
    for (const feeDesc of ['前期一万2000元+回款5%', '前期2000元伍角+回款5%', '前期2000元加收一万元+回款5%',
      '前期2000元+回款.5%', '前期2000元+回款5%另付伍元', '前期2万+回款百分之五点', '前期2万元，后期按实际回款总额的5%收取律师费另加200元',
      '前期律师费为2万元加收3万元按回款5%', '前期2万元，按实际到账金额的3至5%']) {
      const result = await ctx.generate({ ...contract, feeDesc });
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().fieldPaths[0].field, 'feeDesc');
    }
    ctx.untouched();
    for (const [feeDesc, amount, rate] of [
      ['前期2万元加回款5%', '20000', '5'], ['前期2000加回款5%', '2000', '5'],
      ['前期2万+5%', '20000', '5'], ['前期2万再加回款5%', '20000', '5'],
      ['前期2万人民币，按回款5%', '20000', '5'], ['前期2万整加回款5%', '20000', '5'],
      ['前期2万并按回款的5%收费', '20000', '5'], ['前期2万加上回款金额的5%', '20000', '5'],
      ['前期2000另计回款额的5%', '2000', '5'], ['前期2万另收实际回款的百分之五', '20000', '5'],
      ['前期2,000.15元，按执行回款12.5%', '2000.15', '12.5'],
      ['前期2,000元+回款0.5 %', '2000', '0.5'],
      ['前期2万元，5%', '20000', '5'],
      ['前期2万元，后期按回款5%', '20000', '5'], ['前期2万元，风险比例5%', '20000', '5'],
      ['前期2万元另按实际回款额的5%计取', '20000', '5'],
      ['前期2万元，律师费按照实际回款额的5%收取', '20000', '5'],
      ['前期3000元+回款额的百分之五', '3000', '5'],
      ['前期2万元，后期按实际回款总额的5%收取律师费', '20000', '5'],
      ['前期2万元，另按实际回款金额的5%计收', '20000', '5'],
      ['前期2万元，按实际到账金额的5%', '20000', '5'],
      ['前期律师费为2万元，按回款的5%计取', '20000', '5'],
      ['前期2万元加收回款总额的5%', '20000', '5'],
      ['前期人民币2万元，后期按回款总额的5%支付', '20000', '5'],
      ['前期2万元，风险代理费按实际回款额的5%收取', '20000', '5']
    ]) {
      const input = { ...contract, feeDesc };
      assert.equal((await ctx.validate(input)).json().issues[0]?.field, 'upfrontFee');
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 200, result.body);
      const { files, recordId } = result.json();
      assert.equal(files.length, 1);
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, files[0].relPath) });
      assert.ok(doc.value.includes('前期律师费' + amount + '元'));
      assert.ok(doc.value.includes('实际回款总额的' + rate + '%'));
      assert.equal(ctx.records().find((record) => record.id === recordId)?.inputsSnapshot.feeDesc, feeDesc);
    }
  }
});

test('M5-39、40 所函和清单带既有百分号时不重复添加单位', async () => {
  for (const feeType of ['semi-risk', 'pure-risk']) {
    const ctx = fixture();
    for (const kind of ['law_firm_letter', 'client_checklist']) {
      const input = { ...letter, contentVersion: '342', feeType, riskRate: '5％', documentKinds: [kind],
        upfrontFee: feeType === 'semi-risk' ? '2万' : undefined };
      assert.equal((await ctx.validate(input)).json().ok, true);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 200, result.body);
      const { recordId, files } = result.json();
      assert.equal(files[0].kind, kind);
      assert.equal(ctx.records().find((row) => row.id === recordId)?.inputsSnapshot.feeDesc, feeType === 'semi-risk' ? '前期2万+5%' : '5%');
    }
  }
});

test('342 全风险合同预检和出件核对完整比例、描述一致性，正文与留痕只有一个百分号', async () => {
  const base = { ...letter, contentVersion: '342', feeType: 'pure-risk', feeDesc: '', riskRate: '5' };
  for (const [partyType, kind] of [['individual', 'civil_contract'], ['organization', 'civil_contract_org']]) {
    const ctx = fixture();
    const contract = { ...base, partyType, documentKinds: [kind] };
    for (const [patch, field] of [
      ...['1,5', '0', '-5', '100.01', '1.001', '1e1', '5%%', '5%其他', 5].map((riskRate) => [{ riskRate }, 'riskRate'] as const),
      ...['17%', '回款额的17%', '按执行回款17％', '回款额的百分之十七', '回款额的5%和17%'].map((feeDesc) => [{ feeDesc }, 'feeDesc'] as const),
      ...['百分之5萬', '百分之5/10', '百分之5至10', '百分之5-10', '负5%', '（17）%', '百分之（十七）', '百分之：壹拾柒', '百分之五.五', '百分之未填', '伍%及（１７）％', '5%%', '1,5%', '百分之贰拾', '百分之壹拾柒', '十七%', '二十％', '百 分 之 十 七', '百分之百', '5%（百分之拾柒）']
        .map((rate) => [{ feeDesc: '按执行回款额的' + rate + '收取律师费' }, 'feeDesc'] as const),
      [{ documentKinds: undefined, feeDesc: '回款额的17%' }, 'feeDesc'],
      [{ upfrontFee: '2000' }, 'upfrontFee'], [{ feeAmount: '2000' }, 'feeAmount']
    ] as const) {
      const input = { ...contract, ...patch };
      const preflight = await ctx.validate(input);
      assert.equal(preflight.json().issues[0]?.field, field, preflight.body);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().fieldPaths[0]?.field, field);
      assert.equal(result.json().message, preflight.json().issues[0].message);
    }
    ctx.untouched();
    for (const feeDesc of ['全风险按回款5%', '纯风险：回款额的百分之五', '风险比例为5%']) {
      const old = await ctx.generate({ ...contract, riskRate: undefined, feeDesc });
      assert.equal(old.statusCode, 200, old.body);
      const { files, recordId } = old.json();
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, files[0].relPath) });
      assert.match(doc.value, /实际回款总额的5%/);
      assert.equal(ctx.records().find((record) => record.id === recordId)?.inputsSnapshot.feeDesc, feeDesc);
    }
    for (const [riskRate, feeDesc, expected] of [
      ['5', '', '5%'], ['5%', '回款额的5%', '5%'], ['5％', '按执行回款5％', '5%'],
      [' 5.00% ', '按实际回款总额的 5.00 %', '5%'], ['12.50％', '回款额的百分之十二点五', '12.5%'],
      ['5%', '按回款（５）％（百分之（伍））', '5%'],
      ['5%', '按回款5%（百分之五）', '5%'],
      ['5', '按实际回款的百分之五.', '5%'], ['5', '回款比例为百分之伍．', '5%'],
      ['5', '按回款的百分之五，5％计取', '5%'], ['5', '回款比例百分之5，5％计取', '5%'],
      ['5.5', '按回款的伍点伍％计取', '5.5%'], ['17', '百 分 之 壹 拾 柒（十七%）', '17%'],
      ['20', '按回款额的百分之贰拾收取', '20%'], ['10', '百分之一十（百分之十）', '10%'],
      ['100', '回款额的百分之百（百分之一百）', '100%'],
      ['0.01', '回款0.01%', '0.01%'], ['100.00', '100%', '100%']
    ]) {
      const input = { ...contract, riskRate, feeDesc };
      assert.equal((await ctx.validate(input)).json().ok, true);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 200, result.body);
      const { files, recordId } = result.json();
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, files[0].relPath) });
      assert.ok(doc.value.includes('实际回款总额的' + expected));
      assert.doesNotMatch(doc.value, /[%％]{2}/);
      const snapshot = ctx.records().find((record) => record.id === recordId)?.inputsSnapshot;
      assert.equal(snapshot?.feeType, 'pure_risk');
      assert.equal(snapshot?.feeDesc, expected);
    }
    for (const feeDesc of ['回款额的17%', '按实际回款额的百分之十七']) {
      const input = { ...contract, riskRate: undefined, feeDesc };
      assert.equal((await ctx.validate(input)).json().ok, true);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 200, result.body);
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, result.json().files[0].relPath) });
      assert.match(doc.value, /实际回款总额的17%/);
      assert.equal(ctx.records().find((record) => record.id === result.json().recordId)?.inputsSnapshot.feeDesc, feeDesc);
    }
    const freeLetter = { ...base, partyType, riskRate: undefined };
    assert.equal((await ctx.validate(freeLetter)).json().ok, true);
    assert.equal((await ctx.generate(freeLetter)).statusCode, 200);
  }
});

test('刑事阶段预检和生成均拒绝未知、重复和倒序，342 合同与授权期限同序', async () => {
  const ctx = fixture();
  const request = {
    ...letter, caseType: 'criminal', crime: '盗窃罪', cause: undefined, feeAmount: '8000',
    documentKinds: ['criminal_contract', 'criminal_authorization']
  };
  for (const contentVersion of ['342', 'legacy']) {
    for (const stage of ['二审、一审', '一审、一审', '审理中', '再审；申诉']) {
      const input = { ...request, contentVersion, stage };
      const check = await ctx.validate(input);
      assert.equal(check.json().issues[0]?.field, 'stage', check.body);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().fieldPaths[0]?.field, 'stage');
    }
  }
  ctx.untouched();
  const input = { ...request, contentVersion: '342', stage: '一审阶段/二审' };
  assert.equal((await ctx.validate(input)).json().ok, true);
  const result = await ctx.generate(input);
  assert.equal(result.statusCode, 200, result.body);
  const docs: Record<string, string> = {};
  for (const file of result.json().files) {
    docs[file.kind] = (await mammoth.extractRawText({ path: path.join(ctx.rootPath, file.relPath) })).value;
  }
  assert.match(docs.criminal_contract, /③④/);
  assert.match(docs.criminal_authorization, /二审终结/);
});

test('342 顾问期限沿用自然月与天数的两种止日，明确冲突阻断，无法解析列待确认', async () => {
  const ctx = fixture();
  const request = {
    contentVersion: '342', caseType: 'legal_counsel', lawyerIds: [lawyer.id], plaintiff: '合成顾问甲', feeAmount: '8000',
    counselStartDate: '2027-01-01', counselEndDate: '2027-12-31', counselTerm: '壹年'
  };
  for (const patch of [
    { counselTerm: '六个月' }, { counselTerm: '十天' }, { counselEndDate: '2026-12-31' },
    { counselStartDate: '2028-01-31', counselEndDate: '2028-03-01', counselTerm: '一个月' },
    { counselStartDate: '9999-12-01', counselEndDate: '9999-12-31' }
  ]) {
    const input = { ...request, ...patch };
    const check = await ctx.validate(input);
    assert.equal(check.json().issues[0]?.field, 'counselTerm', check.body);
    const result = await ctx.generate(input);
    assert.equal(result.statusCode, 400, result.body);
    assert.match(result.json().message, /顾问期限/);
  }
  ctx.untouched();
  for (const patch of [
    {}, { counselTerm: '约定期间' }, { counselTerm: '十天', counselEndDate: '2027-01-10' },
    { counselTerm: '十天', counselEndDate: '2027-01-11' },
    ...['2028-02-28', '2028-02-29'].map((counselEndDate) => ({ counselStartDate: '2028-01-31', counselEndDate, counselTerm: '一个月' }))
  ]) {
    const input = { ...request, ...patch };
    const check = await ctx.validate(input);
    assert.equal(check.json().ok, true, check.body);
    const result = await ctx.generate(input);
    assert.equal(result.statusCode, 200, result.body);
    const { files, pendingItems, recordId } = result.json();
    assert.equal(pendingItems.some((item: string) => item.includes('人工确认')), input.counselTerm === '约定期间');
    const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, files[0].relPath) });
    const snapshot = ctx.records().find((item) => item.id === recordId)?.inputsSnapshot;
    for (const key of ['counselStartDate', 'counselEndDate', 'counselTerm'] as const) {
      assert.ok(doc.value.includes(input[key]));
      assert.equal(snapshot?.[key], input[key]);
    }
  }
});

test('所函只在案号缺省时回退档案，错误类型不替换，显式和档案全角案号均保留原文', async () => {
  const stored = '（２０２６）粤０３０５民初１２３４号';
  const supplied = '（２０２６）粤０３０５民初００１７号';
  for (const contentVersion of ['legacy', '342']) {
    const ctx = fixture(stored);
    for (const caseNo of [1234, ['错传案号'], null]) {
      const payload = { ...letter, contentVersion, caseNo };
      assert.equal((await ctx.validate(payload)).json().issues[0].field, 'caseNo');
      const result = await ctx.generate(payload);
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().fieldPaths[0].field, 'caseNo');
    }
    ctx.untouched();
    for (const caseNo of [undefined, supplied]) {
      const result = await ctx.generate({ ...letter, contentVersion, caseNo });
      assert.equal(result.statusCode, 200, result.body);
      const { files, recordId } = result.json();
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, files[0].relPath) });
      assert.ok(doc.value.includes(caseNo ?? stored));
      assert.equal(ctx.records().find((row) => row.id === recordId)?.inputsSnapshot.caseNo, caseNo ?? stored);
    }
  }
});

test('两版按整栏核对案号，显式混入说明须更正，模糊档案留空提示且不污染留痕', async () => {
  const valid = '（2026）粤0305民初1234号';
  const invalid = [
    '本案无案号，另案案号为' + valid, '原审案号' + valid + '，本案待填', valid + '______',
    '（2026）粤0305民初占位123号', '（2026）粤0305民初暂缺123号', '（2026）粤0305民初待查123号',
    '（2026）粤0305待填1234号', '（2026）粤0305待 核 实1234号', valid + '附注', valid + valid
  ];
  for (const contentVersion of ['legacy', '342']) {
    const ctx = fixture(valid);
    for (const caseNo of invalid) {
      const payload = { ...letter, contentVersion, caseNo };
      assert.equal((await ctx.validate(payload)).json().issues[0]?.field, 'caseNo');
      const result = await ctx.generate(payload);
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().fieldPaths[0].field, 'caseNo');
      assert.equal(resolveCaseNo(undefined, caseNo), '');
    }
    ctx.untouched();
    for (const stored of [invalid[0], invalid[3], '']) {
      const view = fixture(stored);
      const result = await view.generate({ ...letter, contentVersion });
      assert.equal(result.statusCode, 200, result.body);
      const { files, pendingItems } = result.json();
      assert.equal(pendingItems.some((item: string) => item.includes('案号')), !!stored);
      assert.equal(view.records()[0].inputsSnapshot.caseNo, null);
      const doc = await mammoth.extractRawText({ path: path.join(view.rootPath, files[0].relPath) });
      assert.doesNotMatch(doc.value, /粤0305|待填|另案/);
      assert.match(doc.value, /______/);
    }
    for (const caseNo of ['【２０２６】最高法民申００７号', '2026粤0305执恢23', '〔2026〕 粤 03 刑初 012 号']) {
      const payload = { ...letter, contentVersion, caseNo };
      assert.equal((await ctx.validate(payload)).json().ok, true, caseNo);
      const result = await ctx.generate(payload);
      assert.equal(result.statusCode, 200, result.body);
      const { files, recordId } = result.json();
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, files[0].relPath) });
      assert.ok(doc.value.includes(caseNo), caseNo);
      assert.equal(ctx.records().find((row) => row.id === recordId)?.inputsSnapshot.caseNo, caseNo);
    }
  }
});

test('案号和刑事事实在预检、两版直接出件使用同一门槛，正确本人或非本人均放行', async () => {
  const ctx = fixture();
  const validNo = '（2026）粤0305民初1234号';
  assert.equal(resolveCaseNo(undefined, '临时编号123'), '');
  assert.equal(resolveCaseNo(undefined, validNo), validNo);
  assert.throws(() => resolveCaseNo('临时编号123', validNo), /格式无法识别/);
  const counsel = await ctx.validate({
    contentVersion: '342', caseType: 'legal_counsel', caseNo: '常法不使用案号', lawyerIds: [lawyer.id],
    plaintiff: '合成顾问', counselStartDate: '2026-01-01', counselEndDate: '2026-12-31', counselTerm: '一年', feeAmount: '1000'
  });
  assert.equal(counsel.json().ok, true, counsel.body);
  const criminal = {
    ...letter, caseType: 'criminal', cause: undefined, crime: '盗窃罪', stage: '侦查', clientRelationship: '姐弟',
    documentKinds: ['meeting_letter'], feeType: 'fixed', feeAmount: '1000', feeDesc: '1000元', detention: '合成看守所'
  };
  for (const contentVersion of ['legacy', '342']) {
    const inputs: Array<[object, string]> = [
      [{ ...letter, caseNo: '临时编号123', proceduralTemplateIds: contentVersion === '342' ? ['A8'] : undefined }, 'caseNo'],
      [{ ...criminal, crime: '案件' }, 'crime'],
      [{ ...criminal, crime: '涉嫌案件' }, 'crime'],
      [{ ...criminal, crime: '案件 罪' }, 'crime'],
      [{ ...criminal, crime: '涉嫌 案件　罪' }, 'crime'],
      [{ ...criminal, clientRelationship: '本人' }, 'clientRelationship'],
      [{ ...criminal, defendant: criminal.plaintiff, clientRelationship: '' }, 'clientRelationship']
    ];
    if (contentVersion === '342') inputs.push([{ ...criminal, cause: '涉嫌 罪名' }, 'crime']);
    for (const [payload, field] of inputs) {
      const input = { ...payload, contentVersion };
      const check = await ctx.validate(input);
      assert.equal(check.json().issues[0].field, field, check.body);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().fieldPaths[0].field, field);
    }
  }
  ctx.untouched();
  for (const patch of [{}, { defendant: criminal.plaintiff, clientRelationship: '本人', cause: '涉嫌盗窃罪', crime: undefined }]) {
    const input = { ...criminal, ...patch, contentVersion: '342' };
    const check = await ctx.validate(input);
    assert.equal(check.json().ok, true, check.body);
    const result = await ctx.generate(input);
    assert.equal(result.statusCode, 200, result.body);
    const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, result.json().files[0].relPath) });
    assert.match(doc.value, /盗窃罪/);
  }
  assert.equal(ctx.records().length, 2);
});

test('预检复用案内机关与各版本模板目录，显式空机关不回退，重复合法附加模板只出一件', async () => {
  const ctx = fixture();
  for (const contentVersion of ['legacy', '342']) {
    const input = { ...letter, contentVersion, court: undefined };
    const ok = await ctx.validate(input);
    assert.equal(ok.json().ok, true, ok.body);
    const blank = await ctx.validate({ ...input, court: '' });
    assert.equal(blank.json().issues[0].field, 'court');
    const otherGroup = await ctx.validate({ ...input, documentKinds: ['meeting_letter'], feeAmount: '1000' });
    assert.equal(otherGroup.json().issues[0].field, 'documentKinds');
    const mixed = await ctx.validate({
      ...input, partyType: undefined, plaintiff: undefined, documentKinds: ['legal_rep_certificate'],
      parties: [{ name: '合成人', partyType: 'individual' }, { name: '合成组织', partyType: 'organization' }], feeAmount: '1000'
    });
    assert.equal(mixed.json().ok, true, mixed.body);
  }
  const request = { ...letter, contentVersion: '342', court: undefined, caseNo: '（2026）粤0305民初1234号' };
  const invalid = { ...request, proceduralTemplateIds: ['X999'] };
  assert.equal((await ctx.validate(invalid)).json().issues[0].field, 'proceduralTemplateIds');
  assert.equal((await ctx.generate(invalid)).statusCode, 400);
  ctx.untouched();
  const input = { ...request, proceduralTemplateIds: ['A8', 'A8'] };
  assert.equal((await ctx.validate(input)).json().ok, true);
  const result = await ctx.generate(input);
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().files.length, 2);
  const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, result.json().files[0].relPath) });
  assert.ok(doc.value.includes(letter.court));
  assert.deepEqual(ctx.records()[0].inputsSnapshot.proceduralTemplateIds, ['A8']);
});

test('342 附加程序性文书按实选汇总办案机关，混选草稿只提示一次，档案和显式机关均可用', async () => {
  const ctx = fixture();
  const base = { ...letter, contentVersion: '342', court: '', documentKinds: ['client_checklist'], feeAmount: '1000' };
  const attachment = { proceduralTemplateIds: ['A1'] };
  const organization = {
    plaintiff: '合成组织', partyType: 'organization', documentKinds: ['legal_rep_certificate'],
    parties: [{ name: '合成组织', partyType: 'organization', creditCode: 'TEST-ORG', legalRep: '合成代表', legalRepPosition: '合成主管' }],
    proceduralTemplateIds: ['B1', 'D1']
  };
  for (const [patch, court, courtUses] of [
    [{}, null, 0], [attachment, null, 1], [organization, null, 2],
    [{ ...attachment, documentKinds: ['client_checklist', 'law_firm_letter'] }, null, 2],
    [{ ...attachment, court: undefined }, letter.court, 1],
    [{ ...attachment, court: '合成另案法院' }, '合成另案法院', 1]
  ] as const) {
    const input = { ...base, ...patch };
    assert.equal((await ctx.validate(input)).json().ok, true);
    const result = await ctx.generate(input);
    assert.equal(result.statusCode, 200, result.body);
    const { files, pendingItems, recordId } = result.json();
    assert.equal(ctx.records().find((record) => record.id === recordId)?.inputsSnapshot.court, court);
    const courtFiles = files.filter(({ kind }: { kind: string }) => kind === 'law_firm_letter' || kind === 'procedural');
    assert.equal(courtFiles.length, courtUses);
    for (const file of courtFiles) {
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, file.relPath) });
      assert.ok(doc.value.includes(court ?? '______人民法院'));
    }
    if (!court && courtUses) {
      assert.equal(pendingItems.length, 1);
      assert.match(pendingItems[0], /办案机关.*附加程序性文书/);
      assert.equal(pendingItems[0].includes('律师事务所函'), input.documentKinds.includes('law_firm_letter'));
    } else {
      assert.deepEqual(pendingItems, []);
    }
  }
});

test('M5-27 旧案经明确登记、独立子案均能预检出件，父案不可借用子案目录', async () => {
  const { registerExistingCaseFolder } = await import('../caseManager.js');
  const { saveCaseRow } = await import('../db.js');
  const parent = createNewCase({ caseName: '合成委托父案' });
  const child = createNewCase({ caseName: '合成委托子案', parentDir: parent.rootPath });
  const old = { caseId: 'case_acd50001', rootPath: fs.mkdtempSync(path.join(tmp, 'old-')) };
  saveCaseRow({ ...parent.profile, caseId: old.caseId }, old.rootPath, true);
  const send = (id: string, action: string, data = {}) => app.inject({
    method: 'POST', url: '/api/cases/' + id + '/retainer/' + action,
    payload: { ...letter, ...data }
  });
  for (const action of ['validate', 'generate']) {
    assert.equal((await send(old.caseId, action)).statusCode, 409);
    assert.equal((await send(parent.profile.caseId, action, { targetDir: child.rootPath })).statusCode, 409);
  }
  assert.deepEqual(fs.readdirSync(old.rootPath), []);
  assert.deepEqual(listDocuments(parent.profile.caseId), []);
  registerExistingCaseFolder({
    rootPath: old.rootPath, caseName: '合成委托旧案', businessCategory: 'civil', manualOverride: true
  }, { watch: false });
  for (const { caseId, rootPath } of [old, { caseId: child.profile.caseId, rootPath: child.rootPath }]) {
    for (const contentVersion of ['legacy', '342']) {
      const check = (await send(caseId, 'validate', { contentVersion, includeIntakeProfile: true })).json();
      assert.equal(check.ok, true);
      const { expectedDirectory, expectedTarget } = check.target;
      assert.ok(expectedDirectory && expectedTarget);
      const generated = await send(caseId, 'generate', {
        contentVersion, expectedDirectory, expectedTarget, expectedProfile: check.intakeProfile
      });
      assert.equal(generated.statusCode, 200, generated.body);
      const file = generated.json().files[0];
      const { value } = await mammoth.extractRawText({ path: path.join(rootPath, file.relPath) });
      assert.match(value, /合成丙/);
    }
    assert.equal(listDocuments(caseId).length, 2);
    assert.equal(listTemplateGenerationRecords(caseId, rootPath).length, 2);
  }
});

test('M5-40 仅传全风险旧描述时，预检先完整解析再给出写档条件', async () => {
  for (const [partyType, kind] of [['individual', 'civil_contract'], ['organization', 'civil_contract_org']]) {
    const ctx = fixture();
    const base = { ...letter, contentVersion: '342', partyType, feeType: 'pure-risk', court: '拟改法院', documentKinds: [kind] };
    for (const patch of [
      { feeDesc: '回款百分之五.五' }, { feeDesc: '回款.5%' }, { feeDesc: '（17）%' },
      { feeDesc: '前期一万元加回款5%' }, { feeDesc: '回款100.1%' }, { feeDesc: '回款0%' },
      { feeDesc: '回款5%', upfrontFee: '1000' }, { feeDesc: '回款5%', feeAmount: '1000' },
      { feeDesc: 5 }, { feeDesc: '回款.5%', documentKinds: ['law_firm_letter'] }
    ]) {
      const input = { ...base, ...patch };
      const check = (await ctx.validate({ ...input, includeIntakeProfile: true })).json();
      assert.equal(check.ok, false, JSON.stringify(patch));
      assert.equal(check.target, undefined);
      assert.equal(check.intakeProfile, undefined);
      const expectedField = 'upfrontFee' in patch ? 'upfrontFee' : 'feeAmount' in patch ? 'feeAmount' : 'feeDesc';
      assert.equal(check.issues[0].field, expectedField);
      const failed = await ctx.generate(input);
      assert.equal(failed.statusCode, 400, failed.body);
      assert.equal(failed.json().fieldPaths[0].field, expectedField);
      assert.equal(failed.json().message, check.issues[0].message);
    }
    ctx.untouched();
    for (const feeDesc of ['按回款0.5％', '纯风险：回款额的百分之五']) {
      const input = { ...base, feeDesc };
      const check = (await ctx.validate({ ...input, includeIntakeProfile: true })).json();
      assert.equal(check.ok, true);
      assert.equal(check.intakeProfile.court, letter.court);
      const generated = await ctx.generate({ ...input, ...check.target, expectedProfile: check.intakeProfile });
      assert.equal(generated.statusCode, 200, generated.body);
      const { files, recordId } = generated.json();
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, files[0].relPath) });
      assert.ok(doc.value.includes('实际回款总额的' + (feeDesc.includes('0.5') ? '0.5%' : '5%')));
      assert.equal(ctx.records().find((record) => record.id === recordId)?.inputsSnapshot.feeDesc, feeDesc);
    }
  }
});

test('M5-40 全风险不得截取区间上界或忽略另列的比例，保留等值和不相关的数字区间', async () => {
  for (const [partyType, kind] of [['individual', 'civil_contract'], ['organization', 'civil_contract_org']]) {
    const ctx = fixture();
    const req = { ...letter, contentVersion: '342', partyType, documentKinds: [kind], feeType: 'pure-risk', riskRate: '5' };
    for (const feeDesc of ['回款3至5%', '回款3～5％', '按回款额的3—5%', '回款的四到五%', '（叁）至（伍）％',
      '3至百分之五', '百分之伍至（柒）', '按回款金额的3——5%计算', '按回款额的百分之五——七收取',
      '按回款额的3至最高5%收取', '3至最高可达5%', '回款额的3至最高不得超过5%',
      '2026-01-01至2026-03-31回款均按3至5个百分点计取', '按5%至（2026-03-31止）七收取',
      '2026-01-01至2026-03-31按5%收取，余款按6%', '2026-02-29至2026-03-31按5%计取',
      '2026-01-01至2026-03-31按回款5%至', '2026/1/1至2026/3/31回款3「含」至5%',
      '前1至3个月回款按3至5%计取', '到账后1至3个工作日内按回款3「下限」到5%支付',
      '第一至第三季度回款按百分之五（含）至七收取', '前1～3个月回款按百分之十七',
      '3至（含第2期）最高5%', '第1至（第3个工作日，含）按回款的（3，下限）至5%',
      '按回款3至按约定的5%', '回款3至第2档5%',
      '按回款额的3至5个百分点计取，另按5%收取', '按回款额的3至5个百分点计取',
      '按回款额的3至5个基点计取，另按5%收取', '第1批按回款额3至5个百分点计收，第2批按回款额5%计收',
      '回款5个百分点至七收取', '首笔叁至伍个百分点；后续5%', '按回款额的１７個百分點',
      '按回款5个基点计收', '按回款300至500个基点。后续5%', '先收500个基点；另按5个基点',
      '按回款额的1,5个百分点', '回款（3，含本数）至（5）个百分点', '首笔按5%，次笔按7个点',
      '回款第1至3个结算周期统一15%', '回款第1至3个结算周期统一3至5%', '按回款一5%收取',
      '回款第1至3批均以3至5%计收', '回款第1至3批的费率均为3至5%',
      '回款第1至3批计取5%，第4批计取百分之柒', '前1至3份调解协议各支付３（含）至５％',
      '按回款3至第2档最高按5%计收', '按回款3至第2档暂定为5%', '按回款3至第2档届时可达5%',
      '按回款3至（第2档）最高按5%计收', '回款3至5个百分点后按5%计费', '回款3至5个基点后按5%计费',
      '按回款（一百，含）至5%', '按回款（壹佰，下限）至5%',
      '按回款（3，附注）至「第2档」最高5%收取', '按3至第2档最高5%收取',
      '按回款（3，含本数）至5%收取', '按回款（3，下限）至5%收取', '按回款（３．５，含起点）至５％收取',
      '按回款「三、含本数」至百分之伍', '按回款（下限，3）至5%', '按回款〔下限3〕到5%',
      '按回款（3含本数）至5%', '按回款【3，下限（第2档）】至5%', '按回款（百分之伍，含本数）至七',
      '按回款5%至（7，上限）', '回款（3，下限）至「第2档」5%', '第1至3期回款<50,000元，按回款（3，含）至5%收取',
      '按回款（3，下限）至（2，注）5%',
      '按回款的3「含本数」至5%收取', '按回款的3〈含本数〉至5%收取', '按回款的百分之五「含本数」至七收取',
      '按实际回款的２．５『含起点』至５％收取', '按回款的3“第2档（含）”至5%收取', '按百分之五《暂定》—最高七收取',
      '按（3）「下限【本数】」〈底价〉至5%收取', '按回款3〈含本数至5%收取', '按回款百分之伍「含本数至七收取',
      '按5%（另按3「含」到5%）', '按回款3至「第2档」5%收取', '按5%〔含税〕至',
      '按百分之五「含」至另议', '按3‘含’〜百分之五', '按回款的3<下限>至5%',
      '按回款3<含本数至5%', '按3「第2期」至5%', '按百分之五（第2期）至七收取',
      '按回款的3『注』–５％', '按回款5%「另按17%」', '按回款的3「含」至',
      '按回款3（含本数）至5%收取', '按回款的百分之五（不含本数）至七收取', '按回款的3（最低）—5%计',
      '按（叁）【含税，依附件（一）】（下限）至（伍）％收取', '按百分之五〔双方另议〕至最高七收取',
      '按5%（含税，另付17%）收取', '按回款3（含第2笔）至5%', '按百分之（伍）（不含首笔）至柒收取',
      '按3至双方约定的5%收取', '按百分之伍——最高可达柒收取', '3（不含）至最高5%', '最低（叁）至上限为（伍）％', '百分之伍到最高不超过百分之七',
      '回款 5％ —— 封顶七', '按回款额的（３）～至多百分之伍', '回款5%另计千分之二', '回款5％加2‰', '另按万分之三，回款5%', '按回款-5%收取']) {
      const input = { ...req, feeDesc };
      const check = (await ctx.validate({ ...input, includeIntakeProfile: true })).json();
      assert.equal(check.ok, false, feeDesc);
      assert.equal(check.issues[0].field, 'feeDesc');
      assert.equal(check.intakeProfile, undefined);
      assert.equal(check.target, undefined);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().fieldPaths[0].field, 'feeDesc');
      assert.equal(result.json().message, check.issues[0].message);
    }
    for (const kind of ['law_firm_letter', 'client_checklist']) {
      const input = { ...req, documentKinds: [kind], feeDesc: '按3至5%收费' };
      assert.equal((await ctx.validate(input)).json().issues[0].field, 'feeDesc');
      assert.equal((await ctx.generate(input)).statusCode, 400);
    }
    ctx.untouched();
    for (const feeDesc of ['回款第1至3期按5%收费', '按回款额的5％收取（共3至5期）', '回款按5%到账后3日内收取',
      '首笔5%（含税），后续回款5%（含税）', '回款1至3万元部分计5%，余款亦为5%', '第一至第三期按5%收取，第四至第六期按百分之五收取',
      '2026-03-31当日回款按5%计取', '2026/03/31当日回款按5%计取',
      '2026-01-01至2026-03-31回款均按5个百分点计取', '2026-01-01至2026-03-31回款均按5%计取',
      '2026年1月1日至2026年3月31日回款均按5%计取', '2024/2/29～2024/3/1回款按500个基点计取',
      '2026.1.1至2026.3.31前1至3批均按百分之五', '（２０２６－０１－０１至２０２６－０３－３１）按５％收取',
      '前1至3个月回款按5%计取', '到账后1至3个工作日内按回款5%支付',
      '首1至3个自然月每笔回款按5%计', '第1至第3个交易日按5%计费',
      '到账后1到3工作日内按回款5%支付', '前一至三个季度按百分之伍计取',
      '第1至3批回款按5%收取', '1至3宗案件各按回款5%计取',
      '前1至3批均以5%计取，后续按5%收取', '前1至3批均以5个百分点计取，后续按5%收取',
      '首期500基点；次期5个百分点', '按回款（伍佰）個基點计取', '按回款伍个百分点（5%）',
      '回款在2万至4万元之间按5个百分点计取', '按回款额的五个点收取',
      '回款第1至3个结算周期统一5%', '回款第1至3批统一（５）％', '回款第1至3批均以5%计收', '回款第1至3批的费率均为5%',
      '第1至（第3批，含当批）的费率为百分之五', '第一至第三宗委托均为百分之伍',
      '前1至3份调解协议每份5%', '前1至3件的费率同为5%', '第1至3个项目依5%结算',
      '第1至3份合同的回款按5%计取', '前1至（3个月，含）按回款5%计取',
      '第1至（第3个工作日，按5%）', '回款1至3个结算周期按5%收费',
      '回款1至3阶段，每阶段按5%支付', '到账后１至３個工作日內按回款５％支付',
      '按回款（一百元，含）至（三百元，含）按5%',
      '回款1至50,000元按5%', '第1至（第3期，按5%）', '回款1至（3万元，按5%收取）',
      '第1至3期回款<50,000元按5%，余款按5%', '回款1至（3万元，含本数）按5%', '第1至（第3期，含当期）按5%',
      '第1至3期回款<5万按5%，余款按5%', '第1至3期回款>1,500,000.25元按5%', '回款（1万元，含起点）至（3万元，含本数）按5%',
      '第1至（第三期、含当期）按5%', '第1至3期回款＜５０，０００元按５％', '第1至（第3，含当期）期按5%',
      '第1至3期回款<5万元按5%，余款按5%', '回款>3万元的首笔按5%，第1至3期相同',
      '回款1至（3万元）按5%', '第1至（第3期）按5%',
      '按5%「含税（详见第2条）」收取', '按回款的5%〈含税〉到账后3日内支付', '按5%『共3至5期』计收',
      '第1至（3）期按5%「单笔另注」收取', '回款1至3万元部分计5%〈含税〉，余款亦为百分之五', '按百分之五「即５％」收取',
      '第1至（3）期按5%计', '按5%到款后3日内支付', '5%（按3至5期回款计）',
      '按回款的（５）％，即百分之伍。', '回款5%，次笔（5）%']) {
      const input = { ...req, feeDesc };
      assert.equal((await ctx.validate(input)).json().ok, true, feeDesc);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 200, result.body);
      const { files, recordId } = result.json();
      const doc = await mammoth.extractRawText({ path: path.join(ctx.rootPath, files[0].relPath) });
      assert.match(doc.value, /实际回款总额的5%/);
      assert.equal(ctx.records().find((row) => row.id === recordId)?.inputsSnapshot.feeDesc, '5%');
    }
  }
});
