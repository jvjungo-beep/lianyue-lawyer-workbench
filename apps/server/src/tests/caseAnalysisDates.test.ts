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
