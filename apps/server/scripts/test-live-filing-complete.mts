import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type FrameLocator, type Page } from '../node_modules/playwright-core/index.mjs';

if (process.env.KINGLEX_ENABLE_LIVE_TEST !== '1') throw new Error('仅可在明确授权的真实测试批次中运行');
const baseUrl = process.argv[2]?.replace(/\/+$/, '');
const caseFile = process.argv[3];
if (!baseUrl || !['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname) || !caseFile) throw new Error('需要本机工作台地址和合成测试批次文件');
const fixture = JSON.parse(fs.readFileSync(caseFile, 'utf-8')) as { caseId: string; marker: string; title: string; client: string; opponent: string; evidence: string };
assert.match(fixture.caseId, /^case_[a-f0-9]{8}$/);
assert.ok(fixture.title.startsWith('【工作台测试】'));
assert.ok(fixture.client.startsWith('工作台测试') && fixture.opponent.startsWith('工作台测试'));
const browser = await chromium.connectOverCDP('http://127.0.0.1:9223');
const page = browser.contexts()[0]?.pages().find((item) => item.url().startsWith('https://www.kinglex.cn/'));
assert.ok(page);
const dialogMessages: string[] = [];
page.on('dialog', (dialog) => { dialogMessages.push(dialog.message()); void dialog.dismiss().catch(() => undefined); });
const form = page.locator('iframe.iframe').contentFrame();
const identity = await page.evaluate(async () => {
  const result = await (await fetch('/v3/api/account/getUserData', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
  return result;
});
assert.equal(identity.code, 0);
assert.equal(identity.data.user.company.companyName, '广东连越（深圳）律师事务所');
const me = { empId: String(identity.data.user.empId), empName: String(identity.data.user.empName) };

async function call<T>(apiPath: string, body?: unknown): Promise<T> {
  const response = await fetch(`${baseUrl}${apiPath}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json(); assert.equal(response.ok, true, JSON.stringify(result)); return result as T;
}
function input(field: string) { return form.locator(`input[name="${field}"]`); }
async function closePersonPopup(): Promise<void> {
  const search = form.locator('input[placeholder="请输入律师姓名搜索"]').filter({ visible: true });
  if (await search.count() === 0) return;
  const popup = search.locator('xpath=ancestor::div[contains(@class,"widget_select_warp_module_")][1]');
  const close = popup.getByText(/^(取消|关闭)$/).filter({ visible: true });
  if (await close.count() === 1) await close.click();
  await search.waitFor({ state: 'hidden' });
}
async function choosePerson(idField: string, nameField: string): Promise<void> {
  if (await input(idField).inputValue()) {
    assert.equal(await input(idField).inputValue(), me.empId, `${idField} 不能是其他人员`);
    assert.equal(await input(nameField).inputValue(), me.empName);
    await closePersonPopup();
    return;
  }
  const trigger = idField.startsWith('cstIndiv_')
    ? form.locator('#addCstIndiv').getByText('+ 选择人员', { exact: true }).filter({ visible: true })
    : (await input(idField)).locator('xpath=ancestor::div[.//label][1]').locator('.lawyer_click_Select_Lower_css').filter({ visible: true });
  if (await trigger.count() !== 1) throw new Error(`${idField} 人员入口不唯一`);
  await trigger.click();
  const search = form.locator('input[placeholder="请输入律师姓名搜索"]').filter({ visible: true });
  await search.waitFor({ state: 'visible' });
  if (await search.getAttribute('readonly') !== null) await search.click();
  await search.fill(me.empName);
  const result = search.locator('xpath=ancestor::div[contains(@class,"widget_select_warp_module_search_div")][1]').locator(`li[data-id="${me.empId}"]`).filter({ visible: true });
  await result.waitFor({ state: 'visible', timeout: 20000 });
  if (await result.count() !== 1) throw new Error('当前用户人员选项不唯一');
  await result.click();
  assert.equal(await input(idField).inputValue(), me.empId);
  assert.equal(await input(nameField).inputValue(), me.empName);
  await closePersonPopup();
}
async function choosePrimaryPersonalTeam(teamNameField = 'teamName'): Promise<void> {
  if (await input(teamNameField).inputValue()) {
    assert.equal(await input(teamNameField).inputValue(), me.empName, '已有团队不属于本次测试的当前用户');
    return;
  }
  if (teamNameField === 'teamName') await form.locator('#teamId_div').click();
  else {
    const trigger = form.locator('#addCstIndiv').getByText('+ 选择团队', { exact: true }).filter({ visible: true });
    if (await trigger.count() !== 1) throw new Error('测试客户团队入口不唯一');
    await trigger.click();
  }
  const option = form.locator(`div.team_biaoqian_div_nameSelect1_gr[grade="1"][manageempid="${me.empId}"]`).filter({ hasText: new RegExp(`^${me.empName}$`) }).filter({ visible: true });
  await option.waitFor({ state: 'visible', timeout: 20000 });
  if (await option.count() !== 1) throw new Error('当前用户一级个人团队不唯一');
  await option.click();
  assert.equal(await input(teamNameField).inputValue(), me.empName);
}
async function saveNewClient(): Promise<void> {
  const alreadySelected = await input('clientName').inputValue();
  if (alreadySelected.includes(fixture.client)) return;
  if (alreadySelected.trim()) throw new Error('项目中已有其他客户，不覆盖');
  let needsCreate = true;
  if (await form.locator('input[name="cstIndiv_name"]').isVisible()) {
    assert.equal(await form.locator('input[name="cstIndiv_name"]').inputValue(), fixture.client);
    const modal = form.locator('input[name="cstIndiv_name"]').locator('xpath=ancestor::div[@id="alert"][1]');
    const cancel = modal.getByText('取消', { exact: true }).filter({ visible: true });
    if (await cancel.count() === 1) await cancel.click();
  }
  {
    await form.locator('#client1').click();
    const query = form.locator('input[name="clinet_querytext"]');
    await query.waitFor({ state: 'visible' });
    await query.fill(fixture.client);
    const responsePromise = page.waitForResponse((response) => {
      const rawBody = response.request().postData() || '';
      let decodedBody = rawBody;
      try { decodedBody = decodeURIComponent(rawBody.replace(/\+/g, ' ')); } catch { /* 保持原正文 */ }
      const text = `${decodeURIComponent(response.url())} ${decodedBody}`;
      return response.request().method() === 'POST' && text.includes(fixture.client);
    }, { timeout: 20000 });
    await form.locator('input[name="clinet_searchBut"]').click();
    const searchResponse = await responsePromise;
    assert.equal(searchResponse.ok(), true);
    const existing = form.getByText(fixture.client, { exact: true }).filter({ visible: true });
    if (await existing.count() === 1) {
      await existing.click(); needsCreate = false;
    } else {
      const add = form.getByText('点击新增', { exact: true }).filter({ visible: true });
      if (await add.count() !== 1) throw new Error('新增测试客户入口不唯一');
      await add.click();
      const personal = form.getByText('新增个人客户', { exact: true }).filter({ visible: true });
      await personal.waitFor({ state: 'visible' }); await personal.click();
    }
  }
  if (needsCreate) {
    const name = form.locator('input[name="cstIndiv_name"]');
    await name.waitFor({ state: 'visible' });
    assert.equal(await name.inputValue(), fixture.client);
    await form.locator('input[name="cstIndiv_mobileOne"]').fill('13800000000');
    // 不填写任何伪造身份证号；如后续页面强制要求，将停止并选择真实允许的测试方式。
    await choosePrimaryPersonalTeam('cstIndiv_teamName');
    await choosePerson('cstIndiv_casesourceEmpId', 'cstIndiv_casesourceEmpName');
    await page.screenshot({ path: path.join(fixture.evidence, '05-before-test-client-save.png') });
    const save = form.locator('input[name="cstIndiv_name"]').locator('xpath=ancestor::div[@id="alert"][1]').getByText('保存客户', { exact: true }).filter({ visible: true });
    if (await save.count() !== 1) throw new Error('保存测试客户按钮不唯一');
    const saveResponse = page.waitForResponse((response) => {
      const raw = response.request().postData() || '';
      let decoded = raw;
      try { decoded = decodeURIComponent(raw.replace(/\+/g, ' ')); } catch { /* 保留编码正文 */ }
      return response.request().method() === 'POST' && /customer|cst|client/i.test(response.url()) && decoded.includes(fixture.client);
    }, { timeout: 20000 });
    const [response] = await Promise.all([saveResponse, save.click()]);
    assert.equal(response.ok(), true, '测试客户保存接口未成功');
  }
  for (let i = 0; i < 100; i++) {
    const selected = await input('clientName').inputValue();
    if (selected.includes(fixture.client)) break;
    await page.waitForTimeout(200);
  }
  const selected = await input('clientName').inputValue();
  if (!selected.includes(fixture.client)) throw new Error(`保存后未确认选中本次虚构测试客户；不会重复点击。${dialogMessages.join('；')}`);
  assert.ok(await input('clientId').inputValue());
  const close = form.locator('i.clinet_tanchukuang_i').filter({ visible: true });
  if (await close.count() === 1) await close.click();
  assert.ok((await input('clientName').inputValue()).includes(fixture.client));
}

async function saveOpponent(): Promise<void> {
  const nameValue = fixture.opponent;
  const alreadySelected = await input('opponentName').inputValue();
  if (alreadySelected.includes(nameValue)) return;
  if (alreadySelected.trim()) throw new Error('项目中已有其他对方当事人，不覆盖');
  if (await form.locator('input[name="indiv_name"]').isVisible()) {
    assert.equal(await form.locator('input[name="indiv_name"]').inputValue(), nameValue);
    const modal = form.locator('input[name="indiv_name"]').locator('xpath=ancestor::div[@id="alert"][1]');
    const cancel = modal.getByText('取消', { exact: true }).filter({ visible: true });
    if (await cancel.count() !== 1) throw new Error('未找到当前测试对方的取消入口');
    await cancel.click();
  }
  await form.locator('#opponent').click();
  const query = form.locator('input[name="opponent_querytext"]');
  await query.waitFor({ state: 'visible' });
  await query.fill(nameValue);
  const searchResponse = page.waitForResponse((response) => {
    const raw = response.request().postData() || '';
    let decoded = raw;
    try { decoded = decodeURIComponent(raw.replace(/\+/g, ' ')); } catch { /* 保留编码正文 */ }
    return response.request().method() === 'POST' && decoded.includes(nameValue);
  }, { timeout: 20000 });
  await form.locator('input[name="opponent_searchBut"]').click();
  assert.equal((await searchResponse).ok(), true);
  const existing = form.getByText(nameValue, { exact: true }).filter({ visible: true });
  if (await existing.count() === 1) {
    await existing.click();
  } else {
    const add = form.getByText('点击新增', { exact: true }).filter({ visible: true });
    if (await add.count() !== 1) throw new Error('新增测试对方入口不唯一');
    await add.click();
    const personal = form.getByText('新增个人当事人', { exact: true }).filter({ visible: true });
    await personal.waitFor({ state: 'visible' }); await personal.click();
    const name = form.locator('input[name="indiv_name"]');
    await name.waitFor({ state: 'visible' });
    if (await name.inputValue()) assert.equal(await name.inputValue(), nameValue);
    else await name.fill(nameValue);
    await form.locator('input[name="indiv_mobileOne"]').fill('13800000000');
    await page.screenshot({ path: path.join(fixture.evidence, '05-before-test-opponent-save.png') });
    const save = form.locator('input[name="indiv_name"]').locator('xpath=ancestor::div[@id="alert"][1]').getByText('保存', { exact: true }).filter({ visible: true });
    if (await save.count() !== 1) throw new Error('保存测试对方按钮不唯一');
    const saveResponse = page.waitForResponse((response) => {
      const raw = response.request().postData() || '';
      let decoded = raw;
      try { decoded = decodeURIComponent(raw.replace(/\+/g, ' ')); } catch { /* 保留编码正文 */ }
      return response.request().method() === 'POST' && decoded.includes(nameValue);
    }, { timeout: 20000 });
    const [response] = await Promise.all([saveResponse, save.click()]);
    assert.equal(response.ok(), true);
  }
  for (let i = 0; i < 100; i++) {
    if ((await input('opponentName').inputValue()).includes(nameValue)) break;
    await page.waitForTimeout(200);
  }
  if (!(await input('opponentName').inputValue()).includes(nameValue)) throw new Error(`测试对方未被选中，不重复保存。${dialogMessages.join('；')}`);
  assert.ok(await input('opponentId').inputValue());
  const close = form.locator('i.opponent_tanchukuang_i').filter({ visible: true });
  if (await close.count() === 1) await close.click();
  assert.ok((await input('opponentName').inputValue()).includes(nameValue));
}

const targetKind = process.argv[4] === 'opponent' ? 'opponent' : 'client';
try {
  const latest = await call<{ status: string; draft: { testNote: string; team: string } }>(`/api/kinglex/filing/latest?caseId=${fixture.caseId}`);
  assert.ok(latest.draft.testNote.includes(fixture.marker));
  assert.equal(await input('sourceDesc').inputValue(), latest.draft.testNote, '当前真实表单必须属于本批次');
  await choosePrimaryPersonalTeam();
  for (const [id, name] of [['gainClueEmpId', 'gainClueEmpName'], ['sourceEmpId', 'sourceEmpName'], ['chargeRersonEmpid', 'chargeRerson'], ['undertaHostkeEmpId', 'undertaHostkeEmpName']]) {
    await choosePerson(id, name);
  }
  if (latest.draft.team !== me.empName) {
    await call('/api/kinglex/filing/prepare', { caseId: fixture.caseId, draft: { ...(await call<{ draft: unknown }>(`/api/kinglex/filing/latest?caseId=${fixture.caseId}`)).draft, team: me.empName } });
  }
  if (targetKind === 'opponent') await saveOpponent();
  else await saveNewClient();
  await page.screenshot({ path: path.join(fixture.evidence, `06-test-${targetKind}-selected.png`) });
  const result = { ...fixture, phase: `test_${targetKind}_selected`, team: '当前登录用户一级个人团队', caseId: fixture.caseId };
  fs.writeFileSync(path.join(fixture.evidence, 'case-progress.json'), JSON.stringify(result, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ ok: true, phase: result.phase, caseId: fixture.caseId, marker: fixture.marker, evidence: fixture.evidence, note: '仅保存并选用虚构测试客户；尚未保存项目或申请立案' }, null, 2));
} catch (error) {
  await page.screenshot({ path: path.join(fixture.evidence, 'failure-test-client.png') });
  console.error(error); process.exitCode = 1;
} finally { await browser.close(); }
