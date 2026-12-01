import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright-core';
import type { FilingDraft, KinglexFilingProgress } from '@litigation/shared';
import type { ApprovalRouteDependencies } from '../kinglexBrowser.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-kinglex-dom-'));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-kinglex-dom-private-'));
const {
  observeApprovalRoute,
  selectAndConfirmApprovalRoute,
  observeOfficialParties
} = await import('../kinglexBrowser.js');

test.after(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(process.env.KINGLEX_DATA_ROOT!, { recursive: true, force: true });
});

interface FakeNode {
  visible: boolean;
  attributes: Record<string, string>;
  value: string;
  text: string;
  disabled: boolean;
  clicks: number;
  children: Record<string, FakeNode[]>;
  onClick?: () => void;
}

function node(input: Partial<FakeNode> = {}): FakeNode {
  return {
    visible: input.visible ?? true,
    attributes: input.attributes || {},
    value: input.value || '',
    text: input.text || '',
    disabled: input.disabled || false,
    clicks: 0,
    children: input.children || {},
    onClick: input.onClick
  };
}

class FakeLocator {
  constructor(readonly nodes: FakeNode[]) {}
  async count(): Promise<number> { return this.nodes.length; }
  nth(index: number): FakeLocator { return new FakeLocator(this.nodes[index] ? [this.nodes[index]] : []); }
  first(): FakeLocator { return this.nth(0); }
  filter(options: { visible?: boolean }): FakeLocator {
    return new FakeLocator(options.visible === undefined ? this.nodes : this.nodes.filter((item) => item.visible === options.visible));
  }
  locator(selector: string): FakeLocator {
    return new FakeLocator(this.nodes.flatMap((item) => item.children[selector] || []));
  }
  getByText(text: string | RegExp): FakeLocator {
    if (typeof text !== 'string') return new FakeLocator([]);
    const registered = this.nodes.flatMap((item) => item.children[`text:${text}`] || []);
    if (registered.length) return new FakeLocator(registered);
    return new FakeLocator(this.nodes.filter((item) => item.text === text));
  }
  async getAttribute(name: string): Promise<string | null> { return this.nodes[0]?.attributes[name] ?? null; }
  async innerText(): Promise<string> { return this.nodes[0]?.text || ''; }
  async inputValue(): Promise<string> { return this.nodes[0]?.value || ''; }
  async isDisabled(): Promise<boolean> { return this.nodes[0]?.disabled || false; }
  async isVisible(): Promise<boolean> { return this.nodes[0]?.visible || false; }
  async fill(value: string): Promise<void> { if (this.nodes[0]) this.nodes[0].value = value; }
  async click(): Promise<void> {
    const target = this.nodes[0];
    if (!target) throw new Error('模拟 DOM 点击目标不存在');
    target.clicks += 1;
    target.onClick?.();
  }
  async waitFor(options: { state: 'visible' | 'hidden' }): Promise<void> {
    const visible = this.nodes[0]?.visible || false;
    if (options.state === 'visible' && !visible) throw new Error('模拟 DOM 未显示');
    if (options.state === 'hidden' && visible) throw new Error('模拟 DOM 未隐藏');
  }
}

class FakePage extends FakeLocator {
  readonly root = node();
  lastSearch = '';
  constructor(private readonly pageUrl = 'https://www.kinglex.cn/ui/project/caseHome?ids=SYNTHETIC-PROJECT') {
    super([node()]);
    this.nodes[0] = this.root;
  }
  url(): string { return this.pageUrl; }
  isClosed(): boolean { return false; }
  context(): { pages: () => FakePage[] } { return { pages: () => [this] }; }
  async waitForTimeout(): Promise<void> { /* 模拟回读是同步完成的 */ }
  async waitForResponse(predicate: (response: unknown) => boolean): Promise<unknown> {
    // 让调用方先执行搜索按钮 click，再判断其观察到的合成响应。
    await Promise.resolve();
    const response = {
      request: () => ({ method: () => 'POST', postData: () => `query=${encodeURIComponent(this.lastSearch)}` }),
      ok: () => true
    };
    if (!predicate(response)) throw new Error('模拟响应未匹配本次检索');
    return response;
  }
  asPage(): Page { return this as unknown as Page; }
}

const APPROVAL_ROW_XPATH = 'xpath=ancestor::div[contains(@class,"k-apply-cell")][1]';
const APPROVAL_TRIGGER = '[role="combobox"][aria-controls][aria-expanded], button[aria-controls][aria-expanded], input[aria-controls][aria-expanded]';
const APPROVAL_LOCAL_OPTIONS = '[data-approval-options], .approval-options, .approver-options';
const APPROVAL_ITEMS = 'li[data-id], li[data-emp-id], li[data-empid], [role="option"][data-id], [role="option"][data-emp-id], [role="option"][data-empid]';
const APPROVAL_NAME_CHILDREN = '[data-approver-name], [data-emp-name], .approver-name';
const APPROVAL_ROLE_CHILDREN = '[data-approver-role], [data-role-name], .approver-role';
const APPROVAL_SELECTED_TAGS = '.approval-tags [data-id], .approval-tags [data-emp-id], .approval-tags [data-empid], .approval-tags [data-value]';

interface FakeApprover {
  name?: string;
  role?: string;
  empId?: string;
  text?: string;
}

function approvalFixture(input: { expanded?: boolean; folded?: boolean; candidates?: FakeApprover[] } = {}) {
  const expanded = input.expanded ?? true;
  const flow = node({ value: '立案申请流程' });
  const tags = node({ text: input.folded ? '合成主管 +2' : '合成主管' });
  const hidden = node({ value: '' });
  const candidates = (input.candidates || [{ name: '叶慧如', role: '风控专员', empId: 'SYNTHETIC-APPROVER' }]).map((candidate) => {
    const item = node({
      text: candidate.text || '',
      attributes: {
        ...(candidate.name === undefined ? {} : { 'data-name': candidate.name }),
        ...(candidate.role === undefined ? {} : { 'data-role': candidate.role }),
        'data-id': candidate.empId || ''
      },
      children: { [APPROVAL_NAME_CHILDREN]: [], [APPROVAL_ROLE_CHILDREN]: [] }
    });
    item.onClick = () => {
      hidden.value = candidate.empId || '';
      tags.text = `${candidate.name || ''} 合成主管`.trim();
    };
    return item;
  });
  const options = node({
    visible: expanded,
    attributes: { id: 'approval-options' },
    children: { [APPROVAL_ITEMS]: candidates }
  });
  const trigger = node({ attributes: { role: 'combobox', 'aria-controls': 'approval-options', 'aria-expanded': expanded ? 'true' : 'false' } });
  trigger.onClick = () => {
    trigger.attributes['aria-expanded'] = 'true';
    options.visible = true;
  };
  const row = node({
    children: {
      '.approval-tags': [tags],
      [APPROVAL_TRIGGER]: [trigger],
      [APPROVAL_LOCAL_OPTIONS]: [],
      'input[type="hidden"]': [hidden],
      [APPROVAL_SELECTED_TAGS]: []
    }
  });
  const label = node({ children: { [APPROVAL_ROW_XPATH]: [row] } });
  const page = new FakePage();
  page.root.children = {
    'input[placeholder="选择相关流程"]': [flow],
    '[id="approval-options"]': [options],
    'text:审批人': [label]
  };
  return { page, row, trigger, options, candidates, hidden, tags };
}

function filingProgress(): KinglexFilingProgress {
  return {
    caseId: 'case_12345678', fingerprint: 'SYNTHETIC-FINGERPRINT', nextStep: 'submit_case',
    ids: { project: 'SYNTHETIC-PROJECT' }, draft: { approver: { name: '叶慧如', role: '风控专员', empId: '' } }
  } as unknown as KinglexFilingProgress;
}

function dependencies(progress: KinglexFilingProgress, writes: string[], readLatest?: (call: number) => KinglexFilingProgress): ApprovalRouteDependencies & { reads: () => number } {
  let reads = 0;
  return {
    readLatest: async () => { reads += 1; return readLatest?.(reads) || progress; },
    writeConfirmedRoute: async (_caseId, summary) => { writes.push(summary); },
    reads: () => reads
  };
}

test('observeApprovalRoute 纯观察且开始/结束各校验一次指纹，不点击也不写台账', async () => {
  const fixture = approvalFixture();
  const progress = filingProgress();
  const writes: string[] = [];
  const deps = dependencies(progress, writes);
  const observed = await observeApprovalRoute(fixture.page.asPage(), progress, deps);
  assert.equal(observed.approver.empId, 'SYNTHETIC-APPROVER');
  assert.equal('parts' in observed, false, '纯观察结果不得把 Locator 泄漏到路由响应');
  assert.doesNotThrow(() => JSON.stringify(observed));
  assert.equal(deps.reads(), 2);
  assert.equal(fixture.trigger.clicks, 0);
  assert.equal(fixture.candidates[0].clicks, 0);
  assert.deepEqual(writes, []);
});

test('观察结束时指纹变化会拒绝旧页面，不点击候选人', async () => {
  const fixture = approvalFixture();
  const progress = filingProgress();
  const writes: string[] = [];
  const deps = dependencies(progress, writes, (call) => call === 1 ? progress : { ...progress, fingerprint: 'NEW-PREPARATION' });
  await assert.rejects(() => observeApprovalRoute(fixture.page.asPage(), progress, deps), /指纹或项目状态已变化/);
  assert.equal(deps.reads(), 2);
  assert.equal(fixture.candidates[0].clicks, 0);
  assert.deepEqual(writes, []);
});

test('安全展开后 select/confirm 才点击并写台账，confirm 前指纹竞态禁止落账', async () => {
  const successFixture = approvalFixture({ expanded: false });
  const progress = filingProgress();
  const writes: string[] = [];
  const success = await selectAndConfirmApprovalRoute(successFixture.page.asPage(), progress, dependencies(progress, writes));
  assert.equal(successFixture.trigger.clicks, 1);
  assert.equal(successFixture.candidates[0].clicks, 1);
  assert.equal(successFixture.hidden.value, 'SYNTHETIC-APPROVER');
  assert.equal(writes.length, 1);
  assert.match(success.routeSummary, /叶慧如/);

  const raceFixture = approvalFixture();
  const raceWrites: string[] = [];
  const raceDeps = dependencies(progress, raceWrites, (call) => call < 5 ? progress : { ...progress, fingerprint: 'NEW-PREPARATION' });
  await assert.rejects(() => selectAndConfirmApprovalRoute(raceFixture.page.asPage(), progress, raceDeps), /指纹或项目状态已变化/);
  assert.equal(raceDeps.reads(), 5, '第五次是 confirm 前的最后指纹校验');
  assert.equal(raceFixture.candidates[0].clicks, 1, '竞态测试允许先在模拟表单选择，但绝不能写入新准备单');
  assert.deepEqual(raceWrites, []);
});

test('审批候选不能用任意文本猜姓名角色，折叠 +N 在观察阶段即拒绝', async () => {
  const progress = filingProgress();
  const writes: string[] = [];
  const inferred = approvalFixture({ candidates: [{ text: '叶慧如 风控专员', empId: 'SYNTHETIC-APPROVER' }] });
  await assert.rejects(() => observeApprovalRoute(inferred.page.asPage(), progress, dependencies(progress, writes)), /唯一匹配数为 0/);
  assert.equal(inferred.candidates[0].clicks, 0);
  const folded = approvalFixture({ folded: true });
  await assert.rejects(() => observeApprovalRoute(folded.page.asPage(), progress, dependencies(progress, writes)), /\+N/);
  assert.equal(folded.candidates[0].clicks, 0);
  assert.deepEqual(writes, []);
});

test('无明确 ARIA 关联时不自动展开全页猜测控件，返回人工动作且不写台账', async () => {
  const fixture = approvalFixture({ expanded: false });
  fixture.row.children[APPROVAL_TRIGGER] = [];
  const progress = filingProgress();
  const writes: string[] = [];
  await assert.rejects(() => selectAndConfirmApprovalRoute(fixture.page.asPage(), progress, dependencies(progress, writes)), /人工展开默认审批人选择器/);
  assert.equal(fixture.candidates[0].clicks, 0);
  assert.deepEqual(writes, []);
});
const PARTY_ITEMS = 'ul li, [role="option"]';
const PARTY_POPUP_XPATH = 'xpath=ancestor::div[contains(@class,"tanchukuang")][1]';

interface FakePartyResult { role: 'client' | 'opponent'; name: string; id: string }

function partyFixture(results: FakePartyResult[], existing?: { role: 'client' | 'opponent'; name: string; id: string }) {
  const page = new FakePage();
  const frame = new FakeLocator([node()]);
  const frameRoot = frame.nodes[0];
  const fields = {
    clientName: node({ value: existing?.role === 'client' ? existing.name : '' }),
    clientId: node({ value: existing?.role === 'client' ? existing.id : '' }),
    opponentName: node({ value: existing?.role === 'opponent' ? existing.name : '' }),
    opponentId: node({ value: existing?.role === 'opponent' ? existing.id : '' })
  };
  const triggers: FakeNode[] = [];
  const items: FakeNode[] = [];
  const registerRole = (role: 'client' | 'opponent') => {
    const client = role === 'client';
    const query = node({ visible: false });
    const trigger = node();
    const search = node();
    const close = node();
    triggers.push(trigger);
    trigger.onClick = () => { query.visible = true; };
    search.onClick = () => { page.lastSearch = query.value; };
    close.onClick = () => { query.visible = false; };
    const roleResults = results.filter((item) => item.role === role).map((result) => {
      const item = node({ text: result.name, attributes: { 'data-id': result.id }, children: { 'input, textarea': [] } });
      item.onClick = () => {
        const nameField = fields[client ? 'clientName' : 'opponentName'];
        const idField = fields[client ? 'clientId' : 'opponentId'];
        nameField.value = nameField.value ? `${nameField.value},${result.name}` : result.name;
        idField.value = idField.value ? `${idField.value},${result.id}` : result.id;
      };
      items.push(item);
      return item;
    });
    const popup = node({ children: { [PARTY_ITEMS]: roleResults } });
    query.children[PARTY_POPUP_XPATH] = [popup];
    const queryName = client ? 'clinet_querytext' : 'opponent_querytext';
    const searchName = client ? 'clinet_searchBut' : 'opponent_searchBut';
    frameRoot.children[client ? '#client1' : '#opponent'] = [trigger];
    frameRoot.children[`input[name="${queryName}"]`] = [query];
    frameRoot.children[`input[name="${searchName}"]`] = [search];
    frameRoot.children[`i.${client ? 'clinet_tanchukuang_i' : 'opponent_tanchukuang_i'}`] = [close];
  };
  registerRole('client');
  registerRole('opponent');
  for (const [name, field] of Object.entries(fields)) frameRoot.children[`input[name="${name}"]`] = [field];
  return { page, frame, fields, triggers, items };
}

function partyDraft(clients: string[], opponents: string[] = [], noOpponentReason = '合成无对方原因'): FilingDraft {
  return {
    clients: clients.map((name) => ({ name, aliases: [] })),
    opponents: opponents.map((name) => ({ name, aliases: [] })),
    noOpponentReason
  } as unknown as FilingDraft;
}

test('模拟官方表单逐人唯一检索，分别回读每位委托人和对方的官方 ID 与证据', async () => {
  const fixture = partyFixture([
    { role: 'client', name: '合成甲', id: 'CLIENT-A' },
    { role: 'client', name: '合成乙', id: 'CLIENT-B' },
    { role: 'opponent', name: '合成丙', id: 'OPPONENT-C' }
  ]);
  const observed = await observeOfficialParties(fixture.page.asPage(), fixture.frame as never, partyDraft(['合成甲', '合成乙'], ['合成丙'], ''));
  assert.equal(observed.allMatched, true);
  assert.equal(observed.clientMatch, 'matched');
  assert.deepEqual(observed.parties.map((party) => party.officialId), ['CLIENT-A', 'CLIENT-B', 'OPPONENT-C']);
  assert.match(observed.parties[0].matchEvidence, /CLIENT-A/);
  assert.match(observed.parties[1].matchEvidence, /CLIENT-B/);
  assert.match(observed.parties[2].matchEvidence, /OPPONENT-C/);
  assert.equal(new Set(observed.parties.map((party) => party.matchEvidence)).size, 3);
});

test('模拟多个或零个精确同名结果均不选择、不新增，已有不同人不得覆盖', async () => {
  const multiple = partyFixture([
    { role: 'client', name: '合成甲', id: 'CLIENT-A1' },
    { role: 'client', name: '合成甲', id: 'CLIENT-A2' }
  ]);
  const multipleResult = await observeOfficialParties(multiple.page.asPage(), multiple.frame as never, partyDraft(['合成甲']));
  assert.equal(multipleResult.allMatched, false);
  assert.equal(multipleResult.clientMatch, '');
  assert.equal(multipleResult.parties[0].officialId, '');
  assert.match(multipleResult.parties[0].matchEvidence, /结果为 2 项/);
  assert.ok(multiple.items.every((item) => item.clicks === 0));
  assert.equal(multiple.fields.clientName.value, '');

  const missing = partyFixture([{ role: 'client', name: '合成其他人', id: 'OTHER' }]);
  const missingResult = await observeOfficialParties(missing.page.asPage(), missing.frame as never, partyDraft(['合成甲']));
  assert.match(missingResult.parties[0].matchEvidence, /结果为 0 项/);
  assert.ok(missing.items.every((item) => item.clicks === 0));

  const existing = partyFixture([{ role: 'client', name: '合成甲', id: 'CLIENT-A' }], { role: 'client', name: '既有不同人', id: 'DIFFERENT' });
  await assert.rejects(() => observeOfficialParties(existing.page.asPage(), existing.frame as never, partyDraft(['合成甲'])), /已有不同的委托人/);
  assert.equal(existing.triggers[0].clicks, 0);
  assert.equal(existing.fields.clientName.value, '既有不同人');
  assert.equal(existing.fields.clientId.value, 'DIFFERENT');
});
