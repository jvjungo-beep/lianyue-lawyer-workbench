import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('27a 编辑、列表与保全派生均明确仅记录，未承诺主动推送', () => {
  const editor = fs.readFileSync(new URL('./components/DeadlineEditorModal.tsx', import.meta.url), 'utf8');
  const panel = fs.readFileSync(new URL('./components/DeadlinesPanel.tsx', import.meta.url), 'utf8');
  const actions = fs.readFileSync(new URL('./components/DeadlineItemActions.tsx', import.meta.url), 'utf8');
  assert.match(editor, /目前不保证桌面通知或定时推送/);
  assert.match(panel, /仅记录，未承诺主动推送/);
  assert.match(actions, /目前不保证桌面通知或定时推送/);
  assert.doesNotMatch(editor, /Notification\.requestPermission|new Notification/);
});
