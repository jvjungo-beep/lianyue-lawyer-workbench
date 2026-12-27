import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerHooks } from 'node:module';
import type { BatchDoc } from './draftBatch';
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
  batch?: BatchDoc;
  finish?: (doc: BatchDoc) => void;
  pending?: boolean;
};

async function exportedFill() {
  const center = await centerPromise;
  const Fill = (center as unknown as { Fill?: React.ComponentType<FillProps> }).Fill;
  assert.equal(typeof Fill, 'function', '真实 Fill 消费者应可独立 SSR 验证');
  return Fill!;
}

async function renderFill(
  item: Item,
  lines: string[] = ['事实与理由：【　】'],
  options: Pick<FillProps, 'batch' | 'pending'> = {},
) {
  const Fill = await exportedFill();
  return renderToStaticMarkup(
    React.createElement(Fill, {
      item,
      lines,
      current: null,
      close: () => {},
      memory: { scope: '', entries: [] },
      batch: options.batch,
      finish: options.batch ? () => {} : undefined,
      pending: options.pending,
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

test('Fill SSR 对无分隔或“及”连接的相邻多角色同样禁止整段 parties', async () => {
  for (const line of ['原告：【　】被告：【　】', '原告：【　】及被告：【　】']) {
    const html = await renderFill(item('other', '民事起诉状'), [line]);
    assert.match(html, /aria-label="原告姓名 1"/);
    assert.match(html, /aria-label="被告姓名 2"/);
    assert.doesNotMatch(html, /单位 \/ 多主体整段填写/);
  }
});

test('Fill 整段入口和核对文本都保留混合段的非身份字段', async () => {
  const { paragraphs } = await import('./draftAudit');
  const template = item('other', '虚构文书');
  const mixed = '原告：【姓名】，申请金额：【金额】元。';
  const batch = { item: template, lines: [mixed], values: ['甲', ''], parties: { 0: ['历史身份'] }, checked: false };
  const html = await renderFill(template, [mixed], { batch });
  assert.match(html, /aria-label="金额 2"/);
  assert.match(html, /尚余 1 项/);
  assert.deepEqual(paragraphs([mixed], batch.values, batch.parties), ['原告：甲，申请金额：【金额】元。']);
  for (const line of [mixed, '原告：【姓名】、原告：【姓名】', '原告 ：【姓名】', '原告：【金额】',
    '原告：【姓名】，其他事项', '原告：【姓名】，委托代理人：【姓名】']) {
    assert.doesNotMatch(await renderFill(template, [line]), /单位 \/ 多主体整段填写/, line);
  }
  assert.match(await renderFill(template, ['原告：【姓名】，住所地：【住所地】，身份证号码：【　】。']),
    /单位 \/ 多主体整段填写/);
});

test('Fill 仅在纯身份段兼容角色头制表符，逐栏审校仍保留原分隔', async () => {
  const { paragraphs } = await import('./draftAudit');
  const template = item('other', '合成模板');
  for (const head of ['原\t告：', '原告\t：', '原告：\t']) {
    const line = head + '【姓名】，住所地：【住所地】。';
    const html = await renderFill(template, [line]);
    assert.match(html, /单位 \/ 多主体整段填写/);
    assert.ok(html.includes(head));
    const lines = [line, '1\t【金额】元'];
    assert.deepEqual(paragraphs(lines, ['甲', '甲街', '100'], {}), [head + '甲，住所地：甲街。', '1\t100元']);
    assert.deepEqual(paragraphs(lines, ['', '', '100'], { 0: ['乙，住所地：乙街。'] }),
      ['原告：乙，住所地：乙街。', '1\t100元']);
    for (const mixed of [head + '【姓名】，金额：【金额】元', head + '【姓名】、【单位名称】'])
      assert.doesNotMatch(await renderFill(template, [mixed]), /单位 \/ 多主体整段填写/);
  }
});

test('M7-24 同样显示为换行的两行，字面换行只逐栏，Word 软分隔允许整段', async () => {
  const { readDraftInputs } = await import('./templateCenter');
  const lines = ['被\n申请人：【姓名】', '被\n申请人：【姓名】'];
  const { templates } = await readDraftInputs([item('other', '模板')], null,
    async () => ({ lines, fieldOnlyRows: [0] }), async () => { throw Error('不应读取概况'); });
  const html = await renderFill(templates[0].item, lines);
  assert.equal(html.match(/单位 \/ 多主体整段填写/g)?.length, 1);
  assert.match(html, /aria-label="姓名 1"/);
  assert.match(html, /aria-label="姓名 2"/);
});

test('Fill 生成 pending 时锁定主体、材料、两类风格与核对框，普通字段保持禁用', async () => {
  const lines = ['原告：【　】', '事实与理由：【　】'];
  const template = item('other', '民事起诉状');
  const batch: BatchDoc = {
    item: template,
    lines,
    values: ['', '待核对事实'],
    parties: { 0: ['甲公司'] },
    checked: true,
  };
  const html = await renderFill(template, lines, { batch, pending: true });
  assert.match(html, /<textarea rows="2"[^>]*disabled=""/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>移出该主体<\/button>/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>＋ 增加原告<\/button>/);
  assert.match(html, /<select aria-label="风格作者"[^>]*disabled=""/);
  assert.match(html, /<input type="file"[^>]*disabled=""/);
  assert.match(html, /<fieldset disabled=""/);
  assert.match(html, /<textarea[^>]*disabled=""[^>]*aria-label="事实与理由 2"/);
  assert.match(html, /<input type="checkbox"[^>]*disabled=""/);
  assert.match(html, /<button class="selected" disabled="">Word 排版<\/button>/);
  const download = html.match(/<button[^>]*>(?:(?!<\/button>).)*下载内部草稿<\/button>/)?.[0] || '';
  assert.match(download, /disabled=""/);
});

test('已填写内容超限时保留原值，禁用生成，达到主体上限不能再追加', async () => {
  const template = item('other', '虚构文书');
  const lines = ['理由：【理由】', '原告：【姓名】'];
  const batch = {
    item: template, lines, values: ['填'.repeat(20000) + '尾', ''],
    parties: { 1: Array.from({ length: 50 }, (_, i) => '主体' + i) }, checked: true,
  };
  const html = await renderFill(template, lines, { batch });
  assert.match(html, /20001.*20000.*已保留输入/);
  assert.match(html, /填尾<\/textarea>/);
  assert.match(html, /disabled="">＋ 增加原告/);
  assert.match(html, /本段 50 \/ 50 位主体/);
  assert.match(html, /class="selected" disabled="">Word 排版/);
  assert.match(html, /<button disabled="">检查 Word 排版/);
  const normal = await renderFill(template, lines, { batch: { ...batch, values: ['填'.repeat(20000), ''] } });
  assert.match(normal, /class="selected">Word 排版/);
  assert.doesNotMatch(normal, /已保留输入/);
  const overlong = await renderFill(template, lines, {
    batch: { ...batch, values: ['', ''], parties: { 1: ['甲'.repeat(1500) + '尾'] } },
  });
  assert.match(overlong, /第 2 段第 1 位主体最多 1500 字.*已保留输入/);
  assert.match(overlong, /<textarea rows="2"[^>]*aria-invalid="true"[^>]*>甲+尾<\/textarea>/);
  assert.match(overlong, /class="selected" disabled="">Word 排版/);
});

test('AI 修订快捷要求在实际 Presets 组件中响应 pending 锁定', async () => {
  const { Presets } = await import('./components/drafting/Revision');
  const LockedPresets = Presets as React.ComponentType<{ choose: (value: string) => void; disabled?: boolean }>;
  const html = renderToStaticMarkup(React.createElement(LockedPresets, { choose: () => {}, disabled: true }));
  assert.equal(html.match(/<button disabled=""/g)?.length, 3);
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
