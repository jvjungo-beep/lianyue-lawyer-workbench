import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyUniversalInput, routeUniversalInput } from './universalInput';

test('法院短信、电子送达和法院送达链接进入短信收件链', () => {
  const courtMessages = [
    '【东莞市中级人民法院】您有（2026）粤1971民初123号案件文书送达，请点击查收。',
    '法院短信：您有新的应诉材料，请登录电子送达平台查收。',
    '（2026）粤0307民初50070号案件电子送达，请打开 https://service.example.cn/doc 查看。',
    'https://zxfw.court.gov.cn/gsfwpt/delivery/example'
  ];
  for (const content of courtMessages) {
    assert.equal(classifyUniversalInput(content), 'court_sms', content);
  }
});

test('短信分流不依赖日志署名，普通日志没有署名时仍停止提交', () => {
  assert.deepEqual(routeUniversalInput('【人民法院】您有案件文书送达，请查收。', false), {
    kind: 'intake', request: { kind: 'court-sms', text: '【人民法院】您有案件文书送达，请查收。' }
  });
  assert.deepEqual(routeUniversalInput('今天整理本案代理意见。', false), { kind: 'requires-author' });
  assert.deepEqual(routeUniversalInput('今天整理本案代理意见。', true), { kind: 'work-log' });
});
test('普通法院工作记录、案号记录和一般网页仍属于工作日志', () => {
  const workLogs = [
    '今天到东莞市中级人民法院参加开庭，庭后已与客户沟通。',
    '已收到法院开庭通知，明天上午到庭并再次核对授权材料。',
    '（2026）粤0307民初50070号案件今天完成答辩状并提交法院。',
    '今天已完成（2026）粤0307民初50070号案件电子送达，并向客户报告。',
    '今天收到法院短信并核对送达材料，已向客户说明。',
    '查看 https://example.com/meeting 的会议纪要并整理待办。',
    'https://example.com/plain-link'
  ];
  for (const content of workLogs) {
    assert.equal(classifyUniversalInput(content), 'work_log', content);
  }
});
