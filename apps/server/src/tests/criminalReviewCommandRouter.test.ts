import test from 'node:test';
import assert from 'node:assert/strict';
import { routeCaseCommand } from '../commandRouter.js';

test('明确的刑事阅卷批次命令进入专用 kind，且无结构化范围也不回退全案问答', async () => {
  for (const command of ['刑事阅卷', '开始刑事阅卷', '继续阅卷', '恢复阅卷', '暂停刑事阅卷', '取消刑事阅卷', '刑事阅卷进度']) {
    const route = await routeCaseCommand(command);
    assert.equal(route.kind, 'criminal-review', command);
    assert.equal(route.skillId, 'criminal-review');
  }
});

test('进度与取消快捷命令不会启动一个新批次', async () => {
  assert.equal((await routeCaseCommand('取消刑事阅卷')).action, 'review-controls');
  assert.equal((await routeCaseCommand('刑事阅卷进度')).action, 'review-controls');
  assert.equal((await routeCaseCommand('开始刑事阅卷')).action, 'review-preflight');
});
