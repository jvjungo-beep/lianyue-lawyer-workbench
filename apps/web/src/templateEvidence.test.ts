import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evidence, rank, grouped, roleAt, confirmedFieldKey, nameFieldConflict, evidenceReviewReducer, type EvidenceReviewState,
} from './templateEvidence';
import { confirmedSourceMatches, fieldsFor, sourceScopeMatches } from './templateCenter';
const src = [{ name: '材料', text: '〔第 2 页〕 甲公司与乙公司，案号001，备选号002' }];
test('reject invented quotes and ungrounded values, never copy guessed dates', () => {
  const rows = [
    { index: 0, value: '001', source: 0, quote: '案号001' },
    { index: 0, value: '003', source: 0, quote: '案号001' },
    { index: 0, value: '001', source: 0, quote: '案号003' },
    { index: 1, value: '001', source: 0, quote: '案号001' },
  ];
  const hits = evidence(JSON.stringify(rows), src, ['案号', '年']);
  assert.equal(hits.length, 1);
  assert.match(hits[0].location, /2/);
  assert.equal(grouped([...hits, { ...hits[0], value: '002' }])[0].conflict, true);
});
test('document specific ranking and strict roles', () => {
  assert.ok(rank('撤回起诉', '和解协议.pdf') > rank('撤回起诉', '其他.pdf'));
  assert.equal(roleAt('被申请人：【姓名】'), '被申请人');
  assert.equal(roleAt('申请人（签名或者盖章）'), '');
});

test('混合段逐栏取完整角色，制表符不把长角色截成另一方，也不放宽签名和角色后缀', () => {
  for (const role of ['被申请人', '被上诉人', '原告', '申请执行人']) {
    const head = role.split('').join('\t') + '\t:';
    const line = head + '【姓名】，金额：【金额】元。';
    assert.equal(roleAt(line), role);
    const fields = fieldsFor([line]);
    assert.deepEqual(fields.map(f => f.role), [role, '']);
    assert.equal(confirmedFieldKey(fields, 0, {}, '乙'), role + '/姓名');
    assert.equal(confirmedFieldKey(fields, 1, {}, '120'), '');
  }
  const pair = fieldsFor(['申请人：【姓名】及被\t申请人：【姓名】，金额：【金额】元。']);
  assert.deepEqual(pair.map(f => f.role), ['申请人', '被申请人', '']);
  for (const head of ['再审被\t申请人：', '被\t上诉人（签名）：', '反诉原\t告：', '委托代理人：']) {
    assert.equal(fieldsFor([head + '【姓名】，金额：【金额】元。'])[0].reuseKey, '', head);
  }
});
test('整段身份不按姓名记忆，逐栏确认的姓名和同次填入的独立字段可复用', () => {
  const fields = fieldsFor(['原告：【姓名】，住所地：【住所地】', '案号：【案号】']);
  const parties = { 0: ['甲，住所地：虚构甲路'] };
  assert.equal(confirmedFieldKey(fields, 0, parties, '甲'), '');
  assert.equal(confirmedFieldKey(fields, 0, parties, '甲，住所地：虚构甲路'), '');
  assert.equal(confirmedFieldKey(fields, 2, parties, '001'), '案号');
  assert.equal(confirmedFieldKey(fields, 0, {}, '甲'), '原告/姓名');
});

test('M7-22 空着第二人也不把首人记为唯一主体，其他角色、案号和机构名称不受影响', () => {
  for (const sep of ['以及', '（自然人）、（法人）', ' (自然人) 以及 ( 法人 ) ']) {
    const fields = fieldsFor(['原告：【姓名】' + sep + '【单位名称】，被告：【姓名】', '【案号】']);
    assert.deepEqual(fields.map(f => f.role), ['原告', '原告', '被告', '']);
    assert.equal(confirmedFieldKey(fields, 0, {}, '甲'), '');
    assert.equal(confirmedFieldKey(fields, 2, {}, '乙（设备、材料）公司'), '被告/姓名');
    assert.equal(confirmedFieldKey(fields, 3, {}, '本号'), '案号');
  }
});

test('姓名夹带独立栏位不能按姓名记忆，带标点的完整单位名和其他栏位不受影响', () => {
  const fields = fieldsFor(['原告：【姓名】，住所地：【住所地】，金额：【金额】元。']);
  for (const value of ['甲，住所地：虚拟街', '甲; 住所地 : 虚拟街', '甲\n电话：123', '甲，金额：888元'])
    assert.equal(confirmedFieldKey(fields, 0, {}, value), '', value);
  for (const value of ['甲', '甲，乙科技有限公司', '例示公司, Ltd.', '住所地咨询有限公司'])
    assert.equal(confirmedFieldKey(fields, 0, {}, value), '原告/姓名', value);
  const pure = fieldsFor(['原告：【姓名】，住所地：【住所地】']);
  assert.equal(confirmedFieldKey(pure, 1, {}, '虚拟街，电话：123'), '原告/住所地');
  const single = fieldsFor(['原告：【　】']);
  assert.equal(confirmedFieldKey(single, 0, {}, '甲，住所地：虚拟街'), '');
});

test('只拦截括号内明确标注的独立身份或同段栏位，保留公司名和整段身份', () => {
  const fields = fieldsFor(['原告：【姓名】，送达地址：【送达地址】，金额：【金额】元。']);
  for (const [raw, label] of [
    ['甲（住所地：示例街）', '住所地'],
    ['甲(送达地址:乙街)', '送达地址'],
    ['甲（华南）公司（送达地址 ： 乙街）', '送达地址'],
    ['甲（金额：100元）', '金额'],
    ['甲（曾用名：乙）（送达地址：乙街）', '送达地址'],
    ['甲(曾用名:乙)(住所地:乙街)', '住所地'],
    ['甲（曾用名：乙）(说明:华南)（电话：123）', '电话'],
  ]) {
    assert.equal(nameFieldConflict(fields, 0, raw), label);
    assert.equal(confirmedFieldKey(fields, 0, {}, raw), '');
  }
  for (const name of ['甲（华南）公司', '甲(华南)有限公司', '甲（地址咨询）公司', '甲（说明：华南）公司',
    '甲（曾用名：乙）（华南）公司', '甲（曾用名：乙）(说明:华南)公司']) {
    assert.equal(nameFieldConflict(fields, 0, name), '');
    assert.equal(confirmedFieldKey(fields, 0, {}, name), '原告/姓名');
  }
  const pure = fieldsFor(['原告：【姓名】，住所地：【住所地】']);
  const raw = '甲（住所地：示例街）';
  assert.equal(confirmedFieldKey(pure, 0, { 0: [raw] }, raw), '');
  const amount = fieldsFor(['原告：【姓名】，金额：【金额（元）】']);
  for (const value of ['甲，金额（元）：100', '甲（金额（元）：100）', '甲（曾用名：乙）（金额（元）：100）'])
    assert.equal(nameFieldConflict(amount, 0, value), '金额（元）');
});
test('证据提取失败保留旧候选、勾选和理由，成功空结果可以明确清空', () => {
  const old: EvidenceReviewState = {
    materialKey: 'material-v1',
    sources: src,
    hits: [{ index: 0, source: 0, value: '001', quote: '案号001', location: '材料' }],
    picks: [0],
    reason: '旧理由',
    picksRevision: 0,
  };
  assert.equal(evidenceReviewReducer(old, { type: 'extract/failed' }), old);
  assert.equal(evidenceReviewReducer(old, { type: 'reason/failed' }), old);
  const cleared = evidenceReviewReducer(old, { type: 'extract/succeeded', materialKey: 'material-v1', hits: [] });
  assert.deepEqual(cleared.hits, []);
  assert.deepEqual(cleared.picks, []);
  assert.equal(cleared.reason, '');
  assert.equal(cleared.sources, old.sources);
});

test('M7-23 地址标签内的软空白、右括号和相邻说明不让整串进入姓名候选或记忆', () => {
  const fields = fieldsFor(['原告：【姓名】，金额：【金额（元）】']);
  for (const [value, label] of [
    ['甲（曾用名：乙）住所地：乙街', '住所地'],
    ['甲(曾用名:乙)送 达 地 址 :乙街', '送达地址'],
    ['甲（住　所\t地：乙街）', '住所地'],
    ['甲【地址：乙街】', '地址'],
    ['甲（曾用名：乙）【办 公 地 址】：乙街', '办公地址'],
    ['甲（曾用名：乙）金 额（元）：200', '金额（元）'],
  ]) {
    const material = [{ name: '材料', text: value }];
    const json = JSON.stringify([{ index: 0, value, quote: value, source: 0 }]);
    assert.equal(nameFieldConflict(fields, 0, value), label, value);
    assert.equal(confirmedFieldKey(fields, 0, {}, value), '');
    assert.deepEqual(evidence(json, material, ['姓名', '金额（元）'], fields), []);
  }
  const pure = fieldsFor(['原告：【姓名】，住所地：【住所地】']);
  const raw = '甲（华南）公司，住 所 地：甲街';
  const rows = ['甲（设备、材料）有限公司', '甲（说明：华南）公司', raw].map(value => ({ value, quote: value, source: 0, index: 0 }));
  rows.push({ value: '甲街', quote: raw, source: 0, index: 1 });
  const material = [{ name: '材料', text: rows.map(r => r.quote).join('\n') }];
  const labels = pure.map(f => f.label);
  assert.deepEqual(evidence(JSON.stringify(rows), material, labels, pure).map(h => h.value),
    ['甲（设备、材料）有限公司', '甲（说明：华南）公司', '甲街']);
  assert.deepEqual(evidence(JSON.stringify(rows), material, labels, pure, i => i === 0).map(h => h.value),
    rows.map(r => r.value));
});

test('M7-24 直接标有相对方角色的原文不作本方姓名候选，保留同角色原文', () => {
  const fields = fieldsFor(['申请人：【姓名】', '被申请人：【姓名】']);
  const text = '被\n申请人：乙';
  const raw = JSON.stringify([0, 1].map(index => ({ index, value: '乙', quote: '乙', source: 0 })));
  assert.deepEqual(evidence(raw, [{ text, name: '材料' }], ['姓名', '姓名'], fields).map(h => h.index), [1]);
});

test('M7-23 圆括号标注、斜线和经常居住地不得作为姓名提取、记忆或恢复旧来源', () => {
  const lines = ['申请人：【姓名】，金额：【金额（元）】'];
  const fields = fieldsFor(lines);
  for (const [value, expected] of [
    ['甲（曾用名：乙）（住所地）：丙街', '住所地'],
    ['甲（住址）:丙街', '住址'],
    ['甲(住 所 地 ) :丙街', '住所地'],
    ['甲（曾用名：乙）／住所地：丙街', '住所地'],
    ['甲/送 达 地址：丙街', '送达地址'],
    ['甲（曾用名：乙）经常居住地：丙街', '经常居住地'],
    ['甲（经常 居 住 地）：丙街', '经常居住地'],
    ['甲（金额（元））：100', '金额（元）'],
    ['合成（光学、机械）有限公司', ''],
    ['合成（地址咨询）有限公司', ''],
    ['合成（说明：华南）公司', ''],
  ]) {
    const text = '申请人：' + value;
    const old = { key: '申请人/姓名', value, text, quote: text, docId: '材料', location: '页' };
    assert.equal(nameFieldConflict(fields, 0, value), expected, value);
    assert.equal(confirmedFieldKey(fields, 0, {}, value), expected ? '' : old.key);
    const raw = JSON.stringify([{ index: 0, source: 0, quote: text, value }]);
    assert.equal(evidence(raw, [{ name: '材料', text }], ['姓名'], fields).length, expected ? 0 : 1);
    for (const origin of [undefined, { lines, index: 0 }])
      assert.equal(confirmedSourceMatches({ ...old, origin }, text, fields, 0), !expected, value);
  }
});

test('M7-24 序号、性别注记与连写姓名标签保留完整角色，提取与旧来源不得串方', () => {
  const raw = JSON.stringify([{ index: 0, source: 0, quote: '乙', value: '乙' }]);
  for (const role of ['申请人', '上诉人']) {
    for (const [same, other] of [[role, '被' + role], ['被' + role, role]]) {
      const soft = same.split('').join('\n');
      for (const head of ['（二）' + soft + '：', '(2) ' + same + ':', '2. ' + soft + '（女）：',
        same + '姓名：', soft + '：姓名：', soft + '（自然人，男）姓名：']) {
        const text = '〔第 1 页〕\n' + head + '乙';
        assert.equal(fieldsFor([head + '【姓名】，金额：【金额】元。'])[0].reuseKey, same + '/姓名', head);
        for (const name of [same, other]) {
          const lines = [name + '：【姓名】'];
          const fields = fieldsFor(lines);
          const old = { text, quote: '乙', value: '乙', key: fields[0].reuseKey, docId: '一', location: '页' };
          assert.equal(evidence(raw, [{ text, name: '材料' }], ['姓名'], fields).length, Number(name === same), head);
          for (const origin of [undefined, { lines, index: 0 }])
            assert.equal(confirmedSourceMatches({ ...old, origin }, text, fields, 0), name === same, head);
        }
      }
    }
  }
  for (const head of ['再审申请人姓名：', '（二）反诉原告：', '申请人（签字）：', '被申请人姓名：委托代理人：'])
    assert.equal(fieldsFor([head + '【姓名】'])[0].role, '', head);
});

test('M7-21 候选含括号年份时从末尾核对案别，确认与旧来源同样判断', () => {
  const lines = ['案号：【案号】'], fields = fieldsFor(lines);
  for (const suffix of ['（本栏系另案案号）', '（案号系另案）（已结）', '（注，原审案号（民事））。', '（本案）', '']) {
    const value = '（2026）合成号' + suffix, text = '案号：' + value;
    const old = { key: '案号', value, text, quote: text, docId: '旧', location: '页' };
    const ok = !suffix || suffix === '（本案）';
    assert.equal(sourceScopeMatches(fields[0], text, old), ok, value);
    assert.equal(confirmedFieldKey(fields, 0, {}, value), ok ? '案号' : '', value);
    for (const origin of [undefined, { lines, index: 0 }])
      assert.equal(confirmedSourceMatches({ ...old, origin }, text, fields, 0), ok, value);
  }
});

test('M7-21 括注之间的标点和直接案别判断不因截取范围改变，重读有无坐标的来源都复核', () => {
  const lines = ['案号：【案号】'], fields = fieldsFor(lines);
  const number = '（2026）合成民初78号';
  for (const suffix of ['（案号系另案），（已结）', '（已结）；(该案号系原审案号)', '系另案案号',
    '（案号系另案）（已结）', ' 即 原 审 案 号（民事）', '（已结），本栏为另案案号', '，系另案案号。', '系非本案案号',
    '（案号系另案） 、（说明（抄件））']) {
    const text = '案号：' + number + suffix;
    for (const value of [number, number + suffix]) {
      const old = { key: '案号', value, text, quote: text, docId: '旧', location: '页' };
      assert.equal(sourceScopeMatches(fields[0], text, old), false, text);
      if (value !== number) assert.equal(confirmedFieldKey(fields, 0, {}, value), '', text);
      for (const origin of [undefined, { lines, index: 0 }])
        assert.equal(confirmedSourceMatches({ ...old, origin }, text, fields, 0), false, text);
    }
  }
  for (const value of [number, number + '（本案，非另案）', number + '（已结），（本案）', number + '系本案案号']) {
    const text = '案号：' + value + '，原审法院：合成法院。';
    const old = { key: '案号', value, text, quote: text, docId: '本案', location: '页' };
    assert.equal(confirmedFieldKey(fields, 0, {}, value), '案号');
    assert(confirmedSourceMatches(old, text, fields, 0), text);
  }
});

test('M7-21 来源的无槽说明与独立栏分开，注前、注中及整值提取均按原文重核', () => {
  const lines = ['案号：【案号】'], fields = fieldsFor(lines);
  const number = '（2025）合成民初78号';
  for (const [note, tail, ok] of [
    ['（法院收件）', '，（案号系另案）', false], ['(法院全称待核)', '；本栏为原审案号', false],
    ['（法院收件）', '，（案号系当前案）', true], ['（法院收件）', '；（原审）法院：合成法院', true],
    ['（法院收件）', '（原审法院：合成院）（系原审）', true],
  ] as const) {
    const text = '案号：' + number + note + tail;
    const values = [number, number + note];
    if (!tail.includes('：')) values.push(number + note + tail);
    for (const value of values) {
      const old = { key: '案号', value, text, quote: text, docId: '旧', location: '页' };
      assert.equal(sourceScopeMatches(fields[0], text, old), ok, text);
      for (const origin of [undefined, { lines, index: 0 }])
        assert.equal(confirmedSourceMatches({ ...old, origin }, text, fields, 0), ok, text);
    }
  }
});

test('M7-21 当前案和前案按完整案别判断，整值、截取与旧来源保持一致', () => {
  const lines = ['案号：【案号】'], fields = fieldsFor(lines);
  const number = '（2025）合成民初78号';
  for (const [suffix, ok] of [
    ['为当前案案号', true], ['系当前案的案号', true], ['（当前案，非前案）', true], ['为本案案号', true],
    ['为前案案号', false], ['系非当前案的案号', false], ['（当前案原审案号）', false],
  ] as const) {
    const text = '案号：' + number + suffix;
    assert.equal(fieldsFor([lines[0] + suffix])[0].caseField, ok, suffix);
    for (const value of [number, number + suffix]) {
      const old = { key: '案号', value, text, quote: text, docId: '旧', location: '页' };
      assert.equal(sourceScopeMatches(fields[0], text, old), ok, text);
      for (const origin of [undefined, { lines, index: 0 }])
        assert.equal(confirmedSourceMatches({ ...old, origin }, text, fields, 0), ok, text);
    }
  }
});

test('M7-21/24 紧邻角色的案别限定不能丢失，材料中的角色标签也不属于姓名', () => {
  const lines = ['申请人：【姓名】'];
  const fields = fieldsFor(lines);
  for (const prefix of ['本案', '（本案）', '当前案', '（二）本案', '本案（二）']) {
    for (const role of ['申\n请人', '被\n申请人']) {
      const text = prefix + role + '：乙';
      for (const value of ['乙', text]) {
        const raw = JSON.stringify([{ index: 0, source: 0, quote: text, value }]);
        const matches = value === '乙' && role === '申\n请人';
        const old = { key: '申请人/姓名', docId: '一', text, value, quote: text, location: '页' };
        assert.equal(evidence(raw, [{ name: '材料', text }], ['姓名'], fields, () => true).length, Number(matches), text);
        for (const origin of [undefined, { lines, index: 0 }])
          assert.equal(confirmedSourceMatches({ ...old, origin }, text, fields, 0), matches, text);
      }
    }
  }
  const hit = { value: '乙', quote: '申请人：乙' };
  for (const prefix of ['另案', '（另案）', '原审', '本案', '（本案）']) {
    const [field] = fieldsFor([prefix + lines[0]]);
    assert.equal(field.role, '申请人');
    assert.equal(sourceScopeMatches(field, hit.quote, hit), prefix.includes('本案'));
    assert.equal(field.reuseKey, prefix.includes('本案') ? '申请人/姓名' : '');
  }
  assert.deepEqual(fieldsFor(['另案（申请人：【姓名】，被申请人：【姓名】），本案申请人：【姓名】'])
    .map(f => [f.role, f.reuseKey]), [['申请人', ''], ['被申请人', ''], ['申请人', '申请人/姓名']]);
  assert.deepEqual(fieldsFor(['另案申请人：【姓名】，本案被申请人：【姓名】']).map(f => f.reuseKey), ['', '被申请人/姓名']);
  assert.deepEqual(fieldsFor(['另案申请人：【姓名】（另案），被申请人：【姓名】']).map(f => f.reuseKey), ['', '']);
});

test('材料实际变化使旧候选引用失效，迟到的旧材料结果不得写回', () => {
  const old: EvidenceReviewState = {
    materialKey: 'material-v1',
    sources: src,
    hits: [{ index: 0, source: 0, value: '001', quote: '案号001', location: '材料' }],
    picks: [0],
    reason: '旧理由',
    picksRevision: 0,
  };
  assert.equal(evidenceReviewReducer(old, { type: 'materials/changed', materialKey: 'material-v1', sources: src }), old);
  const changed = evidenceReviewReducer(old, {
    type: 'materials/changed',
    materialKey: 'material-v2',
    sources: [{ name: '新材料', text: '新正文' }],
  });
  assert.deepEqual(changed, { materialKey: 'material-v2', sources: [{ name: '新材料', text: '新正文' }], hits: [], picks: [], reason: '', picksRevision: 1 });
  const stale = evidenceReviewReducer(changed, {
    type: 'extract/succeeded',
    materialKey: 'material-v1',
    hits: old.hits,
  });
  assert.equal(stale, changed);
  const fresh = evidenceReviewReducer(changed, { type: 'extract/succeeded', materialKey: 'material-v2', hits: old.hits });
  assert.equal(fresh.hits, old.hits);
  assert.deepEqual(fresh.picks, []);
  assert.equal(fresh.reason, '');
});

test('证据勾选变化会清除基于旧勾选生成的理由', () => {
  const old: EvidenceReviewState = { materialKey: 'v1', sources: [], hits: [], picks: [0], reason: '旧理由', picksRevision: 0 };
  assert.deepEqual(evidenceReviewReducer(old, { type: 'picks/changed', picks: [1] }), { ...old, picks: [1], reason: '', picksRevision: 1 });
  assert.equal(evidenceReviewReducer(old, { type: 'reason/succeeded', materialKey: 'v1', picksRevision: 0, reason: '新理由' }).reason, '新理由');
});
