import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerHooks } from 'node:module';
import type { Item } from './api/templateCenter';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.css')) {
      return { url: 'data:text/javascript,export default {};', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const centerPromise = import('./components/drafting/TemplateCenter');

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  },
});

type FillProps = {
  item: Item;
  lines: string[];
  current: null;
  close: () => void;
  memory: { scope: string; entries: [] };
};

async function exportedFill() {
  const center = await centerPromise;
  const Fill = (center as unknown as { Fill?: React.ComponentType<FillProps> }).Fill;
  assert.equal(typeof Fill, 'function', '真实 Fill 消费者应可独立 SSR 验证');
  return Fill!;
}

async function renderFill(item: Item, lines: string[] = ['事实与理由：【　】']) {
  const Fill = await exportedFill();
  return renderToStaticMarkup(
    React.createElement(Fill, {
      item,
      lines,
      current: null,
      close: () => {},
      memory: { scope: '', entries: [] },
    }),
  );
}

const item = (docType: Item['docType'], name: string): Item => ({
  id: docType + '-template',
  name,
  category: '测试',
  count: 1,
  docType,
});

test('Fill SSR 只按 Item.docType 显示专项名称与核对，显示文件名不能覆盖判型', async () => {
  const preserve = await renderFill(item('preserve', '我的普通格式.docx'));
  assert.match(preserve, /诉中财产保全申请书/);
  assert.match(preserve, /仅限诉中财产保全/);

  const withdraw = await renderFill(item('withdraw', '申请书（申请诉讼财产保全用）'));
  assert.match(withdraw, /撤诉申请书 · 撤回起诉/);
  assert.match(withdraw, /仅用于撤回起诉/);
  assert.doesNotMatch(withdraw, /仅限诉中财产保全/);

  const other = await renderFill(item('other', '申请书（申请诉讼财产保全用）'));
  assert.doesNotMatch(other, /仅限诉中财产保全/);
  assert.match(other, /已核对本份文书的主体、内容及用途/);
});

test('Fill SSR 对一行多个不同角色禁止整段 parties，单行同角色保留原能力', async () => {
  const multiple = await renderFill(item('other', '民事起诉状'), ['原告：【　】；被告：【　】']);
  assert.match(multiple, /aria-label="原告姓名 1"/);
  assert.match(multiple, /aria-label="被告姓名 2"/);
  assert.doesNotMatch(multiple, /单位 \/ 多主体整段填写/);

  const single = await renderFill(item('other', '民事起诉状'), ['原告：【　】']);
  assert.match(single, /单位 \/ 多主体整段填写/);
});

test('导入文书类型控件提供自动识别与律师明确确认选项', async () => {
  const center = await centerPromise;
  const Control = (center as unknown as {
    ImportDocTypeSelect?: React.ComponentType<{ value: string; onChange: (value: string) => void }>;
  }).ImportDocTypeSelect;
  assert.equal(typeof Control, 'function');
  const html = renderToStaticMarkup(
    React.createElement(Control!, { value: 'withdraw', onChange: () => {} }),
  );
  assert.match(html, /aria-label="导入文书类型"/);
  assert.match(html, /按官方模板自动识别/);
  assert.match(html, /诉中财产保全/);
  assert.match(html, /撤回起诉/);
  assert.match(html, /其他文书/);
  assert.match(html, /value="withdraw" selected=""/);
});
