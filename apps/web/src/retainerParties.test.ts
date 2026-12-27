import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterLawyerCreated, changedLawyerFields } from './components/LawyerRosterPanel';
import { confirmedIntakeProfilePatch, intakeDocumentError, intakePartyText, parseIntakePartyNames, planIntakeProfileSync, resolveSelectedLawyerIds, retainerSelectionMatches, selectedRetainerLawyers, type IntakeProfile } from './intake';
import {
  RETAINER_PARTY_LIMIT, buildRetainerParties, composeRetainerPartyFields, createPartyDraft,
  criminalClientFieldsFromParties, isBlankPartyDraft, partyDraftNames, partyDraftsFromNames,
  partyNamesMismatchError, retainerPartyPlaintiff, retainerPartyType, usableCaseNo,
  validateRetainerPartyDrafts
} from './retainerParties';

const individual = (id: string, patch: Parameters<typeof createPartyDraft>[1] = {}) =>
  createPartyDraft(id, { partyType: 'individual', ...patch });
const organization = (id: string, patch: Parameters<typeof createPartyDraft>[1] = {}) =>
  createPartyDraft(id, { partyType: 'organization', ...patch });

test('出件前按案件字段核对，仅写本次变动的值并保留当事人最新身份', () => {
  const base: IntakeProfile = {
    businessCategory: 'civil', stage: '一审', causeOfAction: '合成纠纷', caseNumber: '案号甲',
    court: '甲法院', attorney: '甲律师，乙律师', ourParties: [{ name: '甲', aliases: [] }], opponentParties: [{ name: '乙', aliases: [] }]
  };
  const form = { court: '甲法院', attorney: '甲律师、乙律师', ourPartyName: '甲', oppPartyName: '乙' };
  const updatedParty = { name: '甲', aliases: ['甲曾用名'], roleLabel: '申请人' };
  const latest = { ...base, ourParties: [updatedParty], notes: '另窗备注', updatedAt: '稍后' };
  const plan = (current: IntakeProfile, edit = {}) => planIntakeProfileSync(base, current, { ...form, ...edit });
  assert.deepEqual(plan(latest), { conflicts: [], patch: {} });
  assert.deepEqual(plan(latest, { court: '乙法院' }), { conflicts: [], patch: { court: '乙法院' } });
  assert.deepEqual(plan({ ...latest, court: '乙法院' }, { court: '乙法院' }), { conflicts: [], patch: {} });
  assert.deepEqual(plan(latest, { ourPartyName: '甲；丙' }).patch, { ourParties: [updatedParty, { name: '丙', aliases: [] }] });
  assert.deepEqual(plan(latest, { ourPartyName: '改名' }), { conflicts: ['委托方'], patch: {} });
  assert.deepEqual(plan({ ...base, opponentParties: [{ name: '乙', aliases: [], roleLabel: '答辩人' }] },
    { court: '新法院', oppPartyName: '新对方' }), { conflicts: ['对方当事人'], patch: {} });
  assert.deepEqual(plan({ ...base, attorney: '' }, { attorney: '' }), { conflicts: [], patch: {} });
  for (const change of [
    { court: '丙法院' }, { attorney: '丙律师' }, { businessCategory: 'criminal' as const },
    { ourParties: [] }, { opponentParties: [...base.opponentParties, updatedParty] },
    { caseNumber: '' }, { stage: '二审' }, { causeOfAction: '其他纠纷' }
  ]) {
    const result = plan({ ...base, ...change }, { court: '乙法院' });
    assert.equal(result.conflicts.length, 1);
    assert.deepEqual(result.patch, {});
  }
});

test('晚到回执仅确认同案本次已存字段，新草稿可重试，另窗改动仍提示冲突', () => {
  const base = {
    caseId: '同案', businessCategory: 'civil' as const, stage: '一审', causeOfAction: '合成纠纷', caseNumber: '',
    court: '甲法院', attorney: '甲律师', ourParties: [{ name: '甲', aliases: [] }], opponentParties: [{ name: '乙', aliases: [] }]
  };
  const first = { name: '首次名', aliases: ['曾用名'], roleLabel: '委托人' };
  const sent = { ourParties: [first], opponentParties: [], court: '乙法院', attorney: '乙律师' };
  const saved = { ...base, ...sent };
  assert.deepEqual(confirmedIntakeProfilePatch(base.caseId, sent, { ...saved, caseId: '另一案' }), {});
  assert.deepEqual(confirmedIntakeProfilePatch(base.caseId, sent, {
    ...saved, attorney: '外部律师', ourParties: [{ ...first, roleLabel: '新身份' }]
  }), { court: '乙法院', opponentParties: [] });
  const confirmed = confirmedIntakeProfilePatch(base.caseId, sent, { ...saved, stage: '二审' });
  assert.deepEqual(confirmed, sent);
  const updated = { ...base, ...confirmed };
  const form = { ourPartyName: '再次名', oppPartyName: '', court: '乙法院', attorney: '乙律师' };
  assert.deepEqual(planIntakeProfileSync(updated, saved, form), {
    conflicts: [], patch: { ourParties: [{ name: '再次名', aliases: [] }] }
  });
  assert.deepEqual(planIntakeProfileSync(updated, { ...saved, stage: '二审' }, form), { conflicts: ['阶段'], patch: {} });
  assert.deepEqual(planIntakeProfileSync(updated, { ...saved, ourParties: [{ name: '外部名', aliases: [] }] }, form),
    { conflicts: ['委托方'], patch: {} });
});

test('未编辑的展示名单按原行核对，机构标点不拆行，同文不同分组仍提示冲突', () => {
  const first = { name: '合成甲，乙（设计、施工）公司', aliases: ['原简称'], roleLabel: '承包方' };
  const second = { name: '合成丙,公司', aliases: [], roleLabel: '申请人' };
  const opponent = { name: '合成商行；分店', aliases: ['分店别名'], roleLabel: '被申请人' };
  const base: IntakeProfile = {
    businessCategory: 'civil', stage: '一审', causeOfAction: '合成纠纷', caseNumber: '', court: '甲法院', attorney: '',
    ourParties: [first, second], opponentParties: [opponent]
  };
  const form = { court: '甲法院', attorney: '', ourPartyName: intakePartyText(base.ourParties), oppPartyName: opponent.name };
  assert.deepEqual(parseIntakePartyNames(form.ourPartyName, base.ourParties), [first.name, second.name]);
  const latest = { ...base, ourParties: [{ ...first, aliases: ['新简称'] }, second] };
  assert.deepEqual(planIntakeProfileSync(base, latest, form), { conflicts: [], patch: {} });
  assert.deepEqual(planIntakeProfileSync(base, latest, { ...form, court: '乙法院' }), { conflicts: [], patch: { court: '乙法院' } });
  const regrouped = form.ourPartyName.split('、').map((name) => ({ name, aliases: [] }));
  assert.deepEqual(planIntakeProfileSync(base, { ...latest, ourParties: regrouped }, form), { conflicts: ['委托方'], patch: {} });
  assert.deepEqual(planIntakeProfileSync(base, latest, { ...form, ourPartyName: second.name + '；合成丁' }), {
    conflicts: ['委托方'], patch: {}
  });
  assert.deepEqual(planIntakeProfileSync(base, base, { ...form, ourPartyName: second.name + '；合成丁' }), {
    conflicts: [], patch: { ourParties: [second, { name: '合成丁', aliases: [] }] }
  });
});

test('向导写档前按名单拆分校验必填人数，刑事只允许一名签约方', () => {
  const form = {
    category: 'civil' as const, clientNames: '甲；乙', opponentNames: '丙、丁', causeOfAction: '合成纠纷',
    stage: '一审', partyType: 'individual' as const, lawyerCount: 1, counselStart: '', counselEnd: '', counselTerm: ''
  };
  assert.equal(intakeDocumentError(form), '');
  assert.match(intakeDocumentError({ ...form, clientNames: '； 、;\n' }), /委托方/);
  assert.match(intakeDocumentError({ ...form, opponentNames: '；' }), /对方/);
  const criminal = { ...form, category: 'criminal' as const, causeOfAction: '盗窃罪' };
  assert.match(intakeDocumentError(criminal), /一人/);
  assert.equal(intakeDocumentError({ ...criminal, clientNames: '甲' }), '');
});

test('未填明细时保持旧行为：不产生 parties、不报错', () => {
  assert.equal(isBlankPartyDraft(createPartyDraft('a')), true);
  assert.equal(isBlankPartyDraft(createPartyDraft('b', { name: '  ' })), true);
  assert.deepEqual(validateRetainerPartyDrafts([createPartyDraft('a'), createPartyDraft('b')]), []);
  const result = buildRetainerParties([]);
  assert.deepEqual(result, { parties: [], errors: [], names: [] });
  // 空白行被忽略后同样视为未填明细
  assert.deepEqual(buildRetainerParties([createPartyDraft('a')]).parties, []);
});

test('两名当事人逐人结构化，混合主体字段与 RetainerPartyFact 一致', () => {
  const drafts = [
    individual('p1', {
      name: '张三', idNo: '440301199001011234', relationship: '本人'
    }),
    organization('p2', {
      name: '深圳市云帆科技有限公司', creditCode: '91440300MA5F1234XK',
      legalRep: '李四', legalRepPosition: '董事长', relationship: '同一事故受害人'
    })
  ];
  assert.deepEqual(validateRetainerPartyDrafts(drafts), []);
  const { parties, errors, names } = buildRetainerParties(drafts);
  assert.deepEqual(errors, []);
  assert.deepEqual(parties, [
    { name: '张三', partyType: 'individual', idNo: '440301199001011234', creditCode: undefined, legalRep: undefined, legalRepPosition: undefined, relationship: '本人' },
    { name: '深圳市云帆科技有限公司', partyType: 'organization', creditCode: '91440300MA5F1234XK', legalRep: '李四', legalRepPosition: '董事长', idNo: undefined, relationship: '同一事故受害人' }
  ]);
  assert.deepEqual(names, ['张三', '深圳市云帆科技有限公司']);
  assert.equal(retainerPartyType(parties), 'organization');
  assert.equal(retainerPartyPlaintiff(parties), '张三、深圳市云帆科技有限公司');
});

test('全部个人时主体类型为 individual，空凭证不伪造默认值', () => {
  const { parties } = buildRetainerParties([individual('p1', { name: '王五' }), individual('p2', { name: '赵六' })]);
  assert.equal(parties.length, 2);
  assert.equal(retainerPartyType(parties), 'individual');
  assert.equal(parties[0].idNo, undefined);
  assert.equal(parties[0].legalRep, undefined);
  assert.deepEqual(Object.keys(parties[0]).filter((key) => parties[0][key as keyof typeof parties[0]] !== undefined).sort(), ['name', 'partyType']);
});

test('姓名含分隔符时报明确错误，并阻断提交', () => {
  for (const name of ['张三、李四', '张三,李四', '张三；李四', '张三/李四', '张三|李四', '张三\n李四', '张三\r\n李四']) {
    const errors = validateRetainerPartyDrafts([individual('p1', { name })]);
    assert.equal(errors.length, 1, name);
    assert.match(errors[0], /分隔符/);
    assert.match(errors[0], /第 1 位/);
    const result = buildRetainerParties([individual('p1', { name })]);
    assert.deepEqual(result.parties, []);
    assert.deepEqual(result.names, []);
  }
  // 组织名称同样不允许分隔符
  assert.match(validateRetainerPartyDrafts([organization('p2', { name: '甲公司、乙公司', creditCode: 'X1', legalRep: '李四' })])[0], /分隔符/);
});

test('M5-28、29 新增与恢复组织均按括注外分列，真多人和占位不能塞入同一行', () => {
  for (const name of ['合成甲（设备、材料）有限公司', '甲(设计〔设备、材料〕，施工)公司', 'Example Co., Ltd.']) {
    assert.deepEqual(parseIntakePartyNames(name + '、合成乙'), [name, '合成乙']);
    assert.deepEqual(validateRetainerPartyDrafts([organization('p1', { name, creditCode: 'X', legalRep: '合成丙' })]), []);
  }
  for (const name of ['甲，待填', '甲公司,乙公司', '甲（设备、材料）有限公司、乙公司']) {
    assert.ok(validateRetainerPartyDrafts([organization('p2', { name, creditCode: 'X', legalRep: '合成丙' })]).length);
  }
});

test('重复姓名报错并指出重复位置', () => {
  const errors = validateRetainerPartyDrafts([
    individual('p1', { name: '张三' }), individual('p2', { name: '张三' })
  ]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /重复/);
  assert.match(errors[0], /第 1 位/);
  assert.match(errors[0], /第 2 位/);
  assert.deepEqual(buildRetainerParties([individual('p1', { name: '张三' }), individual('p2', { name: '张三' })]).parties, []);
});

test('组织缺统一社会信用代码与法定代表人均逐条提示', () => {
  const errors = validateRetainerPartyDrafts([organization('p1', { name: '云帆公司' })]);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /统一社会信用代码/);
  assert.match(errors[1], /法定代表人/);
  // 只补一项仍缺另一项
  const half = validateRetainerPartyDrafts([organization('p1', { name: '云帆公司', creditCode: '91440300MA5F1234XK' })]);
  assert.equal(half.length, 1);
  assert.match(half[0], /法定代表人/);
  assert.deepEqual(buildRetainerParties([organization('p1', { name: '云帆公司' })]).errors.length, 2);
});

test('未选主体类型、缺姓名或只选类型都报错，不静默丢弃', () => {
  const noType = validateRetainerPartyDrafts([createPartyDraft('p1', { name: '张三' })]);
  assert.equal(noType.length, 1);
  assert.match(noType[0], /主体类型/);
  const onlyType = validateRetainerPartyDrafts([createPartyDraft('p1', { partyType: 'organization' })]);
  assert.match(onlyType[0], /缺少姓名/);
});

test('超过人数上限或字段超长、证件含空白时给出提示', () => {
  const many = Array.from({ length: RETAINER_PARTY_LIMIT + 1 }, (_, index) => individual(`p${index}`, { name: `当事人${index}` }));
  const limitErrors = validateRetainerPartyDrafts(many);
  assert.equal(limitErrors.length, 1);
  assert.match(limitErrors[0], new RegExp(`最多 ${RETAINER_PARTY_LIMIT} 位`));

  assert.match(validateRetainerPartyDrafts([individual('p1', { name: '张'.repeat(61) })])[0], /超过 60 个字符/);
  assert.match(validateRetainerPartyDrafts([individual('p1', { name: '张三', idNo: '4403 0119 9001 011234' })])[0], /空格或换行/);
  assert.match(validateRetainerPartyDrafts([individual('p1', { name: '张三', relationship: '父'.repeat(61) })])[0], /与委托人关系超过/);
});

test('委托方名单与明细不一致时提示，一致或不填明细时不提示', () => {
  const parties = buildRetainerParties([individual('p1', { name: '张三' }), individual('p2', { name: '李四' })]).parties;
  assert.equal(partyNamesMismatchError(['张三', '李四'], ['张三', '李四']), '');
  assert.equal(partyNamesMismatchError([], []), '');
  const mismatch = partyNamesMismatchError(['张三'], ['张三', '李四']);
  assert.match(mismatch, /不一致/);
  assert.match(mismatch, /张三、李四/);
  assert.match(partyNamesMismatchError(['李四', '张三'], parties.map((party) => party.name)), /顺序|不一致/);
});

test('按委托方名单预填时只带姓名、主体类型留空，供律师逐人明确选择', () => {
  const drafts = partyDraftsFromNames([' 张三 ', '李四'], (index) => `id-${index}`);
  assert.deepEqual(drafts.map((draft) => draft.name), ['张三', '李四']);
  assert.deepEqual(drafts.map((draft) => draft.partyType), ['', '']);
  assert.deepEqual(drafts.map((draft) => draft.id), ['id-0', 'id-1']);
  assert.deepEqual(partyDraftNames(drafts), ['张三', '李四']);
  // 预填后仍未选类型，必须提示而不是默认个人
  assert.match(validateRetainerPartyDrafts(drafts)[0], /主体类型/);
  // 空白行与空姓名不进入同步名单
  assert.deepEqual(partyDraftNames([createPartyDraft('a'), createPartyDraft('b', { partyType: 'individual' })]), []);
});

test('民事生成请求：有明细时带 caseNo 与 parties，委托方按逐人姓名合并', () => {
  const composed = composeRetainerPartyFields({
    caseType: 'civil',
    drafts: [
      individual('p1', { name: '张三', idNo: '440301199001011234', relationship: '本人' }),
      organization('p2', { name: '云帆公司', creditCode: '91440300MA5F1234XK', legalRep: '李四', legalRepPosition: '董事长' })
    ],
    declaredClientNames: ['张三', '云帆公司'],
    declaredPartyType: '',
    caseNumber: '（2026）粤0305民初1234号'
  });
  assert.deepEqual(composed.errors, []);
  assert.equal(composed.plaintiff, '张三、云帆公司');
  assert.equal(composed.partyType, 'organization');
  assert.equal(composed.caseNo, '（2026）粤0305民初1234号');
  assert.deepEqual(composed.parties?.map((party) => [party.name, party.partyType]), [['张三', 'individual'], ['云帆公司', 'organization']]);
  // 刑事补位字段在民事请求里不得出现
  assert.equal(composed.clientIdNo, undefined);
  assert.equal(composed.clientRelationship, undefined);
});

test('民事生成请求：未填明细时回退旧字段（不传 parties），案号照常提交', () => {
  const composed = composeRetainerPartyFields({
    caseType: 'civil', drafts: [createPartyDraft('blank')],
    declaredClientNames: ['张三'], declaredPartyType: 'individual', caseNumber: '（2026）粤0305民初1号'
  });
  assert.deepEqual(composed.errors, []);
  assert.equal(composed.parties, undefined);
  assert.equal(composed.plaintiff, '', '未填明细时由调用方沿用旧 plaintiff 文本');
  assert.equal(composed.partyType, 'individual');
  assert.equal(composed.caseNo, '（2026）粤0305民初1号');
  // 无案号时不提交空串
  assert.equal(composeRetainerPartyFields({
    caseType: 'civil', drafts: [], declaredClientNames: ['张三'], declaredPartyType: 'individual', caseNumber: '  '
  }).caseNo, undefined);
});

test('名单不一致或明细非法时返回 errors 阻断生成', () => {
  const mismatch = composeRetainerPartyFields({
    caseType: 'civil',
    drafts: [individual('p1', { name: '张三' }), individual('p2', { name: '李四' })],
    declaredClientNames: ['张三'], declaredPartyType: '', caseNumber: ''
  });
  assert.equal(mismatch.errors.length, 1);
  assert.match(mismatch.errors[0], /不一致/);
  assert.match(mismatch.errors[0], /张三、李四/);

  const invalid = composeRetainerPartyFields({
    caseType: 'civil', drafts: [individual('p1', { name: '张三、李四' })],
    declaredClientNames: ['张三、李四'], declaredPartyType: '', caseNumber: ''
  });
  assert.match(invalid.errors[0], /分隔符/);
  assert.equal(invalid.parties, undefined);
  assert.equal(invalid.plaintiff, '');
});

test('案号占位或明显不是案号时不显式提交，保持服务端旧回退', () => {
  assert.equal(usableCaseNo('（2026）粤0305民初1234号'), '（2026）粤0305民初1234号');
  assert.equal(usableCaseNo('  （2026）粤03刑初1号 '), '（2026）粤03刑初1号');
  assert.equal(usableCaseNo('（２０２６）粤０３０５民初００１７号'), '（２０２６）粤０３０５民初００１７号');
  for (const value of ['【２０２６】最高法民申００７号', '2026粤0305执恢23', '〔2026〕 粤 03 刑初 012 号']) {
    assert.equal(usableCaseNo(value), value);
  }
  const valid = '（2026）粤0305民初1234号';
  for (const value of [
    '', '   ', '待核实', '无', '______', '一审', '临时编号123', '民初'.repeat(50),
    '本案无案号，另案案号为' + valid, '原审案号' + valid + '，本案待填', valid + '______',
    '（2026）粤0305民初占位123号', '（2026）粤0305民初暂缺123号', '（2026）粤0305民初待查123号',
    '（2026）粤0305待填1234号', '（2026）粤0305待 核 实1234号', valid + '附注', valid + valid
  ]) {
    assert.equal(usableCaseNo(value), '', value);
  }
  assert.equal(composeRetainerPartyFields({
    caseType: 'civil', drafts: [], declaredClientNames: ['张三'], declaredPartyType: 'individual', caseNumber: '待核实'
  }).caseNo, undefined);
});

test('刑事与常年顾问不提交 parties；刑事按明细补位且旧字段优先', () => {
  const drafts = [individual('p1', { name: '张三', idNo: '440301199001011234', relationship: '父子' })];
  const criminal = composeRetainerPartyFields({
    caseType: 'criminal', drafts, declaredClientNames: ['张三'], declaredPartyType: '', caseNumber: '（2026）粤03刑初1号'
  });
  assert.deepEqual(criminal.errors, []);
  assert.equal(criminal.parties, undefined);
  assert.equal(criminal.plaintiff, '');
  assert.equal(criminal.clientIdNo, '440301199001011234');
  assert.equal(criminal.clientRelationship, '父子');
  assert.equal(criminal.caseNo, '（2026）粤03刑初1号');
  // 旧字段已填时优先使用旧字段，不被明细覆盖
  const legacy = composeRetainerPartyFields({
    caseType: 'criminal', drafts, declaredClientNames: ['张三'], declaredPartyType: '', caseNumber: '',
    legacyClientIdNo: 'LEGACY-1', legacyClientRelationship: '本人'
  });
  assert.equal(legacy.clientIdNo, 'LEGACY-1');
  assert.equal(legacy.clientRelationship, '本人');

  const counsel = composeRetainerPartyFields({
    caseType: 'legal_counsel', drafts, declaredClientNames: ['甲公司'], declaredPartyType: 'organization',
    caseNumber: '（2026）粤0305民初1号'
  });
  assert.deepEqual(counsel.errors, []);
  assert.equal(counsel.parties, undefined);
  assert.equal(counsel.caseNo, undefined, '常年顾问不提交案号');
  assert.equal(counsel.plaintiff, '');
});

test('刑事按签约方精确补缺，其他人的明细、组织、多人签约与重名均不能代填', () => {
  const other = individual('p1', { name: '合成乙', idNo: 'TEST-B', relationship: '兄弟' });
  const signer = individual('p2', { name: '合成甲', idNo: 'TEST-A', relationship: '姐弟' });
  const org = organization('p3', { name: '合成甲', creditCode: 'TEST-ORG', legalRep: '合成丙', relationship: '其他' });
  const base = {
    caseType: 'criminal' as const, drafts: [other, signer], declaredClientNames: ['合成甲'], declaredPartyType: '' as const, caseNumber: ''
  };
  for (const drafts of [[other, signer], [signer, other]]) {
    const result = composeRetainerPartyFields({ ...base, drafts, legacyClientIdNo: 'DIRECT' });
    assert.deepEqual(result.errors, []);
    assert.equal(result.clientIdNo, 'DIRECT');
    assert.equal(result.clientRelationship, '姐弟');
    assert.equal(composeRetainerPartyFields({ ...base, drafts }).clientIdNo, 'TEST-A');
  }
  for (const patch of [{ drafts: [other] }, { drafts: [org] }, { declaredClientNames: ['合成甲', '合成乙'] }, { drafts: [signer, signer] }]) {
    const result = composeRetainerPartyFields({ ...base, ...patch });
    assert.ok(result.errors.length);
    assert.equal(result.clientIdNo, undefined);
    assert.equal(result.clientRelationship, undefined);
  }
  const parties = buildRetainerParties([signer]).parties;
  assert.equal(criminalClientFieldsFromParties([...parties, ...parties], ['合成甲']), undefined);
  const direct = composeRetainerPartyFields({ ...base, drafts: [other], legacyClientIdNo: 'DIRECT', legacyClientRelationship: '亲属' });
  assert.deepEqual(direct.errors, []);
  assert.equal(direct.clientIdNo, 'DIRECT');
  assert.equal(direct.clientRelationship, '亲属');
  assert.deepEqual(composeRetainerPartyFields({ ...base, drafts: [] }).errors, []);
});

test('向导在更新资料前拦截倒序常法日期，允许同日与正序', () => {
  const base = {
    category: 'retainer' as const, clientNames: '合成甲', opponentNames: '', causeOfAction: '', stage: '常法',
    partyType: '' as const, lawyerCount: 1, counselStart: '2026-05-01', counselTerm: '合成期限'
  };
  assert.match(intakeDocumentError({ ...base, counselEnd: '2026-04-30' }), /结束日不得早于开始日/);
  for (const counselEnd of ['2026-05-01', '2026-05-02']) {
    assert.equal(intakeDocumentError({ ...base, counselEnd }), '');
  }
});

test('M5-37 新增响应只清理本次草稿，后填任意字段及改回同值均保留', () => {
  const sent = { name: '合成甲', phone: '00001', title: '律师' as const, isDefault: false };
  assert.deepEqual(afterLawyerCreated(sent, sent), { ...sent, name: '', phone: '' });
  for (const patch of [{ name: '合成乙' }, { phone: '00002' }, { title: '实习律师' as const }, { isDefault: true }, {}]) {
    const later = { ...sent, ...patch };
    assert.equal(afterLawyerCreated(later, sent), later);
  }
});

test('名册保存等待期间，当前行输入、取消与切换编辑均受忙碌状态保护', () => {
  const panel = readFileSync(new URL('./components/LawyerRosterPanel.tsx', import.meta.url), 'utf8');
  for (const field of ['editName', 'editPhone', 'editTitle']) {
    const control = panel.match(new RegExp('<(?:input|select)\\s[^>]*value=\\{' + field + '\\}[^>]*>'))?.[0];
    assert.ok(control?.includes('disabled={busy}'), field);
  }
  for (const label of ['保存', '取消', '编辑']) {
    const buttons = panel.match(/<button\b[^<]*<\/button>/g)?.filter((button) => button.includes('>' + label + '</button>'));
    assert.ok(buttons?.length && buttons.every((button) => button.includes('disabled={busy}')), label);
  }
});

test('名册保存按进入编辑时的值只提交实际改动，允许明确清空电话', () => {
  const original = { name: '合成甲', phone: '13000000000', title: '律师' as const };
  assert.deepEqual(changedLawyerFields(original, { ...original, name: ' 合成甲 ' }), {});
  assert.deepEqual(changedLawyerFields(original, { ...original, phone: ' 13000000002 ' }), { phone: '13000000002' });
  assert.deepEqual(changedLawyerFields(original, { ...original, phone: '' }), { phone: '' });
  assert.deepEqual(changedLawyerFields(original, { ...original, name: '合成乙', title: '实习律师' }), { name: '合成乙', title: '实习律师' });
});

test('整串与拆分律师档案并存时不自动切人，唯一双选顺序及原重名保护不变', () => {
  const [a, b] = ['合成甲', '合成乙'].map((name, index) => ({
    id: 'lawyer_' + index, name, title: '律师' as const, phone: 'TEST-' + index,
    sortOrder: index, isDefault: !index, createdAt: '', updatedAt: ''
  }));
  for (const separator of ['、', '，', ',', '；', ';', '\n']) {
    const name = a.name + separator + b.name;
    const joined = { ...a, id: 'joined', name, isDefault: false };
    assert.throws(() => resolveSelectedLawyerIds(name, [b, joined, a]), /重新勾选/);
    assert.deepEqual(resolveSelectedLawyerIds(name, [b, a]), [a.id, b.id]);
    assert.deepEqual(resolveSelectedLawyerIds(b.name + separator + a.name, [a, joined, b]), [b.id, a.id]);
  }
  assert.deepEqual(resolveSelectedLawyerIds('', [a, b]), [a.id]);
  assert.throws(() => resolveSelectedLawyerIds(a.name, [a, { ...a, id: 'same' }]), /唯一精确匹配/);
});

test('名册复核按选中顺序和出件字段进行，姓名、职务、电话变化或缺人时要求重新选择', () => {
  const roster = ['合成甲', '合成乙', '合成丙'].map((name, index) => ({
    id: 'lawyer_' + index, name, title: '律师' as const, phone: 'TEST-' + index,
    sortOrder: index, isDefault: !index, createdAt: '', updatedAt: ''
  }));
  const [first, second, other] = roster;
  const selected = selectedRetainerLawyers([second.id, first.id], roster);
  assert.deepEqual(selected.map((item) => item?.name), [second.name, first.name]);
  assert.equal(retainerSelectionMatches(selected, [{ ...other, name: '合成丁' }, { ...second, sortOrder: 10 }, first]), true);
  assert.equal(retainerSelectionMatches(selected, [second, other]), false);
  assert.equal(retainerSelectionMatches(selectedRetainerLawyers(['missing'], roster), roster), false);
  for (const patch of [{ name: '已更名' }, { title: '实习律师' as const }, { phone: 'TEST-NEW' }]) {
    assert.equal(retainerSelectionMatches(selected, [first, { ...second, ...patch }, other]), false);
  }
});
