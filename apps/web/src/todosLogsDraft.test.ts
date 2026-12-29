import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateDraftController } from './privateDrafts';

test('待办与日志 AI 发送只结清原版本，失败和飞行中新输入都不得被清空', async () => {
  const settlements: any[] = [];
  const controller = createPrivateDraftController({ kind: 'todos-ai', subjectKey: 'case-a|default', editorId: 'editor-a',
    load: async () => null,
    save: async input => ({ ...input.draft, version: input.expectedVersion + 1 }) });
  await controller.start({ text: '' });
  controller.update({ text: '待办原指令' });
  await controller.flush();
  const revision = controller.getState().localRevision;
  controller.setOperationId('op-ai');
  controller.update({ text: '第四段新输入' });
  assert.equal(await controller.settle('submitted', revision, async (id, input) => {
    settlements.push({ id, input });
    return { state: 'submitted', version: 2 };
  }), false);
  assert.equal(controller.getPayload().text, '第四段新输入');
  assert.equal(settlements.length, 0);

  const failed = createPrivateDraftController({ kind: 'logs-ai', subjectKey: 'case-a|default', editorId: 'editor-b',
    load: async () => null,
    save: async () => { throw new Error('offline'); } });
  await failed.start({ text: '' });
  failed.update({ text: '日志失败卡原文' });
  await failed.flush();
  assert.equal(failed.getState().dirty, true);
  assert.equal(failed.getPayload().text, '日志失败卡原文');
});
