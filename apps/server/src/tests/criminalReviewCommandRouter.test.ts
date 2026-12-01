import test from 'node:test';
import assert from 'node:assert/strict';
import { routeCaseCommand } from '../commandRouter.js';

test('明确的刑事阅卷批次命令进入专用 kind，且无结构化范围也不回退全案问答', () => {
  for (const command of ['刑事阅卷', '开始刑事阅卷', '继续阅卷', '恢复阅卷', '暂停刑事阅卷', '取消刑事阅卷', '刑事阅卷进度']) {
    const route = routeCaseCommand(command);
    assert.equal(route.kind, 'criminal-review', command);
    assert.equal(route.skillId, 'criminal-review');
  }
});

test('阅卷相关普通分析问答仍走模型，不被批次命令劫持', () => {
  for (const command of ['分析这份讯问笔录的矛盾', '阅卷笔录里有哪些证据漏洞', '刑事阅卷笔录能否作为辩护依据？', '审查起诉书有哪些形式瑕疵']) {
    assert.equal(routeCaseCommand(command).kind, 'assistant', command);
  }
});
