import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '../node_modules/playwright-core/index.mjs';

if (process.env.KINGLEX_ENABLE_LIVE_TEST !== '1') throw new Error('仅可在明确授权的真实测试批次中运行，请设置 KINGLEX_ENABLE_LIVE_TEST=1');
const baseUrl = process.argv[2]?.replace(/\/+$/, '');
if (!baseUrl || !['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname)) throw new Error('只允许连接本机隔离工作台');
const marker = `20261130-${Date.now().toString().slice(-7)}`;
const title = `【工作台测试】虚构买卖合同纠纷-${marker}`;
const client = `工作台测试委托甲-${marker}`;
const opponent = `工作台测试对方乙-${marker}`;
const evidence = fs.mkdtempSync(path.join(os.tmpdir(), 'live-filing-evidence-'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'live-filing-gui-'));
const browser = await chromium.launchPersistentContext(profile, {
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true,
  viewport: { width: 1440, height: 1050 }
});
const page = browser.pages()[0] || await browser.newPage();
page.setDefaultTimeout(30000);
async function call<T>(apiPath: string, body?: unknown): Promise<T> {
  const response = await page.request.fetch(`${baseUrl}${apiPath}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
    data: body === undefined ? undefined : JSON.stringify(body)
  });
  const result = await response.json(); assert.equal(response.ok(), true, JSON.stringify(result)); return result as T;
}
async function capture(name: string): Promise<void> {
  await page.screenshot({ path: path.join(evidence, `${name}-workbench.png`), fullPage: true });
}
async function saveDraft(): Promise<void> {
  const button = page.getByRole('button', { name: '保存当前完整准备单', exact: true });
  await button.click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('button')).some((item) => item.textContent === '保存当前完整准备单' && !item.disabled));
}

try {
  const session = await call<{ loggedIn: boolean; empName?: string; companyName?: string }>('/api/kinglex/session/open', {});
  assert.equal(session.loggedIn, true, '必须先核对已登录的律师事务所');
  assert.equal(session.companyName, '广东连越（深圳）律师事务所');
  assert.ok(session.empName);
  // 名册预置只写入本次临时数据库；委托手续和项目承办人使用当前真实登录用户。
  await call('/api/lawyers', { name: session.empName, phone: '13800000000', title: '律师', isDefault: true });
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^(开始使用|添加案件)$/ }).waitFor();
  const start = page.getByRole('button', { name: '开始使用', exact: true });
  if (await start.count()) await start.click();
  await page.getByRole('button', { name: '添加案件', exact: true }).click();
  await page.getByRole('button', { name: '空白新建案件', exact: true }).click();
  await page.getByRole('textbox', { name: '案件名称', exact: true }).fill(title);
  await page.getByLabel('案由', { exact: true }).fill('买卖合同纠纷');
  await page.getByLabel('承办律师', { exact: true }).fill(session.empName!);
  await page.getByLabel('委托方（多人用顿号分隔）', { exact: true }).fill(client);
  await page.getByLabel('对方当事人（可多人）', { exact: true }).fill(opponent);
  await page.getByRole('button', { name: '建立案件并初始化目录 →', exact: true }).click();
  await page.getByRole('button', { name: '上一步', exact: true }).waitFor();
  await page.getByLabel('委托文书中的律师费表述', { exact: true }).fill('100元');
  await page.getByRole('button', { name: '按勾选律师生成委托手续', exact: true }).click();
  await page.getByText(/已生成 4 份文书/).waitFor();
  await page.getByRole('button', { name: '进入金助理立案 →', exact: true }).click();
  await page.getByLabel('所属团队', { exact: true }).fill(session.companyName!);
  await page.getByLabel('类别路径（/ 分隔）', { exact: true }).fill('民事/合同纠纷/买卖合同纠纷');
  await page.getByLabel('代理审级范围（顿号分隔）', { exact: true }).fill('一审');
  await page.getByLabel('业务主管', { exact: true }).fill(session.empName!);
  await page.getByLabel('案源开拓人', { exact: true }).fill(session.empName!);
  await page.getByLabel('标的额（元，可留空并说明）', { exact: true }).fill('100.00');
  await page.getByLabel('律师费总额（元）', { exact: true }).fill('100.00');
  await page.getByLabel('人员分配核对说明', { exact: true }).fill('测试项目不实际分配业绩，由真实页面核对');
  await page.getByLabel('测试或办理备注', { exact: true }).fill(`工作台自动化测试，非真实委托，仅用于验收；批次 ${marker}`);
  await saveDraft();
  await page.getByRole('button', { name: '执行利益冲突检索', exact: true }).click();
  await page.getByRole('status').waitFor();
  await page.waitForFunction(() => {
    const message = document.querySelector('[role="status"]')?.textContent || '';
    return Boolean(message) && !message.includes('准备单已保存');
  });
  const conflictMessage = await page.getByRole('status').innerText();
  assert.match(conflictMessage, /已取得本案检索结果/, conflictMessage);
  await page.getByLabel('本人已核对本案利益冲突检索结果，确认无冲突', { exact: true }).check();
  await page.getByLabel('利冲核对依据（必填）', { exact: true }).fill(`已对虚构测试当事人 ${client}、${opponent} 实际执行检索，未见冲突`);
  await page.getByRole('button', { name: '重复项目核对', exact: true }).click();
  await page.getByText(`查重对象：${title}`, { exact: true }).waitFor();
  await page.getByLabel('查重结论', { exact: true }).selectOption('checked_clear');
  await page.getByLabel('查重核对依据（必填，不自动生成“0 条”结论）', { exact: true }).fill('综合查询已按本次专用测试案名核对，无同名项目');
  await page.getByLabel(/本人确认本案不属于群体性案件/).check();
  await saveDraft();
  await capture('01-local-prepared');
  await page.getByRole('button', { name: '打开真实表单核对（不保存）', exact: true }).click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('button')).some((item) => item.textContent === '打开真实表单核对（不保存）' && !item.disabled));
  const toast = await page.getByRole('status').innerText().catch(() => '');
  await capture('02-real-form-result');
  if (/法援当前禁用/.test(toast)) {
    await page.getByLabel('若金助理法援项被禁用，请填写页面依据', { exact: true }).fill('真实页面显示请先选择是否公益；已选择否，法援项禁用');
    await saveDraft();
    await page.getByRole('button', { name: '打开真实表单核对（不保存）', exact: true }).click();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('button')).some((item) => item.textContent === '打开真实表单核对（不保存）' && !item.disabled));
    await capture('03-real-form-after-disabled-evidence');
  }
  assert.ok(await page.getByText(/本操作没有点击保存项目或申请立案/).count(), toast || '真实表单未报告成功');
  const cases = await call<{ cases: Array<{ id: string; name: string }> }>('/api/cases');
  const created = cases.cases.find((item) => item.name === title); assert.ok(created);
  const latest = await call<{ status: string; fingerprint: string; draft: unknown }>(`/api/kinglex/filing/latest?caseId=${created.id}`);
  const external = await chromium.connectOverCDP('http://127.0.0.1:9223');
  const official = external.contexts()[0]?.pages().find((item) => item.url().startsWith('https://www.kinglex.cn/'));
  assert.ok(official);
  official.on('dialog', (dialog) => { void dialog.dismiss().catch(() => undefined); });
  await official.screenshot({ path: path.join(evidence, '04-real-form.png') });
  await external.close();
  const result = { caseId: created.id, marker, title, client, opponent, status: latest.status, fingerprint: latest.fingerprint, evidence };
  fs.writeFileSync(path.join(evidence, 'case.json'), JSON.stringify(result, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ ...result, note: '仅完成真实查询与表单填写，尚未保存线上项目' }, null, 2));
} catch (error) {
  await capture('failure');
  console.error(error);
  console.error(JSON.stringify({ marker, title, evidence, note: '本轮没有执行保存项目或申请立案' }));
  process.exitCode = 1;
} finally { await browser.close(); }
