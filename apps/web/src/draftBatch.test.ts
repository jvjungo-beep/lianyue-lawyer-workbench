import test from 'node:test';
import assert from 'node:assert/strict';
import { batchDoc, compareDocs, share } from './draftBatch';
import * as batchModel from './draftBatch';
import { RevisionOperationGuard, runRevisionOperation } from './revision';
const doc = (id: string, lines: string[]) => batchDoc({ id, name: id, category: '', count: 0, docType: 'other' }, lines, null);
test('仅补同角色空白，已有填写、金额和重复角色不改动', () => {
  const lines = ['申请人：【姓名】', '被申请人：【姓名】', '【金额】', '【案号】'];
  const a = doc('甲', lines),
    b = doc('乙', lines),
    c = doc('丙', [...lines, lines[0]]);
  a.values = ['甲', '乙', '三元', '测试'];
  b.values[1] = '原值';
  const result = share([a, b, c], 0);
  assert.deepEqual(result[1].values, ['甲', '原值', '', '测试']);
  assert.equal(result[2].values[0], '');
  assert.equal(b.values[0], '');
});
test('复用姓名不借用行首或后缀角色，保留真正同角色空栏和已填值', () => {
  const target = doc('目标', ['原告：【姓名】']);
  for (const [line, values] of [
    ['原告：【主体全称】，委托代理人：【姓名】', ['主体', '代理人']],
    ['反诉原告：【姓名】', ['其他角色']],
    ['原告：【姓名】、原告：【名称】', ['甲', '乙']],
  ] as const) {
    const source = doc('来源', [line]);
    source.values = [...values];
    assert.deepEqual(share([source, target], 0)[1].values, ['']);
    assert.ok(!compareDocs([source, target]).some(r => r.items.some(e => e.value === '代理人')));
  }
  const source = doc('来源', ['原告：【姓名】，委托代理人：【姓名】']);
  source.values = ['甲', '代理人'];
  assert.deepEqual(share([source, target], 0)[1].values, ['甲']);
  const dest = doc('目标', ['原告：【主体全称】，委托代理人：【姓名】']);
  assert.deepEqual(share([source, dest], 0)[1].values, ['', '']);
});

test('并列姓名都参与核对，不向单人栏推荐，也不把单人补入多人栏', () => {
  for (const line of ['原告：【姓名】、【姓名】', '原告：【姓名】和【名称】']) {
    const pair = doc('多人', [line, '被告：【姓名】']);
    pair.values = ['甲', '乙', '丙'];
    const target = doc('目标', ['原告：【姓名】，被告：【姓名】']);
    const row = compareDocs([pair, target]).find((r) => r.title === '原告 · 主体');
    assert.deepEqual(row?.items.map((e) => e.value), ['甲', '乙', '']);
    assert.equal(row?.warning, true);
    assert.deepEqual(share([pair, target], 0)[1].values, ['', '丙']);
    target.values = ['丁', ''];
    assert.deepEqual(share([target, doc('多人', [line])], 0)[1].values, ['', '']);
  }
});

test('并列姓名与单位名称等均计入主体核对，不将任一人当作唯一主体分享', () => {
  for (const label of ['姓名或者名称', '单位名称', '主体全称', '主体名称']) {
    for (const pair of ['【姓名】、【' + label + '】', '【' + label + '】与【姓名】']) {
      const lines = ['原告：' + pair, '被告：【姓名】', '案号：【案号】'];
      const source = doc('多人', lines);
      source.values = ['甲', '乙公司', '丙', '同案号'];
      const target = doc('单人', ['原告：【姓名】', '被告：【姓名】', '案号：【案号】']);
      const shared = share([source, target], 0);
      assert.deepEqual(shared[1].values, ['', '丙', '同案号'], pair);
      const row = compareDocs(shared).find(r => r.title === '原告 · 主体');
      assert.deepEqual(row?.items.map(e => e.value), ['甲', '乙公司', ''], pair);
      assert.equal(row?.warning, true, pair);
      target.values = ['丁', '戊', '另一个号'];
      assert.deepEqual(share([target, doc('多人目标', lines)], 0)[1].values,
        ['', '', '戊', '另一个号'], pair);
    }
  }
  const chain = doc('三人', ['原告：【姓名】、【单位名称】及【主体全称】，委托代理人：【姓名】']);
  chain.values = ['甲', '乙公司', '丙公司', '代理人'];
  const row = compareDocs([chain]).find(r => r.title === '原告 · 主体');
  assert.deepEqual(row?.items.map(e => e.value), ['甲', '乙公司', '丙公司']);
});

test('紧邻的主体类型短注不隔断并列名称，双向分享跳过多人栏并保留同案号', () => {
  for (const line of [
    '原告：【姓名】（自然人）、【单位名称】（法人）',
    '原告：【单位名称】 ( 法人 ) 与 【姓名】(自然人)',
    '原告：【主体名称】（非法人组织）及【姓名或者名称】（自然人）',
  ]) {
    const pair = doc('多人', [line, '案号：【案号】']);
    const single = doc('单人', ['原告：【姓名】', '案号：【案号】']);
    pair.values = ['甲', '乙公司', '同案号'];
    const shared = share([pair, single], 0);
    assert.deepEqual(shared[1].values, ['', '同案号'], line);
    const row = compareDocs(shared).find(r => r.title === '原告 · 主体');
    assert.deepEqual(row?.items.map(e => e.value), ['甲', '乙公司', ''], line);
    assert.equal(row?.warning, true, line);
    single.values = ['丙', '同案号'];
    assert.deepEqual(share([single, doc('多人', pair.lines)], 0)[1].values, ['', '', '同案号'], line);
  }
});

test('并列主体短注不跨代理人、其他角色、其他栏位及一般括注', () => {
  const target = doc('单人', ['原告：【姓名】', '被告：【姓名】']);
  for (const [line, values, expected] of [
    ['原告：【姓名】（自然人）、委托代理人：【姓名】', ['甲', '代理人'], ['甲', '']],
    ['原告：【姓名】（自然人）、被告：【姓名】', ['甲', '乙'], ['甲', '乙']],
    ['原告：【姓名】（自然人）、【金额】、【姓名】', ['甲', '100', '收款人'], ['甲', '']],
    ['原告：【姓名】（委托代理人）、【单位名称】', ['甲', '代理机构'], ['甲', '']],
    ['原告：【姓名】（华南）、【姓名】', ['甲（华南）公司', '丙'], ['甲（华南）公司', '']],
  ] as const) {
    const source = doc('来源', [line]);
    source.values = [...values];
    assert.deepEqual(share([source, target], 0)[1].values, expected, line);
    const row = compareDocs([source]).find(r => r.title === '原告 · 主体');
    assert.deepEqual(row?.items.map(e => e.value), [values[0]], line);
  }
});

test('M7-22 名称两侧的身份短注、以及连接和连续三人均逐栏核对，下一角色可独立分享', () => {
  for (const names of [
    '原告：【姓名】以及【单位名称】',
    '原告：【姓名】（自然人）、（法人）【单位名称】',
    '原告：（自然人）【姓名】以\n及（法人）【主体全称】',
    '原告(自然人):【姓名】（自然人），以及【名称】(法人)',
    '原告：【　】（自然人）与（法人）【名称】',
  ]) {
    const multi = doc('多人', [names + '及（非法人组织）【主体名称】以及被告：【姓名】，委托代理人：【姓名】', '【案号】']);
    const one = doc('单人', ['原告：【姓名】', '被告：【姓名】', '【案号】']);
    multi.values = ['甲', '乙公司', '丙组织', '丁', '代理人', '本号'];
    const table = compareDocs([multi]);
    const people = table.find(r => r.title === '原告 · 主体')!.items;
    assert.deepEqual(people.map(entry => entry.value), ['甲', '乙公司', '丙组织'], names);
    assert(people.every(entry => !entry.key && entry.reuseNote), names);
    assert.deepEqual(table.find(r => r.title === '被告 · 主体')?.items.map(e => e.value), ['丁']);
    assert.deepEqual(share([multi, one], 0)[1].values, ['', '丁', '本号']);
    one.values = ['戊', '己', '本号'];
    assert.deepEqual(share([one, doc('空', multi.lines)], 0)[1].values, ['', '', '', '己', '', '本号']);
  }
});

test('M7-22 并列第二人继承同一案件范围，不因逗号将外案人员当本案唯一主体', () => {
  const pair = doc('另案', ['另案：原告：【姓名】（自然人），（法人）【姓名】以及（自然人）被告：【姓名】']);
  pair.values = ['外甲', '外乙', '丙'];
  const target = doc('本案', ['原告：【姓名】', '被告：【姓名】']);
  assert.deepEqual(share([pair, target], 0)[1].values, ['', '']);
  assert.deepEqual(compareDocs([pair]).find(r => r.title === '被告 · 主体')?.items.map(e => e.value), ['丙']);
});

test('M7-22 性别、序次、重复角色均逐人展示，双向隔离单人栏并保留下一个角色', () => {
  for (const names of [
    '原告：【姓名】（男）、【姓名】（女）以及【姓名】',
    '原告：【姓名】（自然人）以及（自然人，女）【姓名】、（三）【姓名】',
    '原告：（一）【姓名】、（二）【姓名】以及（男）姓名：【姓名】',
    '原告一：【姓名】、原告二：【姓名】及原告（三）：【姓名】',
    '原告：【姓名】（自然人）以及另一原告：【姓名】与共同原告：【姓名】',
    '第一原告：【姓名】、第二原告：【姓名】及第三原告：【姓名】',
  ]) {
    const lines = [names + '，委托代理人：【姓名】，被告：【姓名】', '【案号】'];
    const multi = doc('多人', lines), one = doc('单人', ['原告：【姓名】', '被告：【姓名】', '【案号】']);
    multi.values = ['甲', '乙', '丙', '代理人', '丁', '本号'];
    const people = compareDocs([multi]).find(row => row.title === '原告 · 主体')?.items;
    assert.deepEqual(people?.map(e => e.value), ['甲', '乙', '丙'], names);
    assert(people?.every(e => !e.key && e.reuseNote));
    assert.deepEqual(share([multi, one], 0)[1].values, ['', '丁', '本号']);
    one.values = ['戊', '己', '本号'];
    const target = doc('空栏', lines);
    target.values[1] = '手填';
    assert.deepEqual(share([one, target], 0)[1].values, ['', '手填', '', '', '己', '本号']);
  }
});

test('M7-22 相邻名称可带本案注记和明示栏名，分号或斜线不能证明唯一主体', () => {
  for (const line of [
    '原告：【姓名】（本案）、【单位名称】（本案）',
    '原告：【姓名】、单位名称：【单位名称】',
    '原告：姓名：【姓名】以及（法人）单位名称：【单位名称】',
    '原告：【姓名】；【单位名称】',
    '原告：【姓名】/【单位名称】',
  ]) {
    const source = doc('来源', [line, '【案号】']);
    source.values = ['甲', '乙公司', '本号'];
    const target = doc('单人', ['原告：【姓名】', '【案号】']);
    assert.deepEqual(share([source, target], 0)[1].values, ['', '本号'], line);
    const people = compareDocs([source]).find(r => r.title === '原告 · 主体')!.items;
    assert.deepEqual(people.map(e => e.value), ['甲', '乙公司'], line);
    assert(people.every(e => !e.key && e.reuseNote));
  }
});

test('原审和另案字段不作为本案补填的来源或目标', () => {
  const a = doc('甲', ['案号：【案号】', '法院：【法院全称】']);
  a.values = ['本案号', '本院'];
  const b = doc('乙', ['原审案号：【案号】', '另案法院：【法院全称】']);
  assert.deepEqual(share([a, b], 0)[1].values, ['', '']);
  b.values = ['另案号', '另院'];
  const c = doc('丙', ['本案案号：【案号】，原审案号：【案号】', '法院：【法院全称】']);
  assert.deepEqual(share([b, c], 0)[1].values, ['', '', '']);
  assert.deepEqual(share([a, c], 0)[1].values, ['本案号', '', '本院']);
});

test('M7-21 后置异案栏双向禁用分享，独立本案和手填仍保留', () => {
  const local = doc('本案', ['【案号】', '【法院全称】', '原告：【姓名】']);
  local.values = ['本号', '本院', '甲'];
  const foreign = doc('另案', ['【案号】（案号系另案）', '【法院全称】（即原审法院）', '原告：【姓名】（即另案）']);
  assert.deepEqual(share([local, foreign], 0)[1].values, ['', '', '']);
  foreign.values = ['外号', '外院', '外人'];
  assert.deepEqual(share([foreign, doc('空', local.lines)], 0)[1].values, ['', '', '']);
  const mixed = doc('混合', [...foreign.lines, '本案案号：【案号】', '法院：【法院全称】']);
  mixed.values[1] = '手写院';
  assert.deepEqual(share([local, mixed], 0)[1].values, ['', '手写院', '', '本号', '本院']);
});

test('M7-21 手填值自身的异案后注阻断分享，保留来源、正常年份、合法机构及其他当事人', () => {
  const lines = ['案号：【案号】', '法院：【法院全称】', '申请人：【姓名】', '被申请人：【姓名】'];
  const source = doc('手填', lines), target = doc('空白', lines);
  const original = ['（2026）合成号（本栏系另案案号）', '甲院（即原审法院）', '甲（本栏为另案申请人）', '乙'];
  source.values = [...original];
  const result = share([source, target], 0);
  assert.deepEqual(result[0].values, original);
  assert.deepEqual(result[1].values, ['', '', '', '乙']);
  assert.equal(compareDocs([source]).flatMap(r => r.items).filter(e => e.reuseNote && !e.key).length, 3);
  source.values = ['（2026）合成号', '甲院（全称）', '甲（器材、机械）公司', '乙'];
  assert.deepEqual(share([source, target], 0)[1].values, source.values);
});

test('M7-21 已填案号的完整限定留在原稿，明确本案年份、机构和相邻独立栏仍可分享', () => {
  const lines = ['案号：【案号】', '法院：【法院全称】', '申请人：【姓名】', '被申请人：【姓名】'];
  const source = doc('来源', lines), target = doc('空白', lines);
  const legal = '合成（器材、地址服务）有限公司';
  for (const suffix of ['（案号系另案），（已结）', '系另案案号', '（已结），（案号系另案）', '属于另案案号，(已结)']) {
    const original = ['（2026）合成号' + suffix, '虚拟院即原审法院', '合成甲（本栏系另案申请人）；（自然人）', legal];
    source.values = [...original];
    const result = share([source, target], 0);
    assert.deepEqual(result[0].values, original);
    assert.deepEqual(result[1].values, ['', '', '', legal], suffix);
    assert.equal(compareDocs([source]).flatMap(r => r.items).filter(e => e.reuseNote && !e.key).length, 3);
  }
  source.values = ['（2026）合成号（本案，非另案）', '合成法院', '合成甲', legal];
  assert.deepEqual(share([source, target], 0)[1].values, source.values);
  const scoped = doc('相邻两案', ['【案号】（已结），（案号系另案），本案案号：【案号】', '【法院全称】，另案案号：【案号】']);
  assert.deepEqual(share([source, scoped], 0)[1].values, ['', source.values[0], '合成法院', '']);
});

test('M7-21 无槽说明后的另案标注同时约束批量来源和目标，只补独立本案栏', () => {
  const line = '案号：【案号】（法院收件），（案号系另案）';
  const local = doc('本案', ['案号：【案号】']), foreign = doc('另案', [line]);
  local.values = ['本号'];
  assert.deepEqual(share([local, foreign], 0)[1].values, ['']);
  foreign.values = ['外号'];
  const [original, other] = share([foreign, doc('本案空', local.lines)], 0);
  assert.deepEqual(original.values, ['外号']);
  assert.deepEqual(other.values, ['']);
  const pair = doc('混合', [line + '，本案案号：【案号】']);
  assert.deepEqual(share([local, pair], 0)[1].values, ['', '本号']);
  pair.values = ['外号', '手填本号'];
  assert.deepEqual(share([local, pair], 0)[1].values, pair.values);
});

test('M7-21 手填当前案案号可分享，前案与当前案的原审法院仅保留原稿', () => {
  const lines = ['案号：【案号】', '法院：【法院全称】'];
  const source = doc('手填', lines);
  for (const [suffix, ok] of [['为当前案案号', true], ['系当前案的案号', true], ['为前案案号', false]] as const) {
    const original = ['（2025）合成号' + suffix, '合成院（当前案原审法院）'];
    source.values = [...original];
    const [a, b] = share([source, doc('空白', lines)], 0);
    assert.deepEqual(a.values, original);
    assert.deepEqual(b.values, [ok ? original[0] : '', ''], suffix);
  }
});

test('制表符隔开“被”字的完整身份只与同一角色分享姓名', () => {
  for (const role of ['申请人', '上诉人']) {
    const other = doc('另一方', [role + '：【姓名】']);
    const same = doc('同角色', ['被' + role + '：【姓名】']);
    const tabbed = doc('来源', ['被\t' + role + '\t：【姓名】，住所地：【住所地】。']);
    tabbed.values = ['乙', '示例路'];
    const result = share([tabbed, other, same], 0);
    assert.deepEqual(result[1].values, ['']);
    assert.deepEqual(result[2].values, ['乙']);
    other.values = ['甲'];
    assert.deepEqual(share([other, doc('空稿', tabbed.lines)], 0)[1].values, ['', '']);
  }
});

test('M7-24 同一段的软换行不切断角色，真分段各自识别，逐栏复用双向核对', () => {
  for (const role of ['申请人', '上诉人']) {
    for (const split of ['\n', '\r', '\t', '\n　\t', ' ']) {
      const head = '被' + split + role + split + '：';
      for (const detail of ['，金额：【金额】元。', '，住所地：【住所地】。']) {
        const mixed = doc('来源', [head + '【姓名】' + detail]);
        const opposite = doc('另一方', ['被', role + '：【姓名】']);
        const same = doc('同方', ['被' + role + '：【姓名】']);
        mixed.values = ['乙', detail.includes('金额') ? '120' : '乙街'];
        const result = share([mixed, opposite, same], 0);
        assert.deepEqual(result[1].values, ['']);
        assert.deepEqual(result[2].values, ['乙']);
        assert.deepEqual(compareDocs(result).find(r => r.title === '被' + role + ' · 主体')?.items.map(e => e.value), ['乙', '乙']);
        opposite.values = ['甲'];
        same.values = ['乙'];
        const target = doc('目标', mixed.lines);
        target.values[1] = '手填';
        assert.deepEqual(share([opposite, target], 0)[1].values, ['', '手填']);
        assert.deepEqual(share([same, target], 0)[1].values, ['乙', '手填']);
      }
    }
  }
});

test('姓名与金额同段时，制表符分隔的完整角色只双向分享给同一方', () => {
  for (const role of ['申请人', '上诉人']) {
    const mixed = doc('混合段', ['被\t' + role + '：【姓名】，金额：【金额】元。', '案号：【案号】']);
    mixed.values = ['乙方', '120', '同案003'];
    const other = doc('另一方', [role + '：【姓名】', '案号：【案号】']);
    const same = doc('同角色', ['被' + role + '：【姓名】', '案号：【案号】']);
    const result = share([mixed, other, same], 0);
    assert.deepEqual(result[0].values, ['乙方', '120', '同案003']);
    assert.deepEqual(result[1].values, ['', '同案003']);
    assert.deepEqual(result[2].values, ['乙方', '同案003']);
    const rows = compareDocs(result);
    assert.deepEqual(rows.find(r => r.title === '被' + role + ' · 主体')?.items.map(i => i.value), ['乙方', '乙方']);
    assert.deepEqual(rows.find(r => r.title === role + ' · 主体')?.items.map(i => i.value), ['']);
    const target = doc('空白姓名', mixed.lines);
    target.values[1] = '88';
    other.values = ['甲方', '同案003'];
    same.values = ['乙方', '同案003'];
    assert.deepEqual(share([other, target], 0)[1].values, ['', '88', '同案003']);
    assert.deepEqual(share([same, target], 0)[1].values, ['乙方', '88', '同案003']);
  }
});

test('批量初始化与双向复用均跳过括号内的另案和原审字段，不影响同段本案字段', () => {
  const profile = { court: '本院', caseNumber: '本号' };
  const current = doc('本案', ['法院：【法院全称】', '案号：【案号】']);
  const source = batchDoc(current.item, current.lines, profile);
  for (const line of [
    '原审（法院：【法院全称】，案号：【案号】）',
    '另案(法院：【法院全称】,案号：【案号】)',
    '【法院全称】（系原审法院），【案号】（系原审案号）',
  ]) {
    const other = doc('另案', [line]);
    assert.deepEqual(batchDoc(other.item, other.lines, profile).values, ['', ''], line);
    assert.deepEqual(share([source, other], 0)[1].values, ['', ''], line);
    other.values = ['另院', '另号'];
    assert.deepEqual(share([other, current], 0)[1].values, ['', ''], line);
    const mixed = doc('混合', [line + '，本案案号：【案号】']);
    assert.deepEqual(share([source, mixed], 0)[1].values, ['', '', '本号'], line);
  }
});

test('嵌套异案与同括号多槽不作本案分享来源或目标，独立本案栏仍可分享', () => {
  const source = doc('来源', ['法院：【法院全称】', '案号：【案号】']);
  source.values = ['本院', '本号'];
  for (const line of [
    '【法院全称】（原审法院（全称））和【案号】（系另案案号（已结））',
    '（原审案号：（【案号】），法院：【法院全称】）',
    '【法院全称】（原审法院，案号：【案号】）',
  ]) {
    const target = doc('目标', [line]);
    assert.deepEqual(share([source, target], 0)[1].values, ['', ''], line);
    target.values = ['外一', '外二'];
    assert.deepEqual(share([target, doc('空稿', source.lines)], 0)[1].values, ['', ''], line);
    const mixed = doc('混合', [line + '，本案法院：【法院全称】']);
    assert.deepEqual(share([source, mixed], 0)[1].values, ['', '', '本院'], line);
  }
  const next = doc('后栏另案', ['【法院全称】（原审案号：【案号】）']);
  assert.deepEqual(share([source, next], 0)[1].values, ['本院', '']);
});

test('整段身份与金额不自动复用，红旗涵盖同名异角色和不同案号', () => {
  const a = doc('甲', ['申请人：【姓名】', '【保全金额】', '【案号】']),
    b = doc('乙', ['被申请人：【姓名】', '【请求金额】', '【案号】']);
  a.parties[0] = ['测试方'];
  a.values = ['', '三元', '甲'];
  b.values = ['测试方', '五元', '乙'];
  const rows = compareDocs([a, b]);
  assert(rows.some((r) => r.title === '案号' && r.warning));
  assert(rows.some((r) => r.title === '金额对照' && r.warning));
  assert(rows.some((r) => r.title === '角色变化' && r.warning));
});

test('手填复合姓名只保留原文供对照，独立案号和正常单位名仍可分享', () => {
  const lines = ['原告：【姓名】，住所地：【住所地】，金额：【金额】元。', '案号：【案号】'];
  const a = doc('来源', lines), b = doc('目标', lines);
  const raw = '甲，住所地：虚拟街';
  a.values = [raw, '', '888', '001'];
  const result = share([a, b], 0);
  assert.equal(result[0].values[0], raw);
  assert.deepEqual(result[1].values, ['', '', '', '001']);
  const item = compareDocs(result).find(r => r.title === '原告 · 主体')!.items[0];
  assert.equal(item.value, raw);
  assert.equal(item.conflict, '住所地');
  a.values[0] = '甲，乙科技有限公司';
  assert.equal(share([a, b], 0)[1].values[0], a.values[0]);
});

test('跨稿复用姓名也核对目标稿独有的同段栏位，只跳过冲突值', () => {
  const source = doc('来源', ['原告：【姓名】，住所地：【住所地】，申请金额：【金额】元。', '案号：【案号】']);
  const target = doc('目标', ['合成文书乙', '原告：【姓名】，送达地址：【送达地址】，金额：【金额】元。']);
  const other = doc('含案号', [...target.lines, '案号：【案号】']);
  const raw = '甲，送达地址：虚拟街';
  source.values = [raw, '虚拟街乙', '888', '合成001'];
  target.checked = true;
  other.values[1] = '手填地址';
  const result = share([source, target, other], 0);
  assert.equal(result[0].values[0], raw);
  assert.deepEqual(result[1].values, ['', '', '']);
  assert.equal(result[1].checked, true);
  assert.deepEqual(result[2].values, ['', '手填地址', '', '合成001']);
  for (const name of ['甲', '甲，乙科技有限公司']) {
    source.values[0] = name;
    assert.deepEqual(share([source, target], 0)[1].values, [name, '', '']);
  }
});

test('姓名括注的独立地址不随批量复用写入目标，保留来源手填值、案号和目标地址', () => {
  const source = doc('来源', ['原告：【姓名】，金额：【金额】元。', '案号：【案号】']);
  const target = doc('目标', ['原告：【姓名】，送达地址：【送达地址】。', '案号：【案号】']);
  target.values[1] = '甲街';
  for (const raw of ['甲（送达地址：乙街）', '甲(送达地址:乙街)', '甲（住址：乙街）',
    '甲（曾用名：乙）（送达地址：乙街）', '甲(曾用名:乙)(送达地址:乙街)', '甲（曾用名：乙）(住所地:乙街)']) {
    source.values = [raw, '100', '同案'];
    const result = share([source, target], 0);
    assert.deepEqual(result[0].values, [raw, '100', '同案']);
    assert.deepEqual(result[1].values, ['', '甲街', '同案']);
  }
  source.values[0] = '甲（华南）公司';
  assert.deepEqual(share([source, target], 0)[1].values, ['甲（华南）公司', '甲街', '同案']);
});

test('只要已切换整段身份就跳过整行，不把其他案号当本案案号', () => {
  const a = doc('甲', ['申请人：【姓名】', '【原审案号】']),
    b = doc('乙', ['申请人：【姓名】', '【案号】']);
  a.values = ['原名', '案号'];
  a.parties[0] = ['整段'];
  assert.deepEqual(share([a, b], 0)[1].values, ['', '']);
});

test('M7-23 核对来源及目标各自的独立栏，保留姓名原文和手填地址，仅分享独立案号', () => {
  const a = doc('来源', ['原告：【姓名】，金额：【金额】元', '【案号】']);
  const b = doc('目标', ['原告：【姓名】，住所地：【住所地】，联系部门：【联系部门】', '【案号】']);
  b.values[1] = '甲街';
  for (const value of ['甲（曾用名：乙）住所地：乙街', '甲（住 所 地：乙街）',
    '甲(曾用名:乙)联 系 部 门:财务', '甲【办公地址：乙街】', '甲（曾用名：乙）（住所地）：乙街',
    '甲（经 常 居 住 地）：乙街', '甲／送达地址：乙街', '甲（联系部门）：财务']) {
    a.values = [value, '100', '本号'];
    const docs = share([a, b], 0);
    assert.deepEqual(docs[0].values, [value, '100', '本号']);
    assert.deepEqual(docs[1].values, ['', '甲街', '', '本号']);
  }
});

test('批量离开 dirty 聚合 values、parties 和已核对版本，空白未处理文书不提示', () => {
  const dirty = (batchModel as unknown as { isBatchDraftingDirty?: (docs: ReturnType<typeof doc>[]) => boolean })
    .isBatchDraftingDirty;
  assert.equal(typeof dirty, 'function');
  const blank = doc('空白', ['申请人：【　】', '【案号】']);
  assert.equal(dirty!([blank]), false);
  assert.equal(dirty!([{ ...blank, values: ['甲公司', ''] }]), true);
  assert.equal(dirty!([{ ...blank, parties: { 0: ['甲公司'] } }]), true);
  assert.equal(dirty!([{ ...blank, checked: true }]), true);
});

test('批量逐份生成保留成功文件并展示捕获到的真实 Error.message', async () => {
  const generate = (batchModel as unknown as {
    generateBatchFiles?: (
      docs: ReturnType<typeof doc>[],
      word: (current: ReturnType<typeof doc>) => Promise<File>,
    ) => Promise<(File | string)[]>;
  }).generateBatchFiles;
  assert.equal(typeof generate, 'function');
  const docs = [doc('成功', ['【案号】']), doc('失败', ['【案号】'])];
  const result = await generate!(docs, async (current) => {
    if (current.item.id === '失败') throw new Error('模板第 3 行字段数量不一致');
    return new File(['docx'], '成功-内部草稿.docx');
  });
  assert.ok(result[0] instanceof File);
  assert.equal(result[1], '生成失败：模板第 3 行字段数量不一致');
});

test('docs revision 变化后 deferred 批量旧结果不得替换新编辑', async () => {
  const generate = (batchModel as unknown as {
    generateBatchFiles?: (
      docs: ReturnType<typeof doc>[],
      word: (current: ReturnType<typeof doc>) => Promise<File>,
    ) => Promise<(File | string)[]>;
  }).generateBatchFiles;
  assert.equal(typeof generate, 'function');
  const guard = new RevisionOperationGuard();
  let resolve!: (file: File) => void;
  const pendingFile = new Promise<File>((done) => {
    resolve = done;
  });
  const committed: (File | string)[][] = [];
  let stale = 0;
  const result = runRevisionOperation(
    guard,
    () => generate!([doc('旧稿', ['【案号】'])], () => pendingFile),
    (files) => committed.push(files),
    () => {
      stale++;
    },
  );
  guard.invalidateContent();
  resolve(new File(['旧稿'], '旧稿.docx'));
  assert.equal(await result, 'stale');
  assert.deepEqual(committed, []);
  assert.equal(stale, 1);
});
