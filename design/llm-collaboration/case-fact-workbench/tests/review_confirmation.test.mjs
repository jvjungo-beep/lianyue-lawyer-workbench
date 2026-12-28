import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// 运行本地静态脚本中的实际表单逻辑，不启动服务或浏览器。
function form() {
  const elements = new Map();
  const element = () => ({ value: '', checked: false, focus() {}, setAttribute() {}, appendChild() {},
    addEventListener() {}, classList: { toggle() {}, remove() {}, add() {} } });
  const get = id => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const posts = [];
  const context = {
    document: { getElementById: get, createElement: element, createTextNode: element },
    fetch: async (url, options) => {
      if (options.method === 'POST') posts.push(url);
      throw new Error('offline');
    }
  };
  const source = readFileSync(new URL('../app/static/app.js', import.meta.url), 'utf8');
  const init = source.indexOf('  if (document.readyState ===');
  assert.ok(init > 0);
  runInNewContext(source.slice(0, init) +
    '  Object.assign(globalThis, { state, renderReview, submitReview });})();', context);
  Object.assign(context.state, { selectedCaseId: 'A', overview: { case: { can_edit: true } },
    tables: { revision_id: 'R1', sealed: false } });
  context.renderReview();
  const reviewer = get('reviewer-input');
  const confirm = get('review-confirm');
  reviewer.value = '合成核对员';
  confirm.checked = true;
  return { ...context, reviewer, confirm, posts };
}

test('同一修订刷新保留复核信息，案件、修订、权限或封存状态改变即失效', () => {
  for (const change of [
    s => { s.selectedCaseId = 'B'; }, s => { s.tables.revision_id = 'R2'; },
    s => { s.overview.case.can_edit = false; }, s => { s.tables.sealed = true; },
    s => { s.tables = null; }, s => { s.tablesError = '读取失败'; }
  ]) {
    const { state, renderReview, reviewer, confirm } = form();
    state.tables = { ...state.tables };
    renderReview();
    assert.equal(reviewer.value, '合成核对员');
    assert.equal(confirm.checked, true);
    change(state);
    renderReview();
    assert.equal(reviewer.value, '');
    assert.equal(confirm.checked, false);
  }
});

test('新修订到达尚未重绘时点击提交不会发送旧确认', async () => {
  const { state, submitReview, reviewer, confirm, posts } = form();
  state.tables = { revision_id: 'R2', sealed: false, people: [], events: [] };
  await submitReview({ preventDefault() {} });
  assert.deepEqual(posts, []);
  assert.equal(reviewer.value, '');
  assert.equal(confirm.checked, false);
});
