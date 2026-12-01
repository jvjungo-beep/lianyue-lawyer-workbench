/**
 * v0.69 金助理空白表单结构探测。
 * 仅复用 9223 官方站点会话；不读取 Cookie/凭据，不构造请求，不点击保存项目或申请立案。
 * 发现任何已有案内容立即停止，不覆盖他案未保存表单。
 */
import { chromium, type Frame, type FrameLocator, type Page } from 'playwright-core';

const ORIGIN = 'https://www.kinglex.cn';
const CDP = process.env.KG_CDP || 'http://127.0.0.1:9223';
const CASE_VALUE_NAMES = ['casebrief', 'clientName', 'opponentName', 'sourceDesc', 'subjectMoney', 'subjectTitle', 'chargeRemark'];
const PROBE_MARKER = 'V069-空白结构探测-不得保存';
const mode = process.argv[2] || 'inventory';
if (!['state', 'inventory', 'risk', 'semi-risk', 'popup', 'details', 'select-team', 'risk-mapping', 'categories'].includes(mode)) throw new Error('mode 仅支持 state/inventory/risk/semi-risk/popup/details/select-team/risk-mapping/categories');

const browser = await chromium.connectOverCDP(CDP, { timeout: 4000 });

function official(page: Page): boolean {
  try { return new URL(page.url()).origin === ORIGIN; } catch { return false; }
}

async function visibleFormFrame(page: Page): Promise<FrameLocator | null> {
  const visible = page.locator('iframe.iframe').filter({ visible: true });
  const count = await visible.count();
  if (count > 1) throw new Error('可见项目 iframe 不唯一，停止');
  return count === 1 ? visible.contentFrame() : null;
}

async function occupancy(frame: Frame): Promise<Record<string, boolean>> {
  return frame.locator('body').evaluate((body, names) => {
    const result: Record<string, boolean> = {};
    for (const name of names) {
      const fields = Array.from(body.ownerDocument.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`));
      result[name] = fields.some((field) => Boolean(field.value.trim()));
    }
    return result;
  }, CASE_VALUE_NAMES);
}

async function assertNoExistingCaseContent(pages: Page[]): Promise<void> {
  for (const page of pages) {
    for (const frame of page.frames()) {
      try {
        if (await frame.locator('[name="case_submit"]').count() === 0) continue;
        if (await frame.locator('body').getAttribute('data-kg-v069-probe-owned') === '1') continue;
        const values = await occupancy(frame);
        const occupied = Object.entries(values).filter(([, value]) => value).map(([key]) => key);
        if (occupied.length && process.env.KG_ADOPT_JUST_CREATED === '1' && occupied.length === 1 && occupied[0] === 'casebrief') {
          const visible = await visibleFormFrame(page);
          if (!visible || await visible.locator('[name="case_submit"]').filter({ visible: true }).count() !== 1) throw new Error('只能接管当前可见、由本轮刚创建的合成表单');
          await visible.locator('body').evaluate((body) => body.setAttribute('data-kg-v069-probe-owned', '1'));
          await visible.locator('[name="casebrief"]').fill(PROBE_MARKER);
          continue;
        }
        if (occupied.length) throw new Error(`发现已有案未保存内容（${occupied.join('、')}），已停止，不覆盖`);
      } catch (error) {
        if (error instanceof Error && error.message.includes('已有案')) throw error;
        // 跨域辅助 frame 或无 body 的瞬时 frame 不作为案表单，也不读取其内容。
      }
    }
  }
}

async function dumpFields(frame: Frame | FrameLocator | Page): Promise<unknown> {
  return frame.locator('body').evaluate(`(() => {
    const doc = document;
    const compact = (value) => (value || '').replace(/\\s+/g, ' ').trim();
    const labelFor = (el) => {
      const cell = el.closest('td, th');
      if (cell) {
        const cells = Array.from(cell.parentElement?.children || []).map((item) => compact(item.textContent));
        return cells.join(' | ').slice(0, 260);
      }
      return compact(el.closest('label, .form-group, .form-item, li, p, div')?.textContent || '').slice(0, 180);
    };
    return Array.from(doc.querySelectorAll('input, select, textarea')).map((el) => ({
      tag: el.tagName.toLowerCase(), type: el.type || '', name: el.name || '', id: el.id || '',
      visible: el.getClientRects().length > 0, disabled: el.disabled,
      ariaDisabled: el.getAttribute('aria-disabled') || '', readonly: Boolean(el.readOnly),
      value: el.value, checked: typeof el.checked === 'boolean' ? el.checked : undefined,
      placeholder: el.placeholder || '', label: labelFor(el),
      options: el instanceof HTMLSelectElement ? Array.from(el.options).map((option) => ({ text: compact(option.textContent || ''), value: option.value, selected: option.selected, disabled: option.disabled })) : undefined
    }));
  })()`) as Promise<unknown>;
}

async function dumpVisibleOptions(scope: Frame | FrameLocator | Page): Promise<unknown> {
  return scope.locator('body').evaluate(`(() => {
    const compact = (value) => (value || '').replace(/\\s+/g, ' ').trim();
    return Array.from(document.querySelectorAll('li, [data-value], [data-id], [data-emp-id], [emp-id]'))
      .filter((el, index, all) => all.indexOf(el) === index && el.getClientRects().length > 0)
      .map((el) => ({
        tag: el.tagName.toLowerCase(), id: el.id || '', text: compact(el.textContent).slice(0, 180),
        value: el.getAttribute('data-value') || '', dataId: el.getAttribute('data-id') || '',
        empId: el.getAttribute('data-emp-id') || el.getAttribute('emp-id') || '',
        className: String(el.className || '').slice(0, 120), onclick: (el.getAttribute('onclick') || '').slice(0, 240)
      })).filter((item) => item.text);
  })()`) as Promise<unknown>;
}

async function dumpCustomControls(frame: Frame | FrameLocator | Page): Promise<unknown> {
  return frame.locator('body').evaluate(`(() => {
    const compact = (value) => (value || '').replace(/\\s+/g, ' ').trim();
    return Array.from(document.querySelectorAll('button, [role="button"], [onclick], .el-dropdown, .el-select, .cksyrw, #moreSelectTitle'))
      .filter((el) => el.getClientRects().length > 0)
      .map((el) => ({
        tag: el.tagName.toLowerCase(), id: el.id || '', name: el.getAttribute('name') || '',
        text: compact(el.textContent).slice(0, 220), title: el.getAttribute('title') || '',
        className: String(el.className || '').slice(0, 140), disabled: el.getAttribute('aria-disabled') || el.getAttribute('disabled') || '',
        onclick: (el.getAttribute('onclick') || '').slice(0, 180)
      })).filter((item) => item.text || item.id || item.name);
  })()`) as Promise<unknown>;
}

try {
  const context = browser.contexts()[0];
  if (!context) throw new Error('9223 没有可复用浏览器上下文');
  const pages = context.pages().filter(official);
  console.log(JSON.stringify({ mode, officialPages: pages.map((page) => ({ path: new URL(page.url()).pathname })) }, null, 2));
  if (!pages.length) throw new Error('没有已打开的官方站点页面');
  await assertNoExistingCaseContent(pages);
  if (mode === 'state') {
    console.log('未发现已有案内容；state 模式不导航、不点击。');
  } else {
    const page = pages[0];
    page.on('dialog', (dialog) => { void dialog.dismiss(); });
    let frame = await visibleFormFrame(page);
    if (!frame || await frame.locator('[name="case_submit"]').filter({ visible: true }).count() !== 1) {
      await page.goto(`${ORIGIN}/ui/project/contract`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const create = page.getByText('创建新项目', { exact: true }).filter({ visible: true });
      await create.waitFor({ state: 'visible', timeout: 15000 });
      if (await create.count() !== 1) throw new Error('“创建新项目”入口不唯一，停止');
      await create.click();
      for (let i = 0; i < 75 && !frame; i++) {
        await page.waitForTimeout(200);
        frame = await visibleFormFrame(page);
      }
      if (!frame) throw new Error('新建项目类别弹层未出现');
      const category = frame.locator('div.stepOne_radio').filter({ hasText: '民事案件>合同纠纷>买卖合同纠纷' }).filter({ visible: true });
      await category.waitFor({ state: 'visible', timeout: 15000 });
      if (await category.count() !== 1) throw new Error('合成探测类别不唯一，停止');
      await category.click();
      const next = frame.locator('div.stepOne_foot_forward').filter({ visible: true });
      if (await next.count() !== 1) throw new Error('“前进下一步”不唯一，停止');
      await next.click();
      await frame.locator('[name="case_submit"]').filter({ visible: true }).waitFor({ state: 'visible', timeout: 15000 });
      await frame.locator('body').evaluate((body) => body.setAttribute('data-kg-v069-probe-owned', '1'));
      await frame.locator('[name="casebrief"]').fill(PROBE_MARKER);
    }
    await assertNoExistingCaseContent([page]);
    if (mode === 'risk' || mode === 'semi-risk') {
      const risk = frame.locator('[name="chargeType"][value="3"]').filter({ visible: true });
      if (await risk.count() !== 1) throw new Error('风险收费单选不唯一，停止');
      await risk.check();
      if (mode === 'semi-risk') {
        const semiRisk = frame.locator('[name="chargeTypeSmall"][value="6"]').filter({ visible: true });
        if (await semiRisk.count() !== 1) throw new Error('半风险单选不唯一，停止');
        await semiRisk.check();
      }
      const more = frame.locator('#moreSelectTitle').filter({ visible: true });
      if (await more.count() === 1 && await frame.locator('[name="caseProxyType"]').filter({ visible: true }).count() === 0) await more.click();
    }
    let popupHtml: string | undefined;
    let selection: unknown;
    if (mode === 'select-team') {
      const empName = (process.env.KG_EMP_NAME || '').trim();
      if (!empName) throw new Error('select-team 须由调用方传入当前会话 KG_EMP_NAME');
      const trigger = frame.locator('#teamId_div').filter({ visible: true });
      if (await trigger.count() !== 1) throw new Error('团队选择器不唯一');
      let candidates = frame.locator('.team_biaoqian_div_nameSelect1_gr').filter({ visible: true });
      if (await candidates.count() === 0) { await trigger.click(); await page.waitForTimeout(500); candidates = frame.locator('.team_biaoqian_div_nameSelect1_gr').filter({ visible: true }); }
      const matches: number[] = [];
      for (let index = 0; index < await candidates.count(); index++) {
        const item = candidates.nth(index);
        if (await item.getAttribute('manageempname') === empName && await item.getAttribute('grade') === '2' && (await item.innerText()).trim() === empName) matches.push(index);
      }
      if (matches.length !== 1) throw new Error(`当前账号的团队选项匹配数为 ${matches.length}，停止`);
      await candidates.nth(matches[0]).click();
      const teamId = (await frame.locator('[name="teamId"]').inputValue()).trim();
      const teamName = (await frame.locator('[name="teamName"]').inputValue()).trim();
      if (!teamId || teamName !== empName) throw new Error('团队点击后隐藏 ID/姓名回读不一致');
      selection = { teamId, teamName, displayLabel: `${empName}律师团队`, grade: '2' };
    }
    if (mode === 'risk-mapping') {
      await frame.locator('[name="chargeType"][value="3"]').filter({ visible: true }).check();
      await frame.locator('[name="chargeTypeSmall"][value="6"]').filter({ visible: true }).check();
      const wrapper = frame.locator('.payment_left_lebel').filter({ has: frame.locator('[name="riskRateType"]') });
      if (await wrapper.count() !== 1) throw new Error('风险收费比例基数容器不唯一');
      const trigger = wrapper.locator('.payment_left_txt').filter({ visible: true });
      if (await trigger.count() !== 1) throw new Error('风险收费比例基数选择器不唯一');
      await trigger.click();
      const option = wrapper.locator('li[data-value="1"]').filter({ hasText: '按执行回款' }).filter({ visible: true });
      if (await option.count() !== 1) throw new Error('“按执行回款”选项不唯一');
      await option.click();
      if (await wrapper.locator('[name="riskRateType"]').inputValue() !== '1') throw new Error('风险收费比例基数回读不是按执行回款');
      const upfront = frame.locator('[name="contractMoney"]').filter({ visible: true });
      const rate = frame.locator('[name="riskChargeRate"]').filter({ visible: true });
      if (await upfront.count() !== 1 || await rate.count() !== 1) throw new Error('半风险前期金额或回款比例控件不唯一');
      await upfront.fill('0.01');
      await rate.fill('1');
      selection = {
        chargeType: '3', chargeTypeSmall: '6', riskRateType: '1', riskRateTypeLabel: '按执行回款',
        upfrontField: 'contractMoney', upfrontValue: await upfront.inputValue(), rateField: 'riskChargeRate', rateValue: await rate.inputValue(),
        receivableFieldsObservedButNotFilled: ['moneyName', 'collectMoney', 'planCollectTime', 'collectCondition']
      };
    }
    if (mode === 'categories') {
      const back = frame.getByText('退回上一步', { exact: true }).filter({ visible: true });
      if (await back.count() !== 1) throw new Error('“退回上一步”不唯一，停止');
      await back.click();
      const categoryList = frame.locator('div.stepOne_radio').filter({ visible: true });
      await categoryList.first().waitFor({ state: 'visible', timeout: 15000 });
      const categories: unknown[] = [];
      for (let index = 0; index < await categoryList.count(); index++) {
        const item = categoryList.nth(index);
        const typeIds: string[] = [];
        for (const field of await item.locator('[name^="usedType"]').all()) typeIds.push(await field.inputValue());
        const names: string[] = [];
        for (const field of await item.locator('[name^="usedName"]').all()) names.push(await field.inputValue());
        categories.push({
          title: (await item.getAttribute('title') || '').trim(), text: (await item.innerText()).replace(/\s+/g, ' ').trim(),
          usedValue: await item.locator('[name="usedValue"]').inputValue(), typeIds, names
        });
      }
      selection = { categories };
    }
    if (mode === 'popup') {
      const target = process.argv[3] || '';
      const selectors: Record<string, string> = {
        team: '#teamId_div', gainClue: '#gainClueEmpId_div', chargeRerson: '#chargeRersonEmpid_div',
        sourceEmp: '#sourceEmpId_div', undertaHostke: '#undertaHostkeEmpId_div', undertakeLawyer: '#undertakeLawyer_div'
      };
      if (!selectors[target]) throw new Error('popup 目标不在白名单');
      const trigger = frame.locator(selectors[target]).filter({ visible: true });
      if (await trigger.count() !== 1) throw new Error(`${target} 选择器不唯一，停止`);
      await trigger.click();
      await page.waitForTimeout(800);
      popupHtml = await frame.locator('body').evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selectors[target])});
        return (el?.parentElement?.outerHTML || el?.outerHTML || '').slice(0, 30000);
      })()`) as string;
      await page.screenshot({ path: `/tmp/kg-v069-${target}-popup.png`, fullPage: false });
    }
    const fields = await dumpFields(frame);
    const controls = await dumpCustomControls(frame);
    const topFields = mode === 'popup' ? await dumpFields(page) : undefined;
    const topControls = mode === 'popup' ? await dumpCustomControls(page) : undefined;
    const options = await dumpVisibleOptions(frame);
    const details = mode === 'details' ? await frame.locator('body').evaluate(`(() => {
      const selectors = ['[name="riskRateType"]', '[name="proxyType"]', '[name="isForeign"]', '[name="charity"]', '[name="isLegalAid"]', '[name="caseProxyType"]'];
      return selectors.map((selector) => {
        const field = document.querySelector(selector);
        const container = field?.closest('td, .form-group, .form-item, li, div');
        return { selector, html: (container?.outerHTML || field?.outerHTML || '').slice(0, 12000) };
      });
    })()`) : undefined;
    console.log(JSON.stringify({ fields, controls, topFields, topControls, options, details, popupHtml, selection, safety: '仅空白合成表单；未保存项目、未申请立案、未读取 Cookie/凭据、未捕获请求正文' }, null, 2));
    if (mode === 'popup') await page.keyboard.press('Escape');
  }
} finally {
  await browser.close();
}
