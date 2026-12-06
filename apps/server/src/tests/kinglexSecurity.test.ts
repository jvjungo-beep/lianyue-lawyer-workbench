import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-kinglex-security-'));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-kinglex-security-private-'));
process.env.KINGLEX_ENABLED = '1';
process.env.KINGLEX_ACCOUNT = '';
process.env.KINGLEX_PASSWORD = '';
const { createApp } = await import('../index.js');
const { assertTrustedKinglexUrl, sessionIdentity, installPageDialogGuard, takePageDialogMessage, uniqueApproverMatch, observedRouteSummary, filingFormAction, summarizeObservedParties, factualAllocationReview, legalAidBrowserAction, uniqueCurrentAccountCandidateIndex } = await import('../kinglexBrowser.js');
const { closeAllCaseWatchers } = await import('../caseManager.js');
const { cdpEndpoint, hasCredentials, profileDir, saveCredentials } = await import('../kinglexBrowser.js');

test('隔离目录独立保存金助理凭据和浏览器资料，且不连接正式浏览器', async () => {
  const privateRoot = process.env.KINGLEX_DATA_ROOT!;
  const previousAccount = process.env.KINGLEX_ACCOUNT!;
  const previousPassword = process.env.KINGLEX_PASSWORD!;
  const credentialsPath = path.join(privateRoot, 'credentials.json');
  try {
    process.env.KINGLEX_ACCOUNT = 'fixture-global-account';
    process.env.KINGLEX_PASSWORD = 'fixture-global-password';
    assert.equal(hasCredentials(), false);
    assert.equal(profileDir(), path.join(privateRoot, 'profile'));
    assert.equal(cdpEndpoint(), null);
    await saveCredentials('fixture-isolated-account', 'fixture-isolated-password');
    assert.equal(hasCredentials(), true);
    assert.equal(fs.statSync(credentialsPath).mode & 0o777, 0o600);
    assert.equal(JSON.parse(fs.readFileSync(credentialsPath, 'utf-8')).account, 'fixture-isolated-account');
  } finally {
    process.env.KINGLEX_ACCOUNT = previousAccount;
    process.env.KINGLEX_PASSWORD = previousPassword;
    fs.rmSync(credentialsPath, { force: true });
  }
});

test('金助理敏感接口要求工作台标识和本机来源，捕获接口默认关闭', async () => {
  const app = await createApp();
  try {
    const missing = await app.inject({ method: 'POST', url: '/api/kinglex/filing/prepare', payload: {} });
    assert.equal(missing.statusCode, 403);
    const foreign = await app.inject({ method: 'POST', url: '/api/kinglex/session/open', headers: { 'x-litigation-workbench': '1', origin: 'https://untrusted.invalid' } });
    assert.equal(foreign.statusCode, 403);
    const capture = await app.inject({ method: 'POST', url: '/api/kinglex/session/capture-start', headers: { 'x-litigation-workbench': '1' } });
    assert.equal(capture.statusCode, 404);
    const local = await app.inject({ method: 'POST', url: '/api/kinglex/filing/prepare', headers: { 'x-litigation-workbench': '1', origin: 'http://127.0.0.1:5173', host: '127.0.0.1:5173' }, payload: { caseId: 'case_12345678' } });
    assert.notEqual(local.statusCode, 403, '通过来源校验的请求才能进入业务参数验证');
    const autoExecute = await app.inject({ method: 'POST', url: '/api/kinglex/filing/execute', headers: { 'x-litigation-workbench': '1', origin: 'http://127.0.0.1:5173', host: '127.0.0.1:5173' }, payload: { caseId: 'case_12345678', step: 'verify', fingerprint: 'x', runId: 'y' } });
    assert.notEqual(autoExecute.statusCode, 200, '独立回查不能走自动写入通道');
  } finally { await app.close(); }
});

test('凭据与资料填写仅允许固定 HTTPS 官方来源', () => {
  assert.doesNotThrow(() => assertTrustedKinglexUrl('https://www.kinglex.cn/ui/login'));
  for (const url of [
    'http://www.kinglex.cn/ui/login', 'https://www.kinglex.cn.evil.invalid/ui/login',
    'https://evil.invalid/?next=kinglex.cn/ui/login', 'https://user:pass@www.kinglex.cn/ui/login'
  ]) assert.throws(() => assertTrustedKinglexUrl(url), /停止自动登录/);
});

test('登录机构从真实响应的嵌套字段读取，并核对固定律师事务所', () => {
  assert.deepEqual(sessionIdentity({ user: { empName: '合成用户', company: { companyName: '广东连越（深圳）律师事务所' } } }), { empName: '合成用户', companyName: '广东连越（深圳）律师事务所' });
  assert.equal(sessionIdentity({ user: { empName: '合成用户', company: { companyName: '合成其他机构' } } }).companyName, '合成其他机构');
});

test('多个 CDP 客户端重复关闭同一提示时，工作台不会崩溃', async () => {
  const { EventEmitter } = await import('node:events');
  const events = new EventEmitter();
  const page = events as unknown as import('playwright-core').Page;
  installPageDialogGuard(page); installPageDialogGuard(page);
  events.emit('dialog', {
    message: () => '合成校验提示',
    dismiss: async () => { throw new Error('Protocol error (Page.handleJavaScriptDialog): No dialog is showing'); }
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(takePageDialogMessage(), '合成校验提示');
});

test('默认审批人必须姓名+角色唯一匹配，审批链摘要只能由回读值生成', () => {
  const expected = { name: '叶慧如', role: '风控专员', empId: '' };
  const actual = { ...expected, empId: 'SYNTHETIC-APPROVER-1' };
  assert.equal(uniqueApproverMatch([{ ...actual }, { name: '合成其他', role: '律师', empId: 'OTHER' }], expected).empId, actual.empId);
  assert.throws(() => uniqueApproverMatch([], expected), /唯一匹配数为 0/);
  assert.throws(() => uniqueApproverMatch([{ ...actual, role: '律师' }], expected), /唯一匹配数为 0/);
  assert.throws(() => uniqueApproverMatch([{ ...actual }, { ...actual }], expected), /唯一匹配数为 2/);
  assert.throws(() => uniqueApproverMatch([actual, { ...actual, role: '律师', empId: 'OTHER-ROLE' }], expected), /同名不同角色/);
  assert.throws(() => uniqueApproverMatch([{ ...actual, empId: '' }], expected), /empId/);
  assert.throws(() => uniqueApproverMatch([actual, { ...actual, empId: '' }], expected), /唯一匹配数为 2/);
  assert.equal(observedRouteSummary('立案申请流程', '叶慧如 合成主管', actual), `审批流程：立案申请流程；审批人：叶慧如 合成主管；默认审批人已核对：叶慧如（风控专员，empId=${actual.empId}）`);
  assert.throws(() => observedRouteSummary('立案申请流程', '叶慧如+2', actual), /展开完整审批链/);
  assert.throws(() => observedRouteSummary('立案申请流程', '合成主管', actual), /未显示/);
  assert.throws(() => observedRouteSummary('立案申请流程', '叶慧如甲 合成主管', actual), /未显示/, '不能用任意文本包含推定审批人姓名');
});

test('已保存项目即使非民事或续提也优先进入审批观察，未保存项目才走新表单', () => {
  const saved = { ids: { project: 'SYNTHETIC-PROJECT' }, nextStep: 'submit_case' as const };
  assert.equal(filingFormAction(saved), 'observe_saved_approval');
  assert.equal(filingFormAction({ ...saved, ids: { project: 'RESUME-PROJECT' } }), 'observe_saved_approval');
  assert.equal(filingFormAction({ ids: {}, nextStep: 'submit_case' }), 'new_form');
});

test('observedParties 逐人判断全部匹配，无对方必须保留原因', () => {
  const client = { role: 'client' as const, name: '合成甲', officialId: 'CLIENT-1', matchSource: '模拟官方检索', matchEvidence: '唯一结果并回读 CLIENT-1' };
  const opponent = { role: 'opponent' as const, name: '合成乙', officialId: 'OPPONENT-1', matchSource: '模拟官方检索', matchEvidence: '唯一结果并回读 OPPONENT-1' };
  const matched = summarizeObservedParties([client, opponent], '');
  assert.equal(matched.allMatched, true);
  assert.equal(matched.clientMatch, 'matched');
  assert.notEqual(matched.parties[0].matchEvidence, matched.parties[1].matchEvidence);
  const multiple = summarizeObservedParties([client, { ...opponent, officialId: '', matchEvidence: '精确同名结果为 2 项，未选择' }], '');
  assert.equal(multiple.allMatched, false);
  assert.equal(multiple.clientMatch, '');
  assert.equal(summarizeObservedParties([client], '').allMatched, false);
  assert.equal(summarizeObservedParties([client], '合成非对抗事项无对方').allMatched, true);
});

test('合办人员存在时分配复核留待人工，无合办只生成真实回读事实', () => {
  const defaults = {
    team: { teamId: 'TEAM-1', teamName: '合成账号', displayLabel: '合成账号律师团队' },
    businessSupervisor: { empId: 'EMP-1', name: '合成账号' },
    leadLawyer: { empId: 'EMP-1', name: '合成账号' }
  };
  const source = { empId: 'EMP-1', name: '合成账号' };
  const clue = { empId: 'EMP-1', name: '合成账号' };
  assert.equal(factualAllocationReview(defaults, source, clue, true), undefined);
  const review = factualAllocationReview(defaults, source, clue, false);
  assert.match(review || '', /teamId=TEAM-1/);
  assert.match(review || '', /案源开拓人=合成账号/);
  assert.match(review || '', /未自动填写或推定分配比例/);
  assert.doesNotMatch(review || '', /合办人员=合成账号/, '绝不把本人默认成 undertakeLawyer 合办');
});

test('当前账号人员必须 empId 唯一且姓名精确，重复或缺 ID 不默认本人', () => {
  const me = { empId: 'EMP-ME', name: '合成账号' };
  assert.equal(uniqueCurrentAccountCandidateIndex([{ empId: 'EMP-OTHER', name: '合成账号' }, me], me.name, me.empId), 1);
  assert.throws(() => uniqueCurrentAccountCandidateIndex([me, me], me.name, me.empId), /唯一匹配数为 2/);
  assert.throws(() => uniqueCurrentAccountCandidateIndex([{ empId: '', name: me.name }], me.name, me.empId), /唯一匹配数为 0/);
  assert.throws(() => uniqueCurrentAccountCandidateIndex([{ empId: me.empId, name: '合成他人' }], me.name, me.empId), /未默认本人/);
});

test('法援控件禁用只记录真实依据，绝不自动选择“否”', () => {
  assert.deepEqual(legalAidBrowserAction('disabled_verified', '合成官方禁用提示', true), { action: 'record_disabled' });
  assert.deepEqual(legalAidBrowserAction(false, '旧草稿的真实禁用依据', true), { action: 'record_disabled' });
  assert.throws(() => legalAidBrowserAction(false, '', true), /不能默认选择“否”/);
  assert.throws(() => legalAidBrowserAction(true, '合成依据', true), /禁用不等于非法援/);
  assert.deepEqual(legalAidBrowserAction(false, '', false), { action: 'select', value: false });
  assert.deepEqual(legalAidBrowserAction(true, '', false), { action: 'select', value: true });
  assert.throws(() => legalAidBrowserAction('disabled_verified', '合成依据', false), /不自动改为“否”/);
});

test.after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(process.env.KINGLEX_DATA_ROOT!, { recursive: true, force: true });
});
