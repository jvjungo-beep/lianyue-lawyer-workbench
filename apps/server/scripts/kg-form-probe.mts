/**
 * 金助理「创建新项目」表单只读探测脚本 v4（CDP 模式，绝不保存/提交）。
 * 连接到 3090 服务端的长驻托管浏览器（CDP 端口），不再新开浏览器、不依赖本地登录态。
 * 前置：先 POST /api/kinglex/session/open 确保 3090 的浏览器已打开且已登录。
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const CDP = process.env.KG_CDP || 'http://127.0.0.1:9223';
const OUT = '/tmp/kg-form-probe';
fs.mkdirSync(OUT, { recursive: true });

function log(msg: string) { console.log(`[probe] ${msg}`); }
function evalJs(code: string): Promise<unknown> {
  return page.evaluate(code) as Promise<unknown>;
}

async function clickByText(text: string, contains = false): Promise<boolean> {
  const result = await evalJs(`(() => {
    const text = ${JSON.stringify(text)};
    const contains = ${contains};
    const els = Array.from(document.querySelectorAll('li, a, span, div, button, .el-button'));
    const match = (el) => { const t = (el.textContent || '').trim(); return contains ? t.includes(text) : t === text; };
    let target = els.find(el => match(el) && el.offsetParent !== null && el.children.length <= 3);
    if (!target) target = els.find(el => match(el) && el.offsetParent !== null);
    if (target) { target.click(); return true; }
    return false;
  })()`);
  return Boolean(result);
}

const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0];
if (!context) { console.error('CDP 上没有浏览器上下文'); process.exit(1); }
const page = context.pages().find((p) => p.url().includes('kinglex.cn')) || await context.newPage();
log(`复用长驻浏览器页面: ${page.url()}`);

// 创建项目弹窗内容在旧版 .action iframe 中（skill：新旧并行架构）
let frame = page.frames().find((f) => f.url().includes('.action'));
function frameOf(): import('playwright-core').Frame {
  const f = page.frames().find((x) => x.url().includes('.action'));
  if (!f) throw new Error('未找到创建项目 iframe（.action）');
  return f;
}
function fevalJs(code: string): Promise<unknown> {
  return frameOf().evaluate(code) as Promise<unknown>;
}
async function fclickByText(text: string, contains = false): Promise<boolean> {
  const result = await fevalJs(`(() => {
    const text = ${JSON.stringify(text)};
    const contains = ${contains};
    const els = Array.from(document.querySelectorAll('li, a, span, div, button, .el-button, td, p, i, b, [onclick], [title]'));
    const matches = els.filter(el => {
      if (el.offsetParent === null) return false;
      const t = (el.textContent || '').trim();
      return contains ? t.includes(text) : t === text;
    });
    if (!matches.length) return false;
    // 取文本最短的匹配（最紧的可点元素），避免命中外层容器
    matches.sort((a, b) => ((a.textContent || '').length - (b.textContent || '').length));
    const target = matches[0];
    const clickHost = target.closest('[onclick]') || target;
    clickHost.click();
    return true;
  })()`);
  return Boolean(result);
}

try {
  await page.goto('https://www.kinglex.cn/ui/project/contract', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(6000);
  log(`URL: ${page.url()}`);
  await page.screenshot({ path: path.join(OUT, '1-project-list.png') });

  await evalJs(`(() => {
    const w = window;
    if (!w.__hooked) {
      w.__hooked = true; w.__apiLog = [];
      const of = window.fetch;
      window.fetch = function(...a){ const u = typeof a[0]==='string'?a[0]:(a[0]&&a[0].url)||''; if(u.includes('/v3/api/')){ const b=a[1]&&typeof a[1].body==='string'?a[1].body:null; w.__apiLog.push({url:u,body:b}); } return of.apply(this,a); };
    }
    w.__apiLog = [];
    return true;
  })()`);
  await page.waitForTimeout(2000);
  try {
    await fevalJs(`(() => {
      const w = window;
      if (!w.__hooked) {
        w.__hooked = true; w.__apiLog = [];
        const of = window.fetch;
        window.fetch = function(...a){ const u = typeof a[0]==='string'?a[0]:(a[0]&&a[0].url)||''; if(u.includes('/v3/api/')){ const b=a[1]&&typeof a[1].body==='string'?a[1].body:null; w.__apiLog.push({url:u,body:b}); } return of.apply(this,a); };
      }
      w.__apiLog = [];
      return true;
    })()`);
    log('已向弹窗 iframe 注入 hook');
  } catch { /* iframe 可能尚未出现 */ }

  const opened = await clickByText('创建新项目');
  log(`点击「创建新项目」: ${opened}`);
  await page.waitForTimeout(3000);
  await page.screenshot({ path: path.join(OUT, '2-category-step.png') });

  await page.waitForTimeout(2000);
  frame = page.frames().find((f) => f.url().includes('.action'));
  log(`弹窗 iframe: ${frame ? frame.url().slice(0, 90) : '未找到'}`);

  const ok = await fclickByText('民事案件>合同纠纷>买卖合同纠纷', true);
  log(`选择常用类别「民事案件>合同纠纷>买卖合同纠纷」: ${ok}`);
  await page.waitForTimeout(1600);
  await page.screenshot({ path: path.join(OUT, '3-category-selected.png') });

  const advanced = (await fclickByText('前进下一步', true)) || (await fclickByText('前进', true));
  log(`点击「前进下一步」: ${advanced}`);
  await page.waitForTimeout(4000);
  await page.screenshot({ path: path.join(OUT, '4-form-step2.png') });

  const formDump = await fevalJs(`(() => {
    const visible = (el) => el.offsetParent !== null || el.getClientRects().length > 0;
    const labelFor = (el) => {
      const cell = el.closest('td, th');
      if (cell && cell.parentElement) {
        const cells = Array.from(cell.parentElement.children).map((c) => (c.textContent || '').trim().replace(/\s+/g, ' '));
        return cells.join(' | ').slice(0, 100);
      }
      const wrap = el.closest('label, .form-group, .form-item, li, p, div');
      return ((wrap && wrap.textContent) || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    };
    const fields = [];
    for (const el of document.querySelectorAll('input, select, textarea')) {
      if (!visible(el) || el.type === 'hidden') continue;
      fields.push({ tag: el.tagName.toLowerCase(), type: el.type || '', name: el.name || '', id: el.id || '', placeholder: el.placeholder || '', value: (el.value || '').slice(0, 30), label: labelFor(el) });
    }
    const buttons = [];
    for (const el of document.querySelectorAll('[onclick], button, a')) {
      const t = (el.textContent || '').trim().replace(/\s+/g, ' ');
      if (t && t.length < 24 && el.offsetParent !== null) buttons.push({ text: t, onclick: String(el.getAttribute('onclick') || '').slice(0, 110), tag: el.tagName, cls: String(el.className).slice(0, 60) });
    }
    return { fields: fields.slice(0, 160), buttons: buttons.slice(0, 50) };
  })()`)
  fs.writeFileSync(path.join(OUT, 'form-fields.json'), JSON.stringify(formDump, null, 2), 'utf-8');
  log(`表单字段 ${formDump.fields.length} 项 + 按钮 ${formDump.buttons.length} 个 → form-fields.json`);
  
  const mainLog = (await evalJs(`(() => { const w = window; return w.__apiLog ? w.__apiLog.slice() : []; })()`) || []) as Array<{ url: string; body: string | null }>;
  let frameLog: Array<{ url: string; body: string | null }> = [];
  try {
    frameLog = (await fevalJs(`(() => { const w = window; return w.__apiLog ? w.__apiLog.slice() : []; })()`) || []) as Array<{ url: string; body: string | null }>;
  } catch { /* ignore */ }
  const apiLog = [...mainLog, ...frameLog];
  fs.writeFileSync(path.join(OUT, 'api-log.json'), JSON.stringify(apiLog, null, 2), 'utf-8');
  log(`捕获接口调用 ${apiLog.length} 条（主页面 ${mainLog.length} + iframe ${frameLog.length}）→ api-log.json`);
  log('探测完成：未保存任何项目，浏览器保持长驻。');
} finally {
  // CDP 连接只断开连接，不关闭浏览器
  await browser.close().catch(() => { /* 只断开连接 */ });
}
