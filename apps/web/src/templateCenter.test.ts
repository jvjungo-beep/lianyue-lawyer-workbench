import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmedSourceMatches, fieldsFor, kindOf, docTypeOf, readDraftInputs, styleKind, templateLimitIssue } from './templateCenter';
import { batchDoc } from './draftBatch';
import type { CaseProfile } from '@litigation/shared';
import type { Item } from './api/templateCenter';

function item(docType: Item['docType'], name: string, id = 'template-a'): Item {
  return { id, name, category: '模板分类', count: 1, docType };
}

test('单稿与同批新稿各读一次同案概况，清空后不回填旧值，已编辑稿件保持原样', async () => {
  const a = item('other', '甲稿'), b = item('other', '乙稿', 'template-b');
  const lines = ['法院：【法院全称】', '案号：【案号】'];
  const read = async () => ({ lines });
  let latest = { caseId: '案甲', court: '甲院', caseNumber: '甲号' } as CaseProfile;
  const opened = latest;
  let reads = 0;
  const getCase = async (id: string) => {
    assert.equal(id, '案甲');
    reads++;
    return { profile: latest };
  };
  const single = await readDraftInputs([a], opened, read, getCase);
  assert.deepEqual(fieldsFor(single.templates[0].lines, single.profile).map(f => f.value), ['甲院', '甲号']);
  latest = { ...latest, court: '新院', caseNumber: '新号' };
  const batch = await readDraftInputs([a, b], opened, read, getCase);
  const docs = batch.templates.map(t => batchDoc(t.item, t.lines, batch.profile));
  assert.deepEqual(docs.map(d => d.values), [['新院', '新号'], ['新院', '新号']]);
  assert.equal(reads, 2);
  docs[0].values[0] = '手填';
  latest = { ...latest, court: '', caseNumber: '' };
  const cleared = await readDraftInputs([a], opened, read, getCase);
  assert.deepEqual(fieldsFor(lines, cleared.profile).map(f => f.value), ['', '']);
  assert.deepEqual(docs.map(d => d.values), [['手填', '新号'], ['新院', '新号']]);
  assert.equal((await readDraftInputs([a, b], null, read, getCase)).profile, null);
  assert.equal(reads, 3);
});

test('概况不可读、串案或缺项时整批不创建，重新读取成功才预填', async () => {
  const choices = [item('other', '甲稿'), item('other', '乙稿', 'template-b')];
  const read = async () => ({ lines: ['【案号】'] });
  const profile = { caseId: '本案', court: '', caseNumber: '新案号' } as CaseProfile;
  for (const getCase of [
    async () => { throw Error('暂不可用'); },
    async () => ({ profile: { ...profile, caseId: '别案' } }),
    async () => ({ profile: { caseId: '本案' } as CaseProfile }),
  ]) {
    await assert.rejects(readDraftInputs(choices, profile, read, getCase), /最新概况.*未创建新稿.*重试/);
  }
  const retry = await readDraftInputs(choices, profile, read, async () => ({ profile }));
  assert.equal(retry.profile?.caseNumber, '新案号');
  await assert.rejects(readDraftInputs(choices, profile, async () => { throw Error('原件失效'); },
    async () => ({ profile })), /模板读取失败.*重试.*原件失效/);
});

test('无本案预填栏时保留原案件作用域且不请求概况，混合批次仅在需要时读取一次', async () => {
  const current = { caseId: '甲', caseName: '合成案', court: '旧院', caseNumber: '旧号' } as CaseProfile;
  const a = item('other', '金额', 'a'), b = item('other', '原审', 'b'), c = item('other', '本案', 'c');
  const read = async (id: string) => ({
    lines: id === 'a' ? ['【金额】元', '地址：【送达地址】'] :
      id === 'b' ? ['原审（法院：【法院全称】，案号：【案号】）', '【案号】（系另案案号）'] : ['本案法院：【法院全称】'],
  });
  let calls = 0;
  const failed = async () => { calls++; throw Error('概况暂不可用'); };
  for (const group of [[a], [b], [a, b]]) {
    const { templates, profile } = await readDraftInputs(group, current, read, failed);
    assert.equal(profile, current);
    assert.equal(templates.length, group.length);
    for (const t of templates) assert(fieldsFor(t.lines, profile).every(f => !f.value));
  }
  assert.equal(calls, 0);
  await assert.rejects(readDraftInputs([a, b, c], current, read, failed), /最新概况.*重试/);
  assert.equal(calls, 1);
  const retry = await readDraftInputs([a, b, c], current, read, async () => {
    calls++;
    return { profile: { ...current, court: '新院' } };
  });
  assert.equal(calls, 2);
  assert.deepEqual(retry.templates.map(t => fieldsFor(t.lines, retry.profile).map(f => f.value)),
    [['', ''], ['', '', ''], ['新院']]);
});

test('异案嵌套限定不用概况，遇到独立本案栏只读一次且不误填前后相邻栏', async () => {
  const old = { caseId: '甲', court: '旧院', caseNumber: '旧号' } as CaseProfile;
  const a = item('other', '嵌套', 'a'), b = item('other', '同组', 'b'), c = item('other', '混合', 'c');
  const lines = {
    a: ['法院：【法院全称】（原审法院（全称））', '案号：【案号】（另案案号（已结））',
      '（原审案号：（【案号】），法院：【法院全称】）'],
    b: ['【法院全称】（原审法院，案号：【案号】）', '【案号】(系另案案号(已结),法院：【法院全称】)'],
    c: ['【法院全称】（另案案号：【案号】）', '原审法院：【法院全称】（本案案号（已结）：【案号】）'],
  };
  const read = async (id: string) => ({ lines: lines[id as keyof typeof lines] });
  let calls = 0;
  const fail = async () => { calls++; throw Error('503'); };
  for (const choices of [[a], [b], [a, b]]) {
    const group = await readDraftInputs(choices, old, read, fail);
    assert.equal(group.profile, old);
    for (const doc of group.templates) {
      assert(fieldsFor(doc.lines, old).every(f => !f.caseField && !f.value && !f.reuseKey));
    }
  }
  assert.equal(calls, 0);
  await assert.rejects(readDraftInputs([a, b, c], old, read, fail), /重试/);
  assert.equal(calls, 1);
  const retry = await readDraftInputs([a, b, c], old, read, async () => {
    calls++;
    return { profile: { ...old, court: '新院', caseNumber: '新号' } };
  });
  assert.equal(calls, 2);
  assert.deepEqual(retry.templates.map(t => batchDoc(t.item, t.lines, retry.profile).values),
    [['', '', '', ''], ['', '', '', ''], ['新院', '', '', '新号']]);
});

test('separate withdrawal, counterclaim and pre-action applications', () => {
  assert.equal(kindOf('申请书（申请撤回起诉用）'), 'withdraw');
  assert.equal(kindOf('申请书（申请撤回反诉用）'), 'other');
  assert.equal(kindOf('申请书（申请诉讼财产保全用）'), 'preserve');
  assert.equal(kindOf('申请书（诉前或者仲裁前申请财产保全用）'), 'other');
});

test('M7-21 至 24 旧来源先核对原文与原栏，再匹配目标角色、案别、人数和独立标签', () => {
  const target = fieldsFor(['申请人：【姓名】，住所地：【住所地】，部门：【部门】']);
  const source = {
    docId: '旧', key: '申请人/姓名', text: '申请人：甲', quote: '申请人：甲', value: '甲', location: '旧',
  };
  assert(confirmedSourceMatches(source, source.text, target, 0));
  assert(!confirmedSourceMatches(source, '申请人：乙', target, 0));
  for (const text of ['甲', '被\n申请人：甲', '另案：申请人：甲', '申请人：甲（即另案）', '申请人：甲，申请人：甲']) {
    assert(!confirmedSourceMatches({ ...source, text, quote: '甲' }, text, target, 0), text);
  }
  const good = { lines: ['申请人：【姓名】'], index: 0 };
  assert(confirmedSourceMatches({ ...source, origin: good }, source.text, target, 0));
  for (const lines of [['被\n申请人：【姓名】'], ['申请人：【姓名】以及【单位名称】'], ['申请人：【姓名】（即另案）'],
    ['申请人：【姓名】（男）以及【姓名】'], ['申请人：【姓名】、（二）【姓名】'], ['申请人：【姓名】、申请人二：【姓名】']]) {
    assert(!confirmedSourceMatches({ ...source, origin: { lines, index: 0 } }, source.text, target, 0));
    assert(!confirmedSourceMatches({ ...source, origin: good }, source.text, fieldsFor(lines), 0));
  }
  for (const value of ['甲（曾用名：丙）住所地：乙街', '甲（住 所 地：乙街）', '甲（部 门：乙）']) {
    const text = '申请人：' + value;
    assert(!confirmedSourceMatches({ ...source, value, text, quote: text, origin: good }, text, target, 0));
  }
  const foreign = '另案：申请人：甲';
  assert(!confirmedSourceMatches({ ...source, text: foreign, origin: good }, foreign, target, 0));
});

test('M7-21 逐栏后注与嵌套案别决定概况依赖，含单稿、混合批次和紧邻本案', async () => {
  const old = { caseId: '合成', court: '旧院', caseNumber: '旧号' } as CaseProfile;
  const other = item('other', '外案', 'other'), mixed = item('other', '混合', 'mixed');
  const foreign = [
    '【案号】（案号系另案） / 【法院全称】（即原审法院）',
    '【案号】(即另案案号(已结))，法院：【法院全称】（法院全称系原审）',
    '（【案号】）（（案 号：系 另 案））',
    '【法院全称】即原审法院（全称）',
    '【案号】（案号系另案，法院：【法院全称】）',
    '【案号】（已结）（系另案）',
    '【案号】（即原审法院案号）',
    '【案号】案号系另案',
    '【案号】（原审）法院：【法院全称】',
  ];
  let calls = 0;
  const read = async (id: string) => ({ lines: id === other.id ? foreign : [
    '【案号】（即另案案号）及法院：【法院全称】',
    '【案号】（即原审法院（全称）：【法院全称】）',
    '【法院全称】（另案案号：【案号】）',
    '另案（法院：【法院全称】，案号：【案号】（案号系本案））',
    '【案号】（已结）（即另案案号）及【法院全称】',
    '【案号】（案号（已结）系另案）及【法院全称】',
    '【法院全称】即原审法院 / 本案案号：【案号】',
    '【案号】系另案案号/【法院全称】',
  ] });
  const unavailable = async () => { calls++; throw Error('503'); };
  const pure = await readDraftInputs([other], old, read, unavailable);
  assert.equal(calls, 0);
  assert.equal(pure.profile, old);
  for (const line of foreign) {
    assert(fieldsFor([line], old).every(f => !f.caseField && !f.value && !f.reuseKey && f.reuseNote), line);
  }
  const group = await readDraftInputs([other, mixed], old, read, async () => {
    calls++;
    return { profile: { ...old, court: '新院', caseNumber: '新号' } };
  });
  assert.equal(calls, 1);
  assert.deepEqual(batchDoc(mixed, group.templates[1].lines, group.profile).values,
    ['', '新院', '新号', '', '新院', '', '', '新号',
      '', '新院', '', '新院', '', '新号', '', '新院']);
});
test('M7-21 相邻括注逐分句判定所指栏，纯异案免读且旧材料与新目标共同匹配', async () => {
  const profile = { caseId: '合成', caseNumber: '本号', court: '本院' } as CaseProfile;
  const lines = [
    '【案号】（本栏系另案案号）', '【法院全称】（本栏为原审法院）',
    '【案号】（所填案号系另案）', '【法院全称】（此处即原审法院）',
    '【案号】（注，案号系另案）', '【法院全称】（全称，即原审法院）',
    '【案号】（说明（原文），此处填写的是另案案号）', '【法院全称】(法院全称,此栏所指为原审法院(全称))',
    '【案号】本栏系另案案号', '【法院全称】（本案原审法院）',
  ];
  const a = item('other', '异案'), b = item('other', '异案乙', 'b');
  for (const group of [[a], [a, b]])
    await readDraftInputs(group, profile, async () => ({ lines }), async () => assert.fail('纯异案不读取本案概况'));
  for (const line of lines) {
    const [field] = fieldsFor([line], profile);
    assert.deepEqual([field.value, field.reuseKey, field.caseField], ['', '', false], line);
  }
  for (const [line, values] of [
    ['【案号】（注，本栏系另案案号）及法院：【法院全称】', ['', '本院']],
    ['【案号】（说明，原审法院：【法院全称】）', ['本号', '']],
    ['【法院全称】（全称，原审法院，案号：【案号】）', ['', '']],
    ['【法院全称】（全称，另案案号）', ['本院']],
    ['另案（案号：【案号】（本栏为本案案号），法院：【法院全称】）', ['本号', '']],
    ['【案号】（本案，非另案）', ['本号']],
    ['【法院全称】（非原审法院）', ['本院']],
    ['另案案号：【案号】（非本案）', ['']],
  ] as const) assert.deepEqual(fieldsFor([line], profile).map(f => f.value), values, line);
  const good = '申请人：【姓名】', foreign = good + '（本栏系另案申请人）';
  const old = { key: '申请人/姓名', docId: '旧', location: '页', value: '乙', quote: '乙' };
  for (const text of ['申请人：乙（本栏系另案申请人）', '申请人：乙（说明，本栏为原审申请人）']) {
    for (const origin of [undefined, { lines: [good], index: 0 }]) {
      for (const value of ['乙', text.slice('申请人：'.length)])
        assert(!confirmedSourceMatches({ ...old, origin, text, value, quote: text }, text, fieldsFor([good]), 0));
    }
  }
  const text = '申请人：乙';
  for (const [from, to] of [[good, foreign], [foreign, good], [good, good]])
    assert.equal(confirmedSourceMatches({ ...old, text, origin: { lines: [from], index: 0 } }, text, fieldsFor([to]), 0),
      from === good && to === good);
});

test('M7-20/21 说明提及其他栏不结束后注，纯异案免读，混合稿只预填独立本案栏', async () => {
  const old = { caseId: '合成', court: '旧院', caseNumber: '旧号' } as CaseProfile;
  const a = item('other', '案号', 'a'), b = item('other', '法院', 'b'), c = item('other', '本案', 'c');
  const number = '案号：【案号】（法院收件），（案号系另案）';
  const rows: Record<string, string[]> = {
    a: [number, '【案号】(法院收件,本栏即前案案号)', '【案号】（法院核对（副本））；本栏系原审案号'],
    b: ['法院：【法院全称】（案号待核）；(法院全称系原审)', '申请人：【姓名】（法院收件）（本栏系另案申请人）'],
    c: [number + '，本案案号：【案号】', '【案号】（法院收件）；（原审）法院：【法院全称】',
      '【法院全称】（案号待核）（另案案号：【案号】）'],
  };
  const read = async (id: string) => ({ lines: rows[id] });
  let calls = 0;
  const unavailable = async () => { calls++; throw Error('503'); };
  for (const group of [[a], [a, b]]) {
    const { templates, profile } = await readDraftInputs(group, old, read, unavailable);
    for (const t of templates)
      assert(fieldsFor(t.lines, profile).every(f => !f.value && !f.caseField && !f.reuseKey && f.reuseNote));
  }
  assert.equal(calls, 0);
  await assert.rejects(readDraftInputs([a, b, c], old, read, unavailable), /重试/);
  assert.equal(calls, 1);
  const retry = await readDraftInputs([a, b, c], old, read, async () => {
    calls++;
    return { profile: { ...old, court: '新院', caseNumber: '新号' } };
  });
  assert.equal(calls, 2);
  assert.deepEqual(batchDoc(c, retry.templates[2].lines, retry.profile).values, ['', '新号', '新号', '', '新院', '']);
});

test('M7-21 分隔符后带自己栏名的限定只管下一栏，不遮盖或恢复前栏', () => {
  const profile = { caseNumber: '本号', court: '本院' };
  for (const [line, expected] of [
    ['【案号】，（原审）法院：【法院全称】', ['本号', '']],
    ['【法院全称】（全称）；（另案）案号：【案号】', ['本院', '']],
    ['原审法院：【法院全称】，（本案）案号：【案号】', ['', '本号']],
    ['【案号】（已结），（案号系另案），法院：【法院全称】', ['', '本院']],
    ['【案号】（已结），（案号系另案），本案案号：【案号】', ['', '本号']],
    ['【案号】，（案号系另案），法院：【法院全称】', ['', '本院']],
    ['【案号】（法院收件），（案号系另案）及法院：【法院全称】', ['', '本院']],
    ['【案号】（法院收件），（原审）法院：【法院全称】', ['本号', '']],
    ['【案号】（法院收件）；（原审）【法院全称】', ['本号', '']],
    ['【法院全称】（案号待核），（另案案号）：【案号】', ['本院', '']],
    ['【法院全称】（案号待核），（法院系原审），本案法院：【法院全称】', ['', '本院']],
  ] as const) assert.deepEqual(fieldsFor([line], profile).map(f => f.value), expected, line);
});

test('判型只采用服务端确认的 Item.docType，不被文件名覆盖', () => {
  assert.equal(docTypeOf(item('preserve', '任意自定义名称.docx')), 'preserve');
  assert.equal(docTypeOf(item('withdraw', '申请书（申请诉讼财产保全用）')), 'withdraw');
  assert.equal(docTypeOf(item('other', '申请书（申请撤回起诉用）')), 'other');
});

test('同类模板共享稳定风格库，未分类 other 必须按模板 ID 隔离', () => {
  assert.equal(styleKind(item('preserve', '任意名称')), 'preserve');
  assert.equal(styleKind(item('withdraw', '任意名称')), 'withdraw');
  assert.equal(styleKind(item('other', '民事起诉状模板')), '起诉状');
  assert.equal(styleKind(item('other', '律师函（催款）')), '律师函');
  assert.equal(styleKind(item('other', '情况说明')), '情况说明');
  assert.equal(styleKind(item('other', '我的独有格式', 'abc')), 'template:abc');
  assert.equal(styleKind(item('other', '我的独有格式', 'def')), 'template:def');
  assert.notEqual(styleKind(item('other', '未命名甲', 'a')), styleKind(item('other', '未命名乙', 'b')));
});

test('模板逐项长度、每段主体数和单主体长度独立校验，保留原值', () => {
  const values = ['填'.repeat(20000)];
  const people = Array.from({ length: 50 }, () => '甲'.repeat(1500));
  assert.equal(templateLimitIssue(values, { 0: people }), '');
  assert.match(templateLimitIssue([...values, values[0] + '尾'], {}), /第 2 项共 20001 字.*20000/);
  assert.match(templateLimitIssue(values, { 0: [...people, '乙'] }), /最多 50 位主体/);
  assert.match(templateLimitIssue(values, { 1: ['甲', people[0] + '尾'] }), /第 2 段第 2 位主体最多 1500 字/);
  assert.equal(values[0].length, 20000);
  assert.equal(people.length, 50);
});

test('全部现有主体角色的空白字段都按角色识别，兼容两种冒号', () => {
  const roles = ['申请人', '被申请人', '原告', '被告', '上诉人', '被上诉人', '申请执行人', '被执行人'];
  for (const role of roles) {
    for (const colon of ['：', ':']) {
      const fields = fieldsFor([role + colon + '【　】']);
      assert.equal(fields.length, 1, role + colon);
      assert.equal(fields[0].label, role + '姓名', role + colon);
      assert.equal(fields[0].value, '');
    }
  }
});

test('同一行多个主体逐槽识别紧邻角色，不把后一个槽位误标成首个角色', () => {
  const fields = fieldsFor([
    '原告：【　】；被告：【　】',
    '申请人：【　】 被申请人：【　】 申请执行人：【　】',
  ]);
  assert.deepEqual(fields.map((field) => field.label), [
    '原告姓名',
    '被告姓名',
    '申请人姓名',
    '被申请人姓名',
    '申请执行人姓名',
  ]);
});

test('无分隔或“及”连接的相邻角色也逐槽识别，并给每槽保留独立 role', () => {
  for (const line of ['原告：【　】被告：【　】', '原告：【　】及被告：【　】']) {
    const fields = fieldsFor([line]);
    assert.deepEqual(fields.map((field) => field.label), ['原告姓名', '被告姓名'], line);
    assert.deepEqual(fields.map((field) => field.role), ['原告', '被告'], line);
  }
});

test('空白的理由、事实和说明槽位从占位符前缀保留长文本字段语义', () => {
  const fields = fieldsFor(['事实与理由：【　】', '事实：【　】', '财产线索：【　】', '申请人（签名或者盖章）：【　】']);
  assert.deepEqual(fields.map((field) => field.label), ['事实与理由', '事实', '财产线索', '待填写']);
});

test('材料复用按角色限定住所，不能从代理人、角色后缀或多人段猜测主体', () => {
  const keys = (...lines: string[]) => fieldsFor(lines).map(f => f.reuseKey);
  assert.deepEqual(keys('原告：【姓名】，住所地：【住所地】'), ['原告/姓名', '原告/住所地']);
  assert.deepEqual(keys('被告：【姓名】，住所地：【住所地】'), ['被告/姓名', '被告/住所地']);
  assert.deepEqual(keys('原告：【主体全称】，委托代理人：【姓名】'), ['', '']);
  assert.deepEqual(keys('反诉原告：【姓名】', '再审申请人：【姓名】', '住所地：【住所地】'), ['', '', '']);
  assert.deepEqual(keys('原告：【姓名】，住所地：【住所地】', '原告：【名称】'), ['', '', '']);
  assert.deepEqual(keys('原告：【姓名】，被告：【姓名】，住所地：【住所地】'), ['原告/姓名', '被告/姓名', '']);
});

test('纯身份段角色内和冒号前的制表符不影响姓名、住所地复用键', () => {
  for (const role of ['申请人', '被申请人', '原告', '被告', '上诉人', '被上诉人', '申请执行人', '被执行人']) {
    for (const head of [role + '\t：', role.split('').join('\t') + '\t:', role + '：\t']) {
      const fields = fieldsFor([head + '【姓名】，住所地：【住所地】。', '金额：【金额】元。']);
      assert.deepEqual(fields.map(f => f.reuseKey), [role + '/姓名', role + '/住所地', ''], head);
    }
  }
});

test('单份预填和材料复用对其他案件的限定词使用相同判断，保留同段本案槽位', () => {
  const fields = fieldsFor([
    '本案案号：【案号】，原审案号：【案号】', '另案：【案号】', '原审法院：【法院全称】',
    '一审案号：（【案号】）', '【案号】（另案）', '另案法院：【法院全称】，本案法院：【法院全称】',
    '（【案号】）',
  ], { caseNumber: '（模拟）', court: '虚构法院' });
  assert.deepEqual(fields.map(f => f.value), ['（模拟）', '', '', '', '', '', '', '虚构法院', '模拟']);
  assert.deepEqual(fields.map(f => f.reuseKey), ['案号', '', '', '', '', '', '', '法院全称', '案号']);
});

test('后置限定只管当前槽，原审或另案字段不参与本案预填和材料复用', () => {
  const profile = { caseNumber: '本案号', court: '本院' };
  for (const line of ['案号：（【案号】）（另案）', '【案号】为原审案号', '【法院全称】为原审法院', '另案：原告：【姓名】']) {
    const [field] = fieldsFor([line], profile);
    assert.equal(field.value, '', line);
    assert.equal(field.reuseKey, '', line);
  }
  for (const separator of ['，', ' ']) {
    const pair = fieldsFor(['法院：【法院全称】（另案）' + separator + '案号：【案号】（本案）'], profile);
    assert.deepEqual(pair.map((f) => [f.value, f.reuseKey]), [['', ''], ['本案号', '案号']]);
  }
});

test('同一分句的法院和案号共用原审限定，明确转入本案时恢复预填', () => {
  const profile = { caseNumber: '本案号', court: '本院' };
  for (const line of ['原审：【法院全称】作出的【案号】民事判决。', '原审法院及案号：【法院全称】、【案号】']) {
    const fields = fieldsFor([line], profile);
    assert.deepEqual(fields.map((f) => [f.value, f.reuseKey]), [['', ''], ['', '']], line);
  }
  const current = fieldsFor(['原审法院【法院全称】及本案案号【案号】'], profile);
  assert.deepEqual(current.map((f) => f.value), ['', '本案号']);
});

test('另案括号中的逗号不截断限定，闭括号或明确本案时恢复当前案', () => {
  const profile = { caseNumber: '本案号', court: '本院' };
  for (const line of [
    '另案（案号：【案号】，法院：【法院全称】）',
    '原审(法院：【法院全称】,案号：【案号】)',
    '原审（法院：【法院全称】（全称），案号：【案号】）',
    '另案（案号：（【案号】），法院：【法院全称】）',
    '（原审法院：【法院全称】，案号：【案号】）',
    '【法院全称】（系原审法院），【案号】（系原审案号）',
    '【法院全称】系另案法院，（【案号】）( 系 原审案号 )',
    '【法院全称】（本案原审法院），【案号】（本案原审案号）',
  ]) {
    assert.deepEqual(fieldsFor([line], profile).map(f => [f.value, f.reuseKey]), [['', ''], ['', '']], line);
  }
  for (const line of [
    '另案（法院：【法院全称】）案号：【案号】',
    '原审（法院：【法院全称】，本案案号：【案号】）',
    '另案(法院：【法院全称】,案号：【案号】（本案）)',
    '原审法院：【法院全称】与案号：【案号】（本案）',
    '原审法院：【法院全称】（本案案号：【案号】）',
    '【法院全称】（系原审法院）及【案号】',
    '另案法院：【法院全称】，案号：【案号】',
  ]) {
    assert.deepEqual(fieldsFor([line], profile).map(f => [f.value, f.reuseKey]), [['', ''], ['本案号', '案号']], line);
  }
  for (const line of ['（原审）法院：【法院全称】', '(另案)案号：【案号】', '原审法院（全称）：【法院全称】', '法院（原审）：【法院全称】']) {
    assert.deepEqual(fieldsFor([line], profile).map(f => [f.value, f.reuseKey]), [['', '']], line);
  }
  const nested = '本案（案号：【案号】，另案（法院：【法院全称】），法院：【法院全称】）';
  assert.deepEqual(fieldsFor([nested], profile).map(f => f.value), ['本案号', '', '本院']);
});

test('嵌套限定随所属栏位及外组生效，另一栏的前缀不倒推给当前栏', () => {
  const profile = { caseNumber: '本号', court: '本院' };
  for (const [line, values] of [
    ['（原审法院（全称））：【法院全称】', ['']],
    ['【案号】（系原审案号（民事））及法院：【法院全称】', ['', '本院']],
    ['（原审案号：（【案号】），法院：【法院全称】）案号：【案号】', ['', '', '本号']],
    ['(另案法院:(【法院全称】),案号:【案号】,本案法院:【法院全称】)', ['', '', '本院']],
    ['【案号】（另案法院（全称）：【法院全称】）', ['本号', '']],
    ['【法院全称】（另案法院：【法院全称】，案号：【案号】）', ['本院', '', '']],
    ['【法院全称】（原审法院（全称）：【法院全称】）', ['本院', '']],
    ['【案号】(另案案号(已结):【案号】)', ['本号', '']],
    ['【法院全称】（原审法院（全称），案号：【案号】）', ['', '']],
    ['【案号】（原审案号，法院：【法院全称】，本案案号：【案号】）', ['', '', '本号']],
    ['原审（法院：【法院全称】，本案（案号：【案号】），案号：【案号】）', ['', '本号', '']],
    ['本案（案号：【案号】，另案（法院：【法院全称】），法院：【法院全称】）', ['本号', '', '本院']],
    ['本案（案号：【案号】及另案（法院：【法院全称】），法院：【法院全称】）', ['本号', '', '本院']],
  ] as const) {
    assert.deepEqual(fieldsFor([line], profile).map(f => f.value), values, line);
  }
});

test('空白主体推断不误判签名行，并保留证件、日期、案号和法院推断', () => {
  const fields = fieldsFor(
    [
      '申请人（签名或者盖章）：【　】',
      '被申请人签名:【　】',
      '身份证号码：【　】',
      '【　】年【　】月【　】日',
      '（【案号】）',
      '【法院全称】',
    ],
    { caseNumber: '（2026）粤01民初1号', court: '示例法院' },
  );
  assert.deepEqual(fields.map((field) => field.label), [
    '待填写',
    '待填写',
    '身份证号码',
    '年',
    '月',
    '日',
    '案号',
    '法院全称',
  ]);
  assert.deepEqual(fields.map((field) => field.value), [
    '', '', '', '', '', '', '（2026）粤01民初1号', '示例法院',
  ]);
});
