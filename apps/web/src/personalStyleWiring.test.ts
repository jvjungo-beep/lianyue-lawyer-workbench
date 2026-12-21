import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.css')) return { url: 'data:text/javascript,export default {};', shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

test('坏 localStorage 下 PersonalStyle 真实 SSR 初始化不白屏并保留会话作者', async () => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      throw new DOMException('storage denied', 'SecurityError');
    },
  });
  const { PersonalStyle } = await import('./components/drafting/PersonalStyle');
  let html = '';
  assert.doesNotThrow(() => {
    html = renderToStaticMarkup(
      React.createElement(PersonalStyle, {
        kind: '律师函',
        draft: '',
        original: '',
        context: '',
        edits: '',
        apply: () => {},
        pending: true,
      }),
    );
  });
  assert.match(html, /个人写作风格 · 我的风格/);
  assert.match(html, /<select aria-label="风格作者"[^>]*disabled=""/);
});
