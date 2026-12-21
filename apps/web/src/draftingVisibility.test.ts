import test from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.css')) return { url: 'data:text/javascript,export default {};', shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

function StatefulDraft() {
  const [text] = useState('未保存材料与候选');
  return React.createElement('span', null, text);
}

test('Word/历史覆盖层只隐藏而不卸载有状态草稿子树', async () => {
  const revision = await import('./components/drafting/Revision');
  const Visibility = (revision as unknown as {
    DraftingVisibility?: React.ComponentType<{ hidden: boolean; children?: React.ReactElement }>;
  }).DraftingVisibility;
  assert.equal(typeof Visibility, 'function');
  const html = renderToStaticMarkup(
    React.createElement(
      Visibility!,
      { hidden: true },
      React.createElement('section', { style: { color: 'red' } }, React.createElement(StatefulDraft)),
    ),
  );
  assert.match(html, /未保存材料与候选/);
  assert.match(html, /hidden=""/);
  assert.match(html, /display:none/);
  assert.match(html, /color:red/);

  const visible = renderToStaticMarkup(
    React.createElement(Visibility!, { hidden: false }, React.createElement('section', null, React.createElement(StatefulDraft))),
  );
  assert.doesNotMatch(visible, /display:none/);
  assert.match(visible, /未保存材料与候选/);
});
