import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('27a 编辑、列表与保全派生均明确仅记录，未承诺主动推送', () => {
  const editor = fs.readFileSync(new URL('./components/DeadlineEditorModal.tsx', import.meta.url), 'utf8');
  const panel = fs.readFileSync(new URL('./components/DeadlinesPanel.tsx', import.meta.url), 'utf8');
  const actions = fs.readFileSync(new URL('./components/DeadlineItemActions.tsx', import.meta.url), 'utf8');
  for (const source of [editor, panel, actions]) {
    assert.match(source, /提前天数仅作工作台记录和查看。目前不保证桌面通知或定时推送，请另行安排提醒。/);
    assert.doesNotMatch(source, /Notification\.requestPermission|new Notification/);
  }
  assert.doesNotMatch(panel, /仅记录，未承诺主动推送<\/span>/, '列表不能只显示缩略说明而省略完整边界');
});
