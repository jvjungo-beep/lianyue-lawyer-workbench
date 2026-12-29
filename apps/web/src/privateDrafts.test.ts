import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateDraftController } from './privateDrafts';

test('加载慢时用户新输入不被旧回包覆盖，保存串行且只确认实际版本', async () => {
  let resolveLoad: ((value: any) => void) | undefined;
  const writes: any[] = [];
  const controller = createPrivateDraftController({ kind: 'command', subjectKey: 'case-a|default', editorId: 'editor-a',
    load: () => new Promise((resolve) => { resolveLoad = resolve; }),
    save: async (input) => { writes.push(input); return { ...input.draft, version: writes.length }; } });
  const loading = controller.start({ text: '服务器旧稿' });
  controller.update({ text: '用户先写的新稿' });
  resolveLoad?.({ draft: { draftId: 'd1', kind: 'command', subjectKey: 'case-a|default', editorId: 'server', version: 4, payload: { text: '服务器旧稿' }, state: 'editing', updatedAt: 't1' } });
  await loading;
  assert.deepEqual(controller.getPayload(), { text: '用户先写的新稿' });
  await controller.flush();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].expectedVersion, 0, '用户先于恢复输入时不得覆盖同业务键服务器稿，应另存冲突副本');
  assert.equal(writes[0].draftId !== 'd1', true);
});

test('保存失败保留 dirty 与当前窗口警示，重试沿用已确认版本', async () => {
  let fail = true;
  const controller = createPrivateDraftController({ kind: 'profile', subjectKey: 'case-a|profile', editorId: 'e1',
    load: async () => null,
    save: async (input) => { if (fail) throw new Error('offline'); return { ...input.draft, version: 1 }; } });
  await controller.start({ text: '' });
  controller.update({ text: '未保存' });
  await controller.flush();
  assert.equal(controller.getState().dirty, true);
  assert.equal(controller.getState().memoryOnly, true);
  fail = false;
  await controller.flush();
  assert.equal(controller.getState().dirty, false);
  assert.equal(controller.getState().savedVersion, 1);
});
