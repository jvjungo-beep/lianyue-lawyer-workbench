import test from 'node:test';
import assert from 'node:assert/strict';
import { extractHearing } from '../hearingCandidate.js';
import { extractPreservationExpiries } from '../preservationCandidate.js';

const hearing = (text: string) => extractHearing([{ pageNumber: 1, text }]);
const expiries = (text: string) => extractPreservationExpiries([{ pageNumber: 1, text }]);

test('公开开庭按安排语境识别，排除签发、取消和既往叙述', () => {
  const scheduled = '本院定于2027年3月1日9时公开开庭审理本案。';
  assert.equal(hearing(scheduled)?.eventTime, '09:00');
  assert.equal(hearing(scheduled.replace('公开', ''))?.eventDate, '2027-03-01');
  assert.equal(hearing('本院定于2027年3月1日9时开庭，特发出本通知。')?.eventTime, '09:00');
  assert.equal(hearing('开庭通知书 开庭日期：2027年3月1日')?.eventDate, '2027-03-01');
  assert.equal(hearing('开庭时间：2027年3月1日（传票此前已发出）')?.eventDate, '2027-03-01');
  assert.equal(hearing('开庭时间待定，签发日期：2027年3月1日'), undefined);
  assert.equal(hearing('开庭通知书\n签发日期：2027年3月1日'), undefined);
  assert.equal(hearing('开庭通知书\n2027年3月1日'), undefined);
  assert.equal(hearing('本院于2027年3月1日公开开庭审理本案。'), undefined);
  assert.equal(hearing('本院已于2027年3月1日召开庭前会议。'), undefined);
  assert.equal(hearing('庭前会议已于2027年3月1日召开。'), undefined);
  assert.equal(hearing(scheduled + '\n本次开庭现已取消。'), undefined);
  assert.equal(hearing(scheduled + '本次开庭已取消。现定于2027年4月8日另行开庭。')?.eventDate, '2027-04-08');
});

test('M6-53 引文接合排期动词内的软换行，保留日期和改期依据的原始折行', () => {
  const when = '2027 年 4 月\n3 日 09:30';
  const where = '合成法院第六法庭';
  for (const verb of ['定', '将', '安排']) {
    const text = `法庭调查${verb} \r\n  于 ${when} 在${where}进行`;
    const page = { pageNumber: 3, text: '通知。' + text + '。请按时到庭。' };
    const candidate = extractHearing([page]);
    assert.equal(candidate?.quote, `法庭调查${verb}于 ${when} 在${where}进行`);
    assert.equal(candidate?.sourceLabel, '第3页');
    assert.equal(candidate?.eventDate, '2027-04-03');
    assert.equal(candidate?.eventTime, '09:30');
    assert.equal(candidate?.place, where);
    const change = '本次法庭调查\n时间调整至：\n2027年4月8日10时';
    assert.equal(hearing(text + '。' + change + '。')?.quote, change);
  }
});

test('跨行通知、传票时间及具体到庭事项保留各自名称', () => {
  const meeting = hearing('法庭调查定\n于 2027 年 3 月 1 日 09:30 在示例法院第六法庭进\n行。');
  assert.equal(meeting?.title, '法庭调查');
  assert.equal(meeting?.eventTime, '09:30');
  assert.match(meeting?.place || '', /第六法庭/);
  assert.equal(hearing('传票\n应到时间 2027 年 3 月 1 日 14:30')?.eventTime, '14:30');
  for (const title of ['庭前会议', '听证', '庭询']) {
    const candidate = hearing(`本院定于2027年3月1日9时举行${title}。`);
    assert.equal(candidate?.eventType, '开庭');
    assert.equal(candidate?.title, title);
  }
});

test('M6-54 提出申请后独立裁定约束各项财产，请求法院裁定仍是未决请求', () => {
  const court = '合成市云湖区人民法院';
  const header = court + '\n申请人甲于2028年1月12日向本院';
  const bank = '冻结被申请人乙银行存款，期限至2028年3月10日';
  const house = '查封被申请人乙房产，期限至2028年4月19日';
  for (const sep of ['，', '\n', '，\n', '\r\n  ']) {
    for (const actor of ['本院', '人民法院', '合成省雪松市中级人民法院']) {
      const issued = actor + '现裁定如下：\n' + bank + '\n' + house;
      const title = actor.endsWith('中级人民法院') ? actor : court;
      for (const filing of ['提出申请', '递交书面申请', '提\n出申\n请', '提出\n申请', '提\n交书面\n申请', '递交\n申请后']) {
        const text = header + filing + sep + issued;
        const rows = expiries(text);
        assert.deepEqual(rows.map(r => [r.eventDate, r.propertySummary, r.preservationCourt]),
          [['2028-03-10', '银行存款', title], ['2028-04-19', '不动产', title]], text);
        assert.ok(rows.every(r => text.includes(r.quote) && !r.quote.includes('申请人甲')));
      }
      for (const request of ['请求', '提出申请，请求', '提交材料后请求', '申请', '请求：', '提出申请：']) {
        const text = header + request + sep + actor + '裁定' + bank;
        assert.deepEqual(expiries(text), [], text);
      }
    }
  }
});

test('M6-54 主体和申请动作分开，未实施的请求不生成到期日', () => {
  const end = '，期限至2028年4月19日';
  for (const prefix of ['申请人甲申请\n', '申请人民法院', '申请人甲请求', '申请人甲依法申请', '拟', '请']) {
    assert.deepEqual(expiries(prefix + '查封乙方房产' + end), [], prefix);
  }
  const measure = '另对被申请人房产采取查封措施' + end;
  assert.deepEqual(expiries(measure + '，并补交财产保全申请材料，补件期限至2028年3月10日'), expiries(measure));
  assert.deepEqual(expiries('申请人撤回保全申请，本院另对被申请人乙方房产予以查封' + end).map(e => e.eventDate), ['2028-04-19']);
  for (const court of ['本院根据申请人的申请依法', '本院裁定准许申请人甲的保全申请，', '本院已']) {
    const text = '请补交保全材料，' + court + '查封被申请人房产' + end + '并对申请人存款予以冻结，至2028年3月10日';
    const measures = expiries(text);
    assert.deepEqual(measures.map(e => [e.eventDate, e.propertySummary]), [
      ['2028-04-19', '不动产'], ['2028-03-10', '银行存款']
    ], text);
    assert.doesNotMatch(measures[0].quote, /补交|存款/);
    assert.doesNotMatch(measures[1].quote, /房产/);
  }
});

test('M6-54 请求跨行延续到并列事项，独立裁定另起，不将申请句写成法院名', () => {
  const house = '查封被申请人乙名下房产，期限至2028年4月19日';
  const bank = '冻结被申请人乙银行存款，期限至2028年3月10日';
  for (const lead of ['请求：\n', '请求法院\n', '申请人民法院\n', '请求\n人民法院：\n', '请求人民法院\r\n依法', '申\n请人民法院\n', '申请人民\n法院\n', '请求\n人民法院依法']) {
    const request = '申请人甲' + lead + house;
    assert.deepEqual(expiries(request), [], lead);
    assert.deepEqual(expiries(request + '，\n同时' + bank), [], lead);
    for (const sep of ['，', '\n', '。\n']) {
      const found = expiries(request + sep + '本院已' + bank);
      assert.equal(found.length, 1, lead);
      assert.equal(found[0].eventDate, '2028-03-10');
      assert.equal(found[0].propertySummary, '银行存款');
      assert.equal(found[0].quote, '本院已' + bank);
      assert.equal(found[0].preservationCourt, undefined);
    }
  }
  const [issued] = expiries('合成南区人民法院\n申请人甲请求：\n' + house + '。\n本院裁定：\n' + bank);
  assert.equal(issued.preservationCourt, '合成南区人民法院');
  assert.equal(issued.quote, bank);
});

test('撤销只回指对应庭期，改期只采用明确给出的新日期和时间', () => {
  const scheduled = '本院定于2027年3月1日9时公开开庭审理本案。';
  const cancelled = scheduled + '因故取消本次开庭。';
  assert.equal(hearing(cancelled), undefined);
  for (const tail of ['并将另行通知。', '（以新通知为准）。', '！']) {
    assert.equal(hearing(scheduled + '本次开庭已取消' + tail), undefined);
    assert.equal(hearing(scheduled + '因故取消本次开庭' + tail), undefined);
  }
  assert.equal(hearing(cancelled + '现定于2027年4月8日另行开庭。')?.eventDate, '2027-04-08');
  assert.equal(hearing(scheduled + '因故取消本次听证。')?.eventDate, '2027-03-01');
  assert.equal(hearing(scheduled + '取消提交材料的要求。')?.eventDate, '2027-03-01');
  assert.equal(hearing(scheduled + '因故取消本次开庭材料的提交要求。')?.eventDate, '2027-03-01');
  const original = '原定于2027年3月1日9时开庭，现改期至';
  const changed = hearing(original + '2027年4月8日14时开庭。');
  assert.equal(changed?.eventDate, '2027-04-08');
  assert.equal(changed?.eventTime, '14:00');
  assert.equal(hearing(original + '另行通知。'), undefined);
  assert.equal(hearing(original + '4月8日开庭。'), undefined);
  assert.equal(hearing('请于2027年3月1日前提交开庭材料。'), undefined);
  assert.equal(hearing('开庭时间：2027年3月1日9时（传票已于上周发出）。')?.eventTime, '09:00');
});

test('同项撤销允许标点和折行，别项撤销及延期申请不影响原到庭安排', () => {
  const scheduled = '本院定于2027年4月3日9时开庭审理';
  for (const clause of ['因故，取消本次开庭', '本次开庭，因故取消', '本次开庭\n已取消', '本次开庭审理\n已取消', '取消\n本次开庭']) {
    assert.equal(hearing(scheduled + '。' + clause + '。'), undefined);
    const next = hearing(scheduled + '。' + clause + '。现改期至2027年4月8日10时开庭审理。');
    assert.equal(next?.eventDate, '2027-04-08');
    assert.equal(next?.eventTime, '10:00');
    assert.doesNotMatch(next?.quote || '', /4月3日/);
  }
  for (const clause of ['取消本次庭前会议', '取消\n本次庭前会议', '因故，取消本次听证', '本次庭前会议，因故取消',
    '取消提前提交材料的要求', '请勿提交延期申请', '本次开庭延期申请已收到']) {
    for (const separator of ['。', '，']) {
      const first = hearing(scheduled + separator + clause + '。');
      assert.equal(first?.eventDate, '2027-04-03', clause);
      assert.equal(first?.title, '开庭');
    }
  }
  for (const change of ['现改期至', '本次开庭延期至']) {
    assert.equal(hearing(scheduled + '。' + change + '2027年4月8日9时。')?.eventDate, '2027-04-08');
    assert.equal(hearing(scheduled + '。' + change + '4月8日9时。'), undefined);
  }
  assert.equal(hearing('现改期至2027年4月8日9时。'), undefined);
  const across = extractHearing([
    { pageNumber: 1, text: scheduled + '。' },
    { pageNumber: 2, text: '本次开庭已取消。现改期至2027年4月8日9时开庭审理。' }
  ]);
  assert.equal(across?.sourcePage, 2);
  assert.equal(across?.eventDate, '2027-04-08');
});

test('开庭时间或日期改期后只取新安排，取消庭前提交要求仍保留原庭期', () => {
  const first = '本院定于2027年4月3日9时开庭审理。';
  for (const name of ['本次开庭时间', '本次开庭日期']) {
    for (const link of ['', '，', '\n']) {
      assert.equal(hearing(first + name + link + '已取消。'), undefined);
      for (const change of ['改期至2027年4月8日9时。', '已取消。现改期至2027年4月8日9时开庭审理。']) {
        const candidate = hearing(first + name + link + change);
        assert.equal(candidate?.eventDate, '2027-04-08', name + link + change);
        assert.equal(candidate?.eventTime, '09:00');
        assert.match(candidate?.quote || '', /4月8日/);
        assert.doesNotMatch(candidate?.quote || '', /4月3日/);
      }
    }
  }
  for (const clause of ['取消开庭前提交材料的要求', '取消本次开庭前提交材料的要求', '取消开庭前递交证据的要求',
    '本次庭前会议时间已取消', '本次开庭时间延期申请已收到']) {
    assert.equal(hearing(first + clause + '。')?.quote, first.slice(0, -1), clause);
  }
});

test('接收申请、提交材料的日期不生成到庭候选，实际举行安排保留', () => {
  for (const kind of ['听证', '庭前会议', '法庭调查', '开庭', '庭询']) {
    for (const paperwork of ['提交' + kind + '证据材料', '收到' + kind + '申请', '接收申请' + kind + '的函件']) {
      assert.equal(hearing('本院于2027年4月3日' + paperwork + '。'), undefined);
    }
    const scheduled = hearing('本院定于2027年4月3日9时举行' + kind + '，请提交听证材料。');
    assert.equal(scheduled?.eventDate, '2027-04-03');
    assert.equal(scheduled?.title, kind);
  }
});

test('同页完整项和换行项均保留，表格按各自财产取明示到期日', () => {
  const a = '冻结银行存款，期限至2027年1月1日。';
  const b = '查封房屋，期限至\n2027年1月1日。';
  assert.deepEqual(expiries(a + '\n' + b).map(e => [e.eventDate, e.propertySummary]), [
    ['2027-01-01', '银行存款'], ['2027-01-01', '不动产']
  ]);
  const table = '查封、冻结财产\n银行存款 2026-01-10 一年 2027-01-10（已解除）。\n车辆 2026-02-01\n三年 2029-02-01。';
  assert.deepEqual(expiries(table).map(e => e.eventDate), ['2029-02-01']);
  assert.deepEqual(expiries(a + '\n' + table).map(e => e.eventDate), ['2027-01-01', '2029-02-01']);
});

test('保全明示起止期只续接本条未完日期，不拼接下一财产或下一句', () => {
  const bank = '冻结银行存款，期限自2026年1月1日\n起至2027年1月1日。';
  const house = '查封房屋，期限自\n2026年1月1日至2028年1月1日。';
  for (const wording of [house, house.replace('自\n', '\n自')]) {
    assert.deepEqual(expiries(bank + '\n' + wording).map(e => [e.eventDate, e.propertySummary]), [
      ['2027-01-01', '银行存款'], ['2028-01-01', '不动产']
    ]);
  }
  const start = '查封房屋，期限自2026年1月1日';
  assert.deepEqual(expiries(start + '。\n起至2028年1月1日。'), []);
  assert.deepEqual(expiries(start + '\n车辆起至2028年1月1日。'), []);
  assert.deepEqual(expiries(start + '\n冻结银行存款，期限至2027年1月1日。').map(e => e.propertySummary), ['银行存款']);
  assert.equal(expiries('查封房屋，期限至2028年1月1日，请补交材料。')[0]?.eventDate, '2028-01-01');
});

test('保全折行只连接本项措施或补交动作，邻接的完整合法项保留', () => {
  const bank = '冻结甲银行账户，冻结期限至2027年4月3日。';
  const house = '查封乙房产\n期限自2026年4月8日起至2027年4月8日。';
  for (const text of [house, house.replace('期限自', '查封期限自'), house.replace('期限自2026年4月8日起', '查封期限')]) {
    const items = expiries(bank + text);
    assert.deepEqual(items.map(e => [e.eventDate, e.propertySummary]), [
      ['2027-04-03', '银行存款'], ['2027-04-08', '不动产']
    ]);
    assert.match(items[1].quote, /乙房产/);
    assert.doesNotMatch(items[1].quote, /银行/);
  }
  for (const request of ['请补交\n保全申请材料', '请补正\n保全申请书', '请提交\n保全材料', '请补交保全\n申请材料']) {
    const items = expiries(request + '，期限至2027年4月1日。' + bank);
    assert.deepEqual(items.map(e => e.eventDate), ['2027-04-03']);
  }
  assert.deepEqual(expiries('查封乙房产。\n期限自2026年4月8日起至2027年4月8日。'), []);
});

test('保全表格不跨已完项目取财产，相同日期和种类仍按各自对象留引句', () => {
  const row = '2026年4月8日 一年 2027年4月8日';
  const rows = ['冻结甲银行账户', row, '查封乙房产', row, '扣押丙车辆', row];
  const items = expiries(rows.join('\n'));
  assert.deepEqual(items.map(item => item.propertySummary), ['银行存款', '不动产', '车辆']);
  assert.doesNotMatch(items[1].quote, /银行/);
  assert.doesNotMatch(items[2].quote, /房产/);
  const accounts = expiries(['冻结甲银行账户', '账户内的存款', row, '冻结乙银行账户', '账户内的存款', row].join('\n'));
  assert.equal(accounts.length, 2);
  assert.match(accounts[0].quote, /甲银行/);
  assert.match(accounts[1].quote, /乙银行/);
  const other = expiries('冻结甲银行账户，期限一年。\n查封其他财产\n' + row);
  assert.equal(other[0].propertySummary, undefined);
  assert.doesNotMatch(other[0].quote, /银行/);
});

test('同一明示区间核对起始日，正文允许同日且不影响相邻合法项或仅到期日', () => {
  const valid = '冻结甲银行账户，期限至2027年4月3日。';
  for (const start of ['2028年4月8日', '2028年2月31日']) {
    for (const separator of ['，', '\n']) {
      const invalid = '查封乙房产' + separator + '期限自' + start + '起至2027年4月8日。';
      for (const text of [invalid + valid, valid + invalid, invalid.replace('起至', '\n起至') + valid]) {
        assert.deepEqual(expiries(text).map(item => item.eventDate), ['2027-04-03']);
      }
    }
  }
  assert.deepEqual(expiries('查封房屋\n期限自2027年4月8日起至2027年4月8日。').map(e => e.eventDate), ['2027-04-08']);
  assert.deepEqual(expiries('冻结甲银行账户\n2028年4月8日 一年 2027年4月8日'), []);
});

test('明示起止日之间的逗号和折行不跳过起点，财产保全申请的补交动作保持关联', () => {
  const house = '查封乙房产，期限至2027年4月8日。';
  const bank = '冻结甲银行账户，冻结期限自';
  const valid = expiries(house);
  assert.deepEqual(valid.map(item => [item.eventDate, item.propertySummary]), [['2027-04-08', '不动产']]);
  for (const separator of ['，', '，\n', ',', ',\r\n']) {
    const end = '起' + separator + '至2027年4月3日。';
    for (const start of ['2027年2月31日', '2028年4月3日']) {
      assert.deepEqual(expiries(bank + start + end + house), valid);
    }
    assert.deepEqual(expiries(bank + '2027年4月3日' + end + house).map(item => item.eventDate),
      ['2027-04-03', '2027-04-08']);
  }
  for (const link of ['', '\n', '\r\n  ']) {
    assert.deepEqual(expiries('请补交' + link + '财产保全申请材料，期限至2027年4月3日。' + house), valid);
  }
});

test('保全候选排除程序性日期和期限推算，定位保留文本行段', () => {
  for (const text of ['补交保全申请材料的期限延长至2027年4月1日。', '保全申请材料的补交期限延长至2027年4月1日。', '冻结银行存款，期限一年。', '冻结期限至2027年2月30日。']) {
    assert.deepEqual(expiries(text), []);
  }
  const page = { pageNumber: 2, text: '查封房屋，期限至2027年5月2日。' };
  assert.equal(extractPreservationExpiries([{ ...page, locatorType: 'line_range', startLine: 18, endLine: 23 }])[0].sourceLabel, '第18至23行');
  assert.equal(extractPreservationExpiries([{ ...page, locatorType: 'line_range' }])[0].sourceLabel, '行号待核');
  assert.equal(extractPreservationExpiries([{ ...page, locatorType: 'document_structure' }])[0].sourceLabel, '第2段');
  assert.equal(extractPreservationExpiries([page])[0].sourceLabel, '第2页');
});

test('M6-53 同一庭次连续变更、夹地点后撤销、再确定，只引用当前安排', () => {
  const first = '本院定于2027年4月3日9时开庭审理。';
  const place = '开庭地点为第六法庭。';
  for (const change of ['变更为', '调整为', '改为', '改期至：', '已改期至\n']) {
    const next = first + place + '本次开庭时间' + change + '2027年4月8日10时。';
    assert.equal(hearing(next)?.eventDate, '2027-04-08');
    assert.equal(hearing(next)?.eventTime, '10:00');
    const last = next + '现调整为2027年4月9日15时。';
    assert.equal(hearing(last)?.eventDate, '2027-04-09');
    assert.doesNotMatch(hearing(last)?.quote || '', /4月[38]日/);
    for (const stop of ['本次开庭时间现予取消。', '因工作安排，本次开庭已取消。', '开庭时间另行通知。', '本次开庭改期至：4月10日。']) {
      assert.equal(hearing(last + place + stop), undefined, stop);
      assert.equal(hearing(last + stop + '现定于2027年5月1日开庭。')?.eventDate, '2027-05-01');
    }
  }
  for (const other of ['本次庭前会议现予取消。', '取消开庭前提交材料的要求。', '提交材料时间调整为2027年4月8日。', '开庭地点变更为第三法庭。']) {
    assert.equal(hearing(first + place + other)?.eventDate, '2027-04-03');
  }
  const changed = extractHearing([
    { pageNumber: 1, text: first + place },
    { pageNumber: 2, text: '本次开庭时间调整为2027年4月8日。', locatorType: 'line_range', startLine: 5, endLine: 6 }
  ]);
  assert.equal(changed?.sourceLabel, '第5至6行');
  assert.equal(changed?.sourcePage, 2);
});

test('M6-53 改期后同句或下句取消、庭次折行只保留最后有效安排', () => {
  const arranged = '本院定于2028年3月14日上午9时开庭审理。';
  const amended = arranged + '本次开庭时间改期至：2028年3月16日';
  for (const cancellation of [
    '，后因故取消本次开庭。', '。本次开庭因审判工作安排取消。',
    '。关于本案，本院决定取消本次开庭。', '，随后本院决定取消该次开庭。',
    '。本次开庭因工作安排，现予取消。', '。本院现决定取消本次开庭。'
  ]) {
    assert.equal(hearing(amended + cancellation), undefined, cancellation);
    assert.equal(hearing(amended + cancellation + '现重新定于2028年3月19日10时开庭。')?.eventDate, '2028-03-19');
  }
  for (const folded of ['本次开庭\n时间调整为', '本次开庭日\n期改为', '现将本次开庭\n时间调整至：\n']) {
    const result = hearing(arranged + folded + '2028年3月16日10时。');
    assert.equal(result?.eventDate, '2028-03-16', folded);
    assert.ok(result?.quote.includes(folded));
    assert.equal(result?.eventTime, '10:00');
    assert.doesNotMatch(result?.quote || '', /3月14/);
  }
  for (const other of ['本院决定取消本次庭前会议。', '本次开庭因故取消提前提交材料的要求。',
    '后因故取消本次开庭前提交证据的要求。', '原告因工作安排申请取消本次开庭。']) {
    assert.equal(hearing(arranged + other)?.eventDate, '2028-03-14', other);
  }
});

test('M6-53 同名不同庭次的变更或取消按序号关联，折行日期仍可核实', () => {
  const two = '第一次开庭时间为2027年4月3日。第二次开庭时间为2027年4月10日。';
  assert.equal(hearing(two + '取消第二次开庭。')?.eventDate, '2027-04-03');
  assert.equal(hearing(two + '第一次开庭已取消。')?.eventDate, '2027-04-10');
  assert.equal(hearing(two + '第一次开庭改期至：2027年\n4月5日。')?.eventDate, '2027-04-05');
  assert.equal(hearing('法庭调查定\n于 2027 年 4 月\n3 日 10:00 在合成第六法庭进\n行。')?.place, '合成第六法庭');
});

test('M6-54 期限从、期限为和冒号区间核对两端，换行不串同页财产', () => {
  const house = '查封乙房产，期限至2027年4月8日。';
  const expected = expiries(house);
  for (const start of ['自', '从', '为', '：', '为自', '为从']) {
    for (const date of ['2028年4月3日', '2027年2月30日']) {
      const invalid = '冻结甲银行账户，冻结期限' + start + date + '起至2027年4月3日。';
      assert.deepEqual(expiries(invalid + house), expected, invalid);
      assert.deepEqual(expiries(house + invalid.replace('冻结期限', '\n冻结期限').replace('起至', '起，\n至')), expected);
    }
    const same = '冻结甲银行账户\n期限' + start + '\n2027年4月3日至2027年4月3日。';
    assert.deepEqual(expiries(same + house).map(e => [e.eventDate, e.propertySummary]), [
      ['2027-04-03', '银行存款'], ['2027-04-08', '不动产']
    ]);
    assert.deepEqual(expiries(same.replace('至2027年4月3日', '至2027年2月30日')), []);
  }
});

test('M6-54 起算修饰不能遮住非法或倒序起点，补件及担保文书不计措施', () => {
  const house = '查封乙方房产，期限至2028年4月19日。';
  const bank = '冻结甲银行存款，冻结期限为：从';
  const expected = expiries(house);
  for (const suffix of ['开始', '（含）', '起算，', '起（含）', '（含当日）起算，\n', '开始计算', '(含)', '零时起', '上午十时起计算', '开始执行（含首日）']) {
    const end = suffix + '至2028年3月10日止。';
    for (const start of ['2029年3月9日', '2027年2月30日']) {
      assert.deepEqual(expiries(bank + start + end + house), expected, suffix);
    }
    const valid = bank + '2028年2月29日' + end;
    const found = expiries(valid + house);
    assert.deepEqual(found.map(e => e.eventDate), ['2028-03-10', '2028-04-19'], suffix);
    assert.equal(found[0].quote, valid.slice(0, -1));
  }
  for (const document of ['财产保全申请的补件', '财产保全担保函的提交', '请补交以下材料：\n1.财产保全担保书，',
    '提交下列材料：\n一、财产保全担保函，', '请提交材料：\n（一）财产保全申请书；\n（二）财产保全担保函，']) {
    const note = document + '期限至2028年3月10日';
    assert.deepEqual(expiries(note + '。' + house), expected, note);
    assert.deepEqual(expiries(note + '，另' + house).map(e => e.eventDate), ['2028-04-19']);
  }
  assert.deepEqual(expiries('财产保全申请获准，' + house), expected);
});

test('M6-54 跨行申请材料截止时间不当作措施期限，同日两个真实对象保留各自出处', () => {
  const valid = '查封乙房产，期限至2027年4月8日，冻结丙账户，期限至2027年4月8日。';
  const expected = expiries(valid);
  assert.deepEqual(expected.map(item => item.propertySummary), ['不动产', '银行存款']);
  for (const request of ['请补交财产\n保全申请材料', '请补交以下\n财产保全申请材料', '请递交财产保全申请材料',
    '请补正财产保全\n申请书', '请提交以下财产\n保全申请书', '请补交财产保全申请\n材料']) {
    for (const link of ['。', '，', '\n']) {
      assert.deepEqual(expiries(request + '，期限至2027年4月3日' + link + valid), expected, request);
    }
  }
});

test('M6-54 本院独立采取措施与补交事项分开，裸自、从区间两端均核验', () => {
  const request = '请补交财产保全申请材料';
  const expiry = '期限至2028年4月19日';
  const home = '查封乙方房产，' + expiry;
  const expected = ['2028-04-19'];
  for (const action of ['本院依法查封乙方房产，查封', '另对乙方房产采取查封措施，', '本院现决定对乙方房产予以查封，']) {
    for (const separator of ['，', ',', '。', '\n']) {
      const measures = expiries(request + separator + action + expiry + '。');
      assert.deepEqual(measures.map(e => e.eventDate), expected);
      assert.equal(measures[0].propertySummary, '不动产');
      assert.doesNotMatch(measures[0].quote, /补交/);
    }
  }
  for (const prefix of ['自', '从', '\n自']) {
    for (const start of ['2029年3月9日', '2027年2月29日', '2028年3月10日']) {
      const bank = '冻结甲银行存款，' + prefix + start + '（含）\n至2028年3月10日（含）';
      const both = start === '2028年3月10日';
      for (const text of [bank + '，同时' + home, home + '，本院依法' + bank]) {
        const measures = expiries(text + '。');
        assert.deepEqual(measures.map(e => e.eventDate).sort(), both ? ['2028-03-10', ...expected] : expected, text);
        const house = measures.find(e => e.propertySummary === '不动产')!;
        assert.doesNotMatch(house.quote, /存款/);
      }
    }
  }
  assert.deepEqual(expiries(request + '，另对本案财产保全申请补件，期限至2028年4月19日。'), []);
});

test('M6-54 同句并列财产在同日仍分两项，引用恢复原文折行', () => {
  const a = '冻结甲银行存款(尾号1234)，冻结期限从2027年4月3日起，\n至2027年4月8日';
  for (const b of ['并查封乙房产，期限至2027年4月8日', '，乙房产查封期限至2027年4月8日']) {
    const items = expiries(a + b + '。');
    assert.deepEqual(items.map(item => item.propertySummary), ['银行存款', '不动产']);
    assert.equal(items[0].quote, a);
    assert.match(items[1].quote, /乙房产/);
    assert.doesNotMatch(items[1].quote, /银行/);
  }
});

test('M6-54 法院另行实施的措施不受前项请求约束，法院作为请求对象时不生成到期日', () => {
  const name = '合成市云湖区人民法院', header = name + '\n';
  const house = '查封被申请人甲的房产，期限至2028年4月19日';
  const bank = '冻结被申请人甲的银行存款，期限至2028年3月10日';
  const request = '申请人乙请求人民法院\n' + house;
  for (const actor of [name, '人民法院', '本院', '法院']) {
    for (const before of [request + '，', request + '\n同时', '申请人乙向本院申请保全\n', '申请人乙请求查封房产，']) {
      const text = header + before + actor + '已' + bank;
      const rows = expiries(text);
      assert.deepEqual(rows.map(r => [r.eventDate, r.propertySummary, r.preservationCourt]),
        [['2028-03-10', '银行存款', name]], text);
      assert.ok(text.includes(rows[0].quote));
      assert.ok(rows[0].quote.includes(actor + '已' + bank));
      assert.doesNotMatch(rows[0].quote, /请求|房产/);
    }
    for (const prefix of ['申请人乙请求', '申请人乙请求：\n', '申请人乙请求\n']) {
      const text = prefix + actor + '依法' + house + '，同时' + bank;
      assert.deepEqual(expiries(text), [], text);
    }
  }
  const other = '合成省南城市中级人民法院';
  for (const action of [other + '已', other + '\n已', other.replace('南城', '南\n城') + '已', other + '已\n']) {
    const text = header + request + '，同时' + action + bank + '，并' + house;
    const rows = expiries(text);
    assert.deepEqual(rows.map(r => [r.eventDate, r.preservationCourt]), [['2028-03-10', other], ['2028-04-19', other]], text);
    assert.ok(rows[0].quote.includes(action + bank));
    assert.ok(rows.every(r => text.includes(r.quote)));
  }
  for (const title of ['附件', '银行存款']) {
    const [entry] = expiries(title + '\n' + name + '已' + house);
    assert.equal(entry.preservationCourt, name);
    assert.equal(entry.propertySummary, '不动产');
    assert.equal(entry.quote, name + '已' + house);
  }
  for (const actor of ['本院已经', '人民法院已于2027年3月10日', name + '已经']) {
    const [entry] = expiries(name + '民事裁定书\n' + request + '，' + actor + bank);
    assert.equal(entry.eventDate, '2028-03-10');
    assert.equal(entry.preservationCourt, name);
  }
  const [issued] = expiries('申请人乙请求\n' + name + '依法' + house + '，本院已' + bank);
  assert.equal(issued.preservationCourt, undefined);
});

test('M6-54 申请日期和软换行不结束请求，已实施的相邻措施仍各取本项期限', () => {
  const court = '合成市云湖区人民法院';
  const bank = '冻结被申请人乙银行存款，期限至2028年3月10日';
  const house = '查封乙名下房产，期限至2028年4月19日';
  const when = '于2027年11月19日';
  for (const [lead, action] of [
    ['请求', court + '依法' + bank], [when + '请求', court + '依法' + bank],
    [when + '请求：', court + '裁定' + bank], ['请求' + when, court + '依法' + bank],
    ['请求：于2027-11-19前', court + '裁定' + bank], ['请求' + court + when, bank],
    [when + '请求人民法院', bank], [when + '请求', when + bank]
  ]) {
    for (const fold of ['', '\n', '\r\n  ']) {
      const request = '申请人甲' + lead + fold + action;
      assert.deepEqual(expiries(request), [], request);
      assert.deepEqual(expiries(request + '，\n同时' + house), [], request);
      for (const text of [request + '，' + court + '已' + house, court + '已' + house + '，' + request]) {
        const rows = expiries(text);
        assert.deepEqual(rows.map(r => [r.eventDate, r.propertySummary, r.preservationCourt, r.quote]),
          [['2028-04-19', '不动产', court, court + '已' + house]], text);
      }
    }
  }
  const active = court + '已于2027年11月19日' + bank;
  for (const filing of ['向本院申请保全', '向本院提出申请', '提出财产保全请求']) {
    for (const separator of ['，', '\n']) {
      const text = '申请人甲' + when + filing + separator + active;
      assert.deepEqual(expiries(text), expiries(active), text);
    }
  }
});
