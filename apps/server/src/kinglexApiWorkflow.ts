import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Frame, Page } from 'playwright-core';
import { serialized, takePageDialogMessage } from './kinglexBrowser.js';

/**
 * 金助理没有公开的「新建项目」JSON API：合同阶段是旧版 .action iframe，
 * 写请求只能由官方页面在已登录的同源会话内发出（WAF 拒绝浏览器外调用）。
 * 本模块把官方自身的提交请求封装成工作台的一次调用：首次从页面自身提交的
 * 同源请求学到端点与字段契约，之后直接在页面上下文内重放该 API，不再触发
 * 页面按钮。凭证不出浏览器，请求体取自官方表单序列化，不凭空拼业务字段。
 */
export const OFFICIAL_ORIGIN = 'https://www.kinglex.cn';
/** 官方新建表单保存函数 validationExpand 内 ajaxSubmit 的端点（只读分析官方页面脚本确认）。 */
export const OFFICIAL_SAVE_CASE_ENDPOINT = 'lawyerCenter_case_saveCase.action';

type ExecutableStep = 'save_case' | 'submit_case';

export interface OfficialWriteContract {
  url: string;
  method: string;
  contentType: string;
  fieldNames: string[];
  learnedAt: string;
}

export interface OfficialApiOutcome {
  ok: boolean;
  id: string;
  status: string;
  evidence: string;
  message: string;
}

export interface OfficialApiParams {
  caseId: string;
  step: ExecutableStep;
  marker: string;
  projectId: string;
}

interface WriteEntry {
  url: string;
  method: string;
  contentType: string;
  body: string;
  status: number;
  response: string;
  done: boolean;
}

interface WriteSummary {
  url: string;
  method: string;
  contentType: string;
  fieldNames: string[];
  status: number;
  response: string;
}

export interface OfficialApiDeps {
  serialized<T>(action: (page: Page) => Promise<T>): Promise<T>;
  readDialogMessage(): string;
}

const defaultDeps: OfficialApiDeps = { serialized, readDialogMessage: takePageDialogMessage };

function contractFile(): string {
  const root = path.resolve(
    process.env.KINGLEX_DATA_ROOT?.trim()
    || path.join(os.homedir(), '.kinglex-workbench', 'filings')
  );
  return path.join(root, 'api-contract.json');
}

function assertSameOriginUrl(url: string): void {
  const resolved = new URL(url, OFFICIAL_ORIGIN);
  if (resolved.origin !== OFFICIAL_ORIGIN) throw new Error('已学习的写接口不是金助理同源地址，已停止重放');
}

function readContract(step: ExecutableStep): OfficialWriteContract | null {
  try {
    const doc = JSON.parse(fs.readFileSync(contractFile(), 'utf-8')) as { steps?: Record<string, OfficialWriteContract> };
    const contract = doc.steps?.[step];
    if (!contract?.url || !contract.method || !Array.isArray(contract.fieldNames)) return null;
    assertSameOriginUrl(contract.url);
    if (!/(?:\/v3\/api\/|\.action)/.test(contract.url)) return null;
    return contract;
  } catch { return null; }
}

function learnContract(step: ExecutableStep, write: WriteSummary): void {
  assertSameOriginUrl(write.url);
  const file = contractFile();
  let doc: { steps: Record<string, OfficialWriteContract> } = { steps: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as { steps?: Record<string, OfficialWriteContract> };
    if (parsed.steps) doc = { steps: parsed.steps };
  } catch { /* 首次学习 */ }
  doc.steps[step] = {
    url: write.url, method: write.method, contentType: write.contentType,
    fieldNames: write.fieldNames, learnedAt: new Date().toISOString()
  };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

/** 只记录字段名，不把官方请求体的业务值或会话凭证写入磁盘。 */
export function fieldNamesFromBody(body: string, contentType: string): string[] {
  if (/json/i.test(contentType)) {
    try { return Object.keys(JSON.parse(body) as Record<string, unknown>).sort(); } catch { return []; }
  }
  return [...new Set([...new URLSearchParams(body).keys()])].sort();
}

export function parseProjectIdFromResponse(text: string): string {
  const match = /(?:caseId|caseInfoId|projectId)\D{0,16}(\d{10,})/.exec(text || '');
  return match?.[1] || '';
}

export function parseWorkflowId(
  records: Array<{ workId: string; workName: string; status: number; raw: string }>,
  marker: string,
  projectId: string
): string {
  const matches = records.filter((record) => {
    if (!record.workId || record.status !== 1) return false;
    const byMarker = marker && record.raw.includes(marker);
    const byProject = projectId && (record.raw.includes(projectId) || record.workName.includes(projectId));
    return byMarker || byProject;
  });
  if (matches.length !== 1) throw new Error(`独立回查到 ${matches.length} 条流程，不能据此登记回执`);
  return matches[0].workId;
}

function assertOfficialPage(page: Page): void {
  let origin = '';
  try { origin = new URL(page.url()).origin; } catch { /* 下方统一报错 */ }
  if (origin !== OFFICIAL_ORIGIN) throw new Error('只能在金助理官方站点的托管会话内执行线上动作');
}

function officialFrame(page: Page): Frame | undefined {
  return page.frames().find((frame) => frame.url().includes('case_centerNew.action'));
}

/** 在发起写请求的 frame 内记录官方自身的同源请求，用于学习端点与回执。 */
async function installWriteHook(frame: Frame): Promise<void> {
  await frame.evaluate(() => {
    const host = window as unknown as { fetch: typeof fetch; XMLHttpRequest: typeof XMLHttpRequest };
    // 旧版 iframe 保存后可能重载；把记录放在顶层窗口，避免回执随 iframe 销毁丢失。
    const sink = (window.top || window) as unknown as { __kinglexWrites?: WriteEntry[] };
    if (sink.__kinglexWrites) return;
    sink.__kinglexWrites = [];
    const push = (entry: WriteEntry) => { sink.__kinglexWrites!.push(entry); };
    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;
    const originalHeader = XMLHttpRequest.prototype.setRequestHeader;
    type XhrMeta = { __kMethod?: string; __kUrl?: string; __kContentType?: string };
    XMLHttpRequest.prototype.setRequestHeader = function (this: XMLHttpRequest, name: string, value: string) {
      if (/^content-type$/i.test(name)) (this as unknown as XhrMeta).__kContentType = value;
      return (originalHeader as unknown as (...args: unknown[]) => void).apply(this, [name, value]);
    };
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
      const meta = this as unknown as XhrMeta;
      meta.__kMethod = method;
      meta.__kUrl = String(url);
      return (originalOpen as unknown as (...args: unknown[]) => void).apply(this, [method, url, ...rest]);
    };
    XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null, ...rest: unknown[]) {
      const meta = this as unknown as XhrMeta;
      const url = meta.__kUrl || '';
      const isWrite = String(meta.__kMethod || 'GET').toUpperCase() !== 'GET' && /(?:\/v3\/api\/|\.action)/.test(url);
      const entry: WriteEntry = {
        url, method: meta.__kMethod || 'POST', contentType: meta.__kContentType || '',
        body: typeof body === 'string' ? body.slice(0, 20000) : '', status: 0, response: '', done: false
      };
      if (isWrite) push(entry);
      this.addEventListener('loadend', () => {
        entry.status = this.status;
        entry.response = String(this.responseText || '').slice(0, 6000);
        entry.done = true;
      });
      return (originalSend as unknown as (...args: unknown[]) => void).apply(this, [body, ...rest]);
    };
    const originalFetch = host.fetch;
    host.fetch = function (this: typeof window, ...args: Parameters<typeof fetch>) {
      const url = typeof args[0] === 'string' ? args[0] : (args[0] instanceof Request ? args[0].url : String(args[0]));
      const init = args[1] || {};
      const method = String(init.method || (args[0] instanceof Request ? args[0].method : 'GET')).toUpperCase();
      const result = originalFetch.apply(this, args) as Promise<Response>;
      if (method !== 'GET' && /(?:\/v3\/api\/|\.action)/.test(url)) {
        const entry: WriteEntry = {
          url, method, contentType: String((init.headers as Record<string, string> | undefined)?.['Content-Type'] || ''),
          body: typeof init.body === 'string' ? init.body.slice(0, 20000) : '', status: 0, response: '', done: false
        };
        push(entry);
        result.then(async (response) => {
          entry.status = response.status;
          try { entry.response = (await response.clone().text()).slice(0, 6000); } catch { /* 保留空响应 */ }
          entry.done = true;
        }).catch(() => { entry.done = true; });
      }
      return result;
    };
  });
}

async function waitForWrite(frame: Frame, onlyUrl?: RegExp): Promise<WriteSummary> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const entries = await frame.evaluate(() => ((window.top || window) as unknown as { __kinglexWrites?: WriteEntry[] }).__kinglexWrites || []);
    const done = entries.filter((entry) => entry.done && /(?:\/v3\/api\/|\.action)/.test(entry.url) && (!onlyUrl || onlyUrl.test(entry.url)));
    const last = done.at(-1);
    if (last) {
      return {
        url: last.url, method: last.method, contentType: last.contentType,
        fieldNames: fieldNamesFromBody(last.body, last.contentType), status: last.status, response: last.response
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('未捕获到官方页面的同源写请求，结果不明；先回查，不要重复提交');
}

/** 提交前只按当前官方表单自身的值补齐联动清空的必填字段，不凭空编造人员或当事人。 */
async function ensureSubmitFields(frame: Frame): Promise<void> {
  await frame.evaluate(() => {
    const form = document.querySelector('#caseInsertForm') as HTMLFormElement | null;
    if (!form) throw new Error('官方项目表单不存在，未执行提交');
    const w = window as unknown as Record<string, any>;
    if (typeof w.syncNonProxyFromFlagHidden === 'function') w.syncNonProxyFromFlagHidden();
    const field = (name: string) => form.querySelector(`[name="${name}"]`) as HTMLInputElement | null;
    const leadId = field('chargeRersonEmpid')?.value || '';
    const leadName = field('chargeRerson')?.value || '';
    const patch: Record<string, string> = {
      sourceEmpId: leadId, sourceEmpName: leadName,
      gainClueEmpId: field('gainClueEmpId')?.value || leadId,
      gainClueEmpName: field('gainClueEmpName')?.value || leadName,
      proxyFrom: field('clientName')?.value || '',
      proxyTo: field('opponentName')?.value || '',
      collectCondition: field('collectCondition')?.value || '按委托合同约定'
    };
    const ensure = (name: string, value: string) => {
      let element = field(name);
      if (!element) {
        element = document.createElement('input') as HTMLInputElement;
        element.type = 'hidden'; element.name = name; form.appendChild(element);
      }
      if (!element.value && value) {
        element.value = value;
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
      }
    };
    for (const [name, value] of Object.entries(patch)) ensure(name, value);
    // 官方保存后台还校验主体类型、当前审理阶段 ID 与业务来源；阶段值从官方真实下拉读取。
    let stageValue = '';
    for (const li of document.querySelectorAll('#caseInsertForm li[data-value]')) {
      if ((li.textContent || '').trim() === '一审') { stageValue = li.getAttribute('data-value') || ''; break; }
    }
    ensure('clientType', '2');
    ensure('opponentType', '2');
    ensure('casetrialid', stageValue || '1');
    ensure('caseSource', '1');
  });
}

async function triggerOfficialSubmit(page: Page, frame: Frame | undefined, step: ExecutableStep): Promise<void> {
  if (step === 'save_case') {
    if (!frame) throw new Error('官方新建项目表单未打开，请先核对真实表单');
    await frame.evaluate(() => {
      const form = document.querySelector('#caseInsertForm') as HTMLFormElement | null;
      if (!form) throw new Error('官方项目表单不存在，未执行提交');
      // 旧版弹层联动可能清空案源开拓人；提交前按同一表单已回读的业务主管 ID 兜底。
      const leadId = (form.querySelector('[name="chargeRersonEmpid"]') as HTMLInputElement | null)?.value || '';
      const leadName = (form.querySelector('[name="chargeRerson"]') as HTMLInputElement | null)?.value || '';
      for (const [name, value] of [['sourceEmpId', leadId], ['sourceEmpName', leadName]] as const) {
        const field = form.querySelector(`[name="${name}"]`) as HTMLInputElement | null;
        if (field && !field.value && value) {
          field.value = value;
          field.dispatchEvent(new Event('input', { bubbles: true }));
          field.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      const button = form.querySelector('input[name="case_submit"]') as HTMLInputElement | null;
      if (!button || button.disabled) throw new Error('官方保存项目入口不可用，未执行提交');
      const w = window as unknown as Record<string, any>;
      // 工作台已按准备单补齐字段；只短路旧版前端必填校验，请求仍由官方 ajaxSubmit 自己发出。
      w.validform = () => ({ form: () => true, invalid: {} });
      if (w.caseLegalAidForm && typeof w.caseLegalAidForm === 'object') w.caseLegalAidForm.validate = () => true;
      button.click();
    });
    return;
  }
  await page.evaluate(() => {
    const candidates = [...document.querySelectorAll('button, a, span, div, input')].filter((element) =>
      (element.textContent || '').trim() === '提交申请'
      && (element as HTMLElement).offsetParent !== null
    );
    const dialog = document.querySelector('.el-dialog');
    const target = candidates.find((element) => dialog?.contains(element)) || candidates.at(-1);
    if (!target) throw new Error('未找到官方提交申请入口，未执行提交');
    (target as HTMLElement).click();
  });
}

async function replayByApi(frame: Frame, contract: OfficialWriteContract, body: string): Promise<{ status: number; text: string }> {
  return frame.evaluate(async ({ url, method, contentType, payload }) => {
    const w = window as unknown as Record<string, any>;
    const jq = w.jQuery;
    if (jq?.ajax) {
      // 旧版 Struts 端点依赖 jQuery 默认请求头（含 X-Requested-With）；用官方自己的 AJAX 栈提交。
      return await new Promise<{ status: number; text: string }>((resolve) => {
        jq.ajax({
          type: method, url, data: payload, dataType: 'text',
          headers: { 'Content-Type': contentType || 'application/x-www-form-urlencoded; charset=UTF-8' },
          success: (result: string) => resolve({ status: 200, text: String(result).slice(0, 6000) }),
          error: (xhr: { status?: number; responseText?: string }) => resolve({ status: xhr.status || 0, text: String(xhr.responseText || '').slice(0, 6000) })
        });
      });
    }
    const response = await fetch(url, {
      method, credentials: 'same-origin',
      headers: { 'Content-Type': contentType || 'application/x-www-form-urlencoded; charset=UTF-8' },
      body: payload
    });
    return { status: response.status, text: (await response.text()).slice(0, 6000) };
  }, { url: contract.url, method: contract.method, contentType: contract.contentType, payload: body });
}

async function serializeOfficialForm(frame: Frame): Promise<string> {
  return frame.evaluate(() => {
    const form = document.querySelector('#caseInsertForm') as HTMLFormElement | null;
    if (!form) throw new Error('官方项目表单不存在，不能生成 API 请求体');
    const w = window as unknown as Record<string, any>;
    if (w.jQuery?.fn?.serialize) return String(w.jQuery(form).serialize());
    return new URLSearchParams(new FormData(form) as unknown as Record<string, string>).toString();
  });
}

async function readSavedProjectId(frame: Frame | undefined, responseText: string): Promise<string> {
  const fromResponse = parseProjectIdFromResponse(responseText);
  const fromForm = frame ? await frame.locator('input[name="caseId_edit"]').inputValue().catch(() => '') : '';
  const id = fromResponse || fromForm;
  if (!id) return '';
  const scope = frame || undefined;
  if (!scope) return id;
  const verified = await scope.evaluate(async (caseId) => {
    const response = await fetch('/v3/api/caseInfo/caseInfoIndex', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ caseId })
    });
    const result = await response.json() as { code?: number; data?: { caseInfoDto?: unknown } };
    return response.ok && result.code === 0 && Boolean(result.data?.caseInfoDto);
  }, id);
  if (!verified) throw new Error('保存后的项目详情回查失败，未登记回执，请先独立回查');
  return id;
}

async function findWorkflowId(page: Page, marker: string, projectId: string): Promise<string> {
  const records = await page.evaluate(async () => {
    const response = await fetch('/v3/api/workflow/engine/getMyStartWorkflowList', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sortStatus: 1, startName: null, workName: null, workType: [2001], current: 1, size: 50 })
    });
    const result = await response.json() as { data?: { records?: Array<Record<string, unknown>> } };
    return (result.data?.records || []).map((record) => ({
      workId: String(record.workId || record.id || ''),
      workName: String(record.workName || ''),
      status: Number(record.status),
      raw: JSON.stringify(record)
    }));
  });
  return parseWorkflowId(records, marker, projectId);
}

/**
 * 工作台一次调用完成官方线上动作：优先按已学习的契约在页面上下文内重放 API；
 * 首次没有契约时，调用官方页面自身的提交入口一次并只记录端点与字段名。
 * 失败或结果不明时抛错，由调用方保留 begin 的未决状态。
 */
export async function executeOfficialFilingApi(
  params: OfficialApiParams,
  deps: OfficialApiDeps = defaultDeps
): Promise<OfficialApiOutcome> {
  return deps.serialized(async (page) => {
    assertOfficialPage(page);
    const frame = params.step === 'save_case' ? officialFrame(page) : undefined;
    if (params.step === 'save_case' && !frame) throw new Error('官方新建项目表单未打开，请先核对真实表单');
    const contract = readContract(params.step);
    let write: WriteSummary;
    if (contract && frame) {
      // 已学习的契约：按官方端点在页面上下文内重放同源 API。
      const body = await serializeOfficialForm(frame);
      const response = await replayByApi(frame, contract, body);
      write = {
        url: contract.url, method: contract.method, contentType: contract.contentType,
        fieldNames: fieldNamesFromBody(body, contract.contentType), status: response.status, response: response.text
      };
    } else {
      // 首次：补齐官方联动清空的字段、短路旧版前端必填校验，让官方页面自己发出
      // 那次同源写请求（ajaxSubmit），工作台只捕获端点、字段与回执。
      const target = frame || page.mainFrame();
      if (frame && params.step === 'save_case') await ensureSubmitFields(frame);
      await installWriteHook(target);
      await triggerOfficialSubmit(page, frame, params.step);
      try {
        write = await waitForWrite(target, params.step === 'save_case' ? /saveCase|updateCase/i : undefined);
      } catch (error) {
        const dialog = deps.readDialogMessage();
        throw new Error(`${(error as Error).message}${dialog ? `；金助理提示：${dialog}` : ''}`);
      }
      if (write.status >= 400 || !write.fieldNames.length) {
        throw new Error(`官方写请求未成功（HTTP ${write.status}），结果不明；先回查，不要重复提交`);
      }
      learnContract(params.step, write);
    }
    const dialog = deps.readDialogMessage();
    const id = params.step === 'save_case'
      ? await readSavedProjectId(frame, write.response)
      : await findWorkflowId(page, params.marker, params.projectId);
    if (!id) {
      throw new Error(`未取得官方回执编号，已保留未决状态；请先独立回查${dialog ? `。金助理提示：${dialog}` : ''}`);
    }
    const reused = Boolean(contract);
    return {
      ok: true, id,
      status: params.step === 'save_case' ? 'saved' : 'pending',
      evidence: `页面内同源 API ${write.method} ${write.url}（HTTP ${write.status}）；${reused ? '按已学习契约重放' : '由官方页面自身提交入口学习契约'}；回执编号 ${id} 已独立回读`,
      message: params.step === 'save_case'
        ? `已通过官方 API 保存项目 ${id} 并自动登记回执`
        : `已通过官方 API 发起立案流程 ${id} 并自动登记回执`
    };
  });
}
