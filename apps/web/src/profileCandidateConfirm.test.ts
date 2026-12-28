import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CaseProfile, ProfileCandidate, ProfileConflict } from '@litigation/shared';
import { ApiError, api } from './api';
import {
  MANUAL_EDIT_CONFLICT_CODE,
  MANUAL_OVERWRITE_CONFIRM,
  acceptCandidateAndRefresh,
  candidateErrorMessage,
  CandidateReviewRequests,
  candidatesFromExtraction,
  classifyCandidateActionError,
  formatCandidateLocator,
  groupCandidatesForReview,
  pendingCandidateSnapshot,
  rejectCandidateAndRefresh
} from './profileCandidateReview';
import type { CandidateReviewDeps } from './profileCandidateReview';
import { ProfileCandidateReview } from './components/ProfileCandidateReview';

/**
 * v0.145 t4：案件概况「待确认」区前端回归。
 * 覆盖契约四条硬指标：路径与 t2 一致、冲突并排且不预选、409 二次确认、采纳后刷新概况。
 * 组件用 react-dom/server 真渲染（仓库无 jsdom），逻辑层用假 deps 驱动，避免只做源码正则。
 */

function profileFixture(): CaseProfile {
  return {
    caseId: 'case_1', caseName: '甲诉乙合同纠纷', caseNumber: '（2026）粤01民初1号',
    court: '测试法院', causeOfAction: '合同纠纷', stage: '一审', ourPosition: 'plaintiff',
    attorney: '张律师', ourParties: [{ name: '甲公司', aliases: [] }],
    opponentParties: [{ name: '乙公司', aliases: [] }], thirdParties: [],
    templateKey: 'civil_first', autoArchiveThreshold: 0.85, notes: '',
    updatedAt: '2026-12-11T00:00:00.000Z'
  };
}

function candidateFixture(overrides: Partial<ProfileCandidate> & { id: string }): ProfileCandidate {
  return {
    field: 'caseNumber',
    value: '（2026）粤01民初1号',
    status: 'pending',
    confidence: 0.9,
    quote: '本院受理（2026）粤01民初1号一案',
    quoteVerified: true,
    page: 1,
    source: '起诉状.md',
    docKind: 'complaint',
    ...overrides
  };
}

function conflictFixture(candidates: ProfileCandidate[], message = '案号存在 2 个不同取值'): ProfileConflict {
  return { id: 'conf_1', field: 'caseNumber', candidates, message, resolution: 'pending_manual' };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const UI_SESSION_OK = '{"ok":true}';
function uiSession(): Response {
  return new Response(UI_SESSION_OK, { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function withFetch(mock: typeof fetch): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  return () => { globalThis.fetch = original; };
}

function readSource(relPath: string): string {
  return readFileSync(fileURLToPath(new URL(relPath, import.meta.url)), 'utf8');
}

const noop = () => {};

/** 渲染确认区（真 SSR），返回 html 便于断言并排/出处/二次确认。 */
function renderReview(groups: Parameters<typeof ProfileCandidateReview>[0]['groups'], extra: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    React.createElement(ProfileCandidateReview, {
      groups,
      onAccept: noop,
      onReject: noop,
      onConfirmOverwrite: noop,
      onCancelOverwrite: noop,
      ...extra
    } as Parameters<typeof ProfileCandidateReview>[0])
  );
}

test('api 路径与 t2 三个路由逐字一致，extractCaseProfile 保留且追加确认字段', async () => {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const candidate = candidateFixture({ id: 'cand_1' });
  const mock: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method || 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith('/api/ui-session')) return uiSession();
    if (url.endsWith('/api/cases/case_1/profile-candidates?status=pending')) {
      return json({ caseId: 'case_1', candidates: [candidate] });
    }
    if (url.endsWith('/api/cases/case_1/profile-candidates/cand_1/accept')) {
      return json({ ok: true, candidate: { ...candidate, status: 'confirmed' }, profile: profileFixture(), manualOverride: false });
    }
    if (url.endsWith('/api/cases/case_1/profile-candidates/cand_2/reject')) {
      return json({ ok: true, candidate: { ...candidate, id: 'cand_2', status: 'rejected' } });
    }
    if (url.endsWith('/api/cases/case_1/extract-profile')) {
      return json({
        profile: profileFixture(), updatedFields: ['caseNumber'], sourceDocumentCount: 2, diskReadCount: 1,
        sources: [], message: '已从案卷更新概况', conflicts: [], candidates: [candidate], rejected: [],
        warnings: [], truncated: false
      });
    }
    throw new Error('unexpected request: ' + url);
  };
  const restore = withFetch(mock);
  try {
    const list = await api.listProfileCandidates('case_1', { status: 'pending' });
    assert.equal(list.candidates.length, 1);

    await api.acceptProfileCandidate('case_1', 'cand_1');
    const accepted = await api.acceptProfileCandidate('case_1', 'cand_1', { overwriteManual: true });
    assert.equal(accepted.profile?.caseId, 'case_1');

    const rejected = await api.rejectProfileCandidate('case_1', 'cand_2');
    assert.equal(rejected.ok, true);

    const report = await api.extractCaseProfile('case_1');
    assert.equal(report.candidates?.length, 1);
    assert.deepEqual(report.conflicts, [], '新字段随报告透传，旧六字段保留');
    assert.equal(report.message, '已从案卷更新概况');
  } finally {
    restore();
  }

  const urls = calls.map((call) => call.url);
  assert.ok(urls.some((url) => url === '/api/cases/case_1/profile-candidates?status=pending'), urls.join(','));
  assert.ok(urls.includes('/api/cases/case_1/profile-candidates/cand_1/accept'));
  assert.ok(urls.includes('/api/cases/case_1/profile-candidates/cand_2/reject'));
  assert.ok(urls.includes('/api/cases/case_1/extract-profile'));

  const acceptCalls = calls.filter((call) => call.url.endsWith('/accept'));
  assert.deepEqual(acceptCalls.map((call) => call.body), [
    { overwriteManual: false },
    { overwriteManual: true }
  ], '缺省一律按 false 发送，只有二次确认才带 true');

  const rejectCall = calls.find((call) => call.url.endsWith('/cand_2/reject'));
  assert.equal(rejectCall?.method, 'POST');
  const extractCall = calls.find((call) => call.url.endsWith('/extract-profile'));
  assert.equal(extractCall?.method, 'POST');
});

test('冲突的两条并排且不预选：分组模型 + 真渲染双列卡片与出处', () => {
  const first = candidateFixture({ id: 'cand_a', value: '（2026）粤01民初1号', page: 2, confidence: 0.96, quote: '案号：（2026）粤01民初1号', docKind: 'complaint', source: '起诉状.md' });
  const second = candidateFixture({ id: 'cand_b', value: '（2026）粤01民初9号', page: 5, confidence: 0.72, quote: '判决书载明（2026）粤01民初9号', docKind: 'judgment', source: '一审判决书.md' });
  const groups = groupCandidatesForReview([first, second], [conflictFixture([first, second])]);

  assert.equal(groups.length, 1, '同一字段只出一组');
  assert.equal(groups[0].field, 'caseNumber');
  assert.equal(groups[0].label, '案号');
  assert.equal(groups[0].conflictId, 'conf_1');
  assert.equal(groups[0].message, '案号存在 2 个不同取值');
  assert.equal(groups[0].entries.length, 2, '冲突两条都要给律师看到');
  assert.ok(groups[0].entries.every((entry) => entry.sideBySide), '冲突内两条并排');
  assert.equal(groups[0].preselectedEntryId, undefined, '冲突不预选，必须律师自己点采纳');
  assert.equal(groups[0].entries[0].id, 'cand_a', '按置信度降序排列');
  assert.match(groups[0].entries[0].locator, /起诉\/上诉状/);
  assert.match(groups[0].entries[0].locator, /起诉状\.md/);
  assert.match(groups[0].entries[0].locator, /第 2 页/);
  assert.match(groups[0].entries[1].locator, /裁判文书/);

  const html = renderReview(groups as never);
  assert.match(html, /data-testid="profile-candidate-review"/);
  assert.match(html, /待确认 · 自动抽取候选（2 条）/);
  assert.match(html, /data-layout="side-by-side"/, '冲突用双列并排');
  assert.match(html, /案号存在 2 个不同取值/);
  assert.ok(html.includes('（2026）粤01民初1号') && html.includes('（2026）粤01民初9号'), '两个取值都渲染');
  assert.ok(html.includes('案号：（2026）粤01民初1号') && html.includes('判决书载明（2026）粤01民初9号'), '逐字引用都渲染');
  assert.match(html, /出处：起诉\/上诉状 · 起诉状\.md · 第 2 页/);
  assert.match(html, /出处：裁判文书 · 一审判决书\.md · 第 5 页/);
  assert.doesNotMatch(html, /type="radio"/, '不提供单选项');
  assert.doesNotMatch(html, /checked/, '不允许任何候选被预选');
  assert.equal((html.match(/data-testid="candidate-accept-/g) || []).length, 2, '两条各自有采纳按钮');
  assert.equal((html.match(/data-testid="candidate-reject-/g) || []).length, 2);
});

test('仅首次抽取兼容旧冲突列表，刷新后不补回已决定项，恢复后可再次并列', async () => {
  const first = candidateFixture({ id: 'one' });
  const second = candidateFixture({ id: 'two', value: '（2026）粤01民初2号' });
  const conflicts = [conflictFixture([first, second])];
  assert.deepEqual(candidatesFromExtraction([first], []), [first]);
  assert.deepEqual(candidatesFromExtraction([], []), []);
  const decided = { ...first, status: 'confirmed' as const };
  assert.deepEqual(candidatesFromExtraction([decided], conflicts), [decided, second]);
  const initial = candidatesFromExtraction([], conflicts);
  assert.equal(initial.length, 2);
  const single = groupCandidatesForReview([second], conflicts);
  assert.equal(single[0].conflictId, undefined);
  assert.equal(single[0].entries[0].sideBySide, false);
  assert.doesNotMatch(renderReview(single), /candidate-accept-one/);
  assert.deepEqual(groupCandidatesForReview([], conflicts), []);
  assert.match(renderReview(groupCandidatesForReview([first, second], conflicts)), /side-by-side/);
  const conflict = async () => { throw new ApiError('候选已处理', 409, 'PROFILE_CANDIDATE_DECIDED'); };
  const deps = { accept: conflict, reject: conflict, listPending: async () => [second] };
  for (const action of [acceptCandidateAndRefresh, rejectCandidateAndRefresh]) {
    const result = await action(deps, 'case_1', 'one');
    assert.deepEqual(result, { outcome: 'failed', message: '候选已处理', candidates: [second] });
  }
  const changed = async () => { throw new ApiError('材料已变更，请重新提取', 409, 'PROFILE_CANDIDATE_SOURCE_CHANGED'); };
  const stale = { ...first, quoteVerified: false };
  const response = await acceptCandidateAndRefresh({ ...deps, accept: changed, listPending: async () => [stale] }, 'case_1', 'one');
  assert.deepEqual(response, { outcome: 'failed', message: '材料已变更，请重新提取', candidates: [stale] });
});

test('处理唯一异值后保留同值的两个来源，清除当前冲突提示且恢复异值后重新并列', () => {
  const reason = '不同材料/来源取值不一致，需人工确认；置信度不足';
  const a = candidateFixture({ id: 'a', value: '（2026）粤A1号', reason });
  const b = candidateFixture({ id: 'b', value: '(2026) 粤a1号', source: '裁定书.md', reason });
  const other = candidateFixture({ id: 'other', value: '(2026)粤A2号' });
  const conflicts = [conflictFixture([a, b, other])];
  const same = groupCandidatesForReview([a, b], conflicts);
  assert.equal(same[0].entries.length, 2);
  assert.equal(same[0].message, undefined);
  assert.ok(same[0].entries.every(e => !e.conflictId && !e.sideBySide && e.reason === '置信度不足'));
  const html = renderReview(same);
  assert.doesNotMatch(html, /取值不一致|candidate-conflict-message|side-by-side/);
  assert.ok(html.includes('起诉状.md') && html.includes('裁定书.md'));
  assert.equal(groupCandidatesForReview([a, { ...other, value: a.value }], conflicts)[0].conflictId, undefined);
  assert.match(renderReview(groupCandidatesForReview([a, b, other], conflicts)), /side-by-side/);
});

test('重提后按完整待确认集合呈现四份新来源和一份旧异值，不从旧冲突复活已决定项', () => {
  const first = candidateFixture({ id: 'old', field: 'court', value: '合成甲区人民法院', source: '99通知.txt' });
  const recent = Array.from({ length: 4 }, (_, i) => candidateFixture({
    id: 'new' + i, field: 'court', value: '合成乙区人民法院', source: i + '通知.txt'
  }));
  const pending = [...recent, first];
  const conflict: ProfileConflict = {
    id: 'courts', field: 'court', candidates: pending, message: '本次法院冲突说明', resolution: 'pending_manual'
  };
  const full = pendingCandidateSnapshot(pending);
  const groups = groupCandidatesForReview(candidatesFromExtraction(full.candidates, full.conflicts), full.conflicts);
  assert.equal(groups[0].entries.length, 5);
  assert.ok(groups[0].entries.every(entry => entry.sideBySide));
  const html = renderReview(groups);
  assert.match(html, /合成甲区人民法院/);
  assert.match(html, /合成乙区人民法院/);
  assert.match(html, /2 个不同取值/);
  assert.deepEqual(pendingCandidateSnapshot(pending, [conflict]).conflicts, [conflict]);
  const duplicates = { ...conflict, candidates: [...recent, recent[0]] };
  assert.deepEqual(pendingCandidateSnapshot(pending, [duplicates]).conflicts, []);
  const remaining = pendingCandidateSnapshot(recent, [conflict]);
  assert.deepEqual(remaining.conflicts, []);
  assert.deepEqual(candidatesFromExtraction(remaining.candidates, remaining.conflicts), recent);
  assert.doesNotMatch(renderReview(groupCandidatesForReview(recent, [conflict])), /合成甲区|side-by-side/);
  assert.deepEqual(pendingCandidateSnapshot([], [conflict]), { candidates: [], conflicts: [] });
});

test('迟到的重提或决定列表不得覆盖更新的决定和恢复结果', async () => {
  const requests = new CandidateReviewRequests();
  const beforeDecision = requests.currentDecision();
  const delayed = requests.beginRead();
  let displayed = '初始';
  let resolve!: () => void;
  const oldRead = new Promise<void>(done => { resolve = done; }).then(() => {
    if (delayed()) displayed = '过期提取';
  });
  const decision = requests.beginDecision();
  assert.equal(beforeDecision(), false);
  assert.equal(delayed(), false);
  const pendingAfterDecision = requests.beginRead();
  const restored = requests.beginRead();
  if (restored()) displayed = '恢复后列表';
  if (pendingAfterDecision()) displayed = '过期决定列表';
  resolve();
  await oldRead;
  assert.equal(displayed, '恢复后列表');
  assert.equal(decision(), true);
  requests.beginDecision();
  assert.equal(restored(), false);
  assert.equal(decision(), false);
});

test('刷新后无冲突快照时按当前待选值并列，保留同值来源及其余待确认原因', () => {
  for (const field of ['caseNumber', 'court', 'causeOfAction'] as const) {
    const reason = '需核对依据；不同材料/来源取值不一致，需人工确认；置信度不足';
    const a = candidateFixture({ id: 'a', field, value: '甲Ａ', reason });
    const b = candidateFixture({ id: 'b', field, value: '甲 a', source: '另一份材料.md', reason });
    const different = candidateFixture({ id: 'c', field, value: '乙' });
    const [same] = groupCandidatesForReview([a, b, { ...different, status: 'rejected' }]);
    assert.equal(same.entries.length, 2);
    assert.ok(same.entries.every(entry => !entry.sideBySide && entry.reason === '需核对依据；置信度不足'));
    assert.doesNotMatch(renderReview([same]), /取值不一致|side-by-side/);
    const [restored] = groupCandidatesForReview([a, b, different]);
    assert.equal(restored.entries.length, 3);
    assert.ok(restored.entries.every(entry => entry.sideBySide));
    assert.match(restored.message!, /2 个不同取值/);
    assert.match(renderReview([restored]), /side-by-side/);
  }
});

test('非冲突字段按字段堆叠，多当事人候选不强制并排；页码缺失写明未定位', () => {
  const plaintiffA = candidateFixture({ id: 'p_a', field: 'ourParties', value: '甲公司', page: 1, quote: '原告：甲公司' });
  const plaintiffB = candidateFixture({ id: 'p_b', field: 'ourParties', value: '丙公司', page: 3, quote: '原告：丙公司' });
  const groups = groupCandidatesForReview([plaintiffA, plaintiffB], []);
  assert.equal(groups[0].conflictId, undefined);
  assert.equal(groups[0].entries.length, 2);
  assert.ok(groups[0].entries.every((entry) => entry.sideBySide === false), '无冲突不标并排');

  const html = renderReview(groups as never);
  assert.match(html, /data-layout="stacked"/);

  assert.equal(formatCandidateLocator({ page: 0, source: '合同.docx', docKind: 'contract' }), '合同协议 · 合同.docx · 页码未定位');
  assert.equal(formatCandidateLocator({ page: 2, source: '' }), '第 2 页');
  assert.equal(formatCandidateLocator({ page: 2, source: '笔录.txt', locatorLabel: '第18至23行' }), '笔录.txt · 第18至23行');
  assert.equal(formatCandidateLocator({ page: 2, source: '笔录.txt', locatorLabel: '行号待核' }), '笔录.txt · 行号待核');
});

test('409 手填保护：先按 false 试探、返回固定提示，二次确认后带 overwriteManual=true 重试', async () => {
  const bodies: unknown[] = [];
  let listCalls = 0;
  let confirmed = false;
  const conflictCandidate = candidateFixture({ id: 'cand_court', field: 'court', value: '测试法院' });
  const mock: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/api/ui-session')) return uiSession();
    if (url.endsWith('/api/cases/case_1/profile-candidates/cand_court/accept')) {
      const body = JSON.parse(String(init?.body)) as { overwriteManual?: boolean };
      bodies.push(body);
      if (body.overwriteManual === true) {
        confirmed = true;
        return json({ ok: true, candidate: { ...conflictCandidate, status: 'confirmed' }, profile: profileFixture(), manualOverride: true });
      }
      return json({ code: MANUAL_EDIT_CONFLICT_CODE, error: '该字段已被律师手填，覆盖需二次确认', field: 'court' }, 409);
    }
    if (url.endsWith('/api/cases/case_1/profile-candidates?status=pending')) {
      listCalls += 1;
      return json({ caseId: 'case_1', candidates: confirmed ? [] : [conflictCandidate] });
    }
    throw new Error('unexpected request: ' + url);
  };
  const deps: CandidateReviewDeps = {
    accept: (caseId, candidateId, options) => api.acceptProfileCandidate(caseId, candidateId, options),
    reject: (caseId, candidateId) => api.rejectProfileCandidate(caseId, candidateId),
    listPending: (caseId) => api.listProfileCandidates(caseId, { status: 'pending' }).then((result) => result.candidates)
  };

  const restore = withFetch(mock);
  try {
    const first = await acceptCandidateAndRefresh(deps, 'case_1', 'cand_court');
    assert.equal(first.outcome, 'manual_conflict');
    assert.equal(first.outcome === 'manual_conflict' && first.message, MANUAL_OVERWRITE_CONFIRM);
    assert.match(first.outcome === 'manual_conflict' ? first.backendMessage : '', /已被律师手填/, '后端 message 不吞');
    assert.equal(first.outcome === 'manual_conflict' ? first.field : '', 'court');
    assert.deepEqual(bodies[0], { overwriteManual: false });
    assert.equal(listCalls, 0, '409 时服务端一行未写，不得刷新列表或提示成功');

    const info = classifyCandidateActionError(new ApiError('该字段已被律师手填', 409, MANUAL_EDIT_CONFLICT_CODE, { field: 'court' }));
    assert.equal(info.kind, 'manual_conflict');
    assert.equal(info.kind === 'manual_conflict' ? info.message : '', MANUAL_OVERWRITE_CONFIRM);

    // 律师点「确认覆盖」：带 overwriteManual=true 重试，成功后才重新拉列表。
    const second = await acceptCandidateAndRefresh(deps, 'case_1', 'cand_court', { overwriteManual: true });
    assert.equal(second.outcome, 'accepted');
    assert.deepEqual(bodies[1], { overwriteManual: true });
    assert.equal(listCalls, 1);
    assert.deepEqual(second.outcome === 'accepted' ? second.candidates : [], []);
  } finally {
    restore();
  }

  // 二次确认卡片的渲染：提示文案逐字出现，且有「确认覆盖 / 取消」两个动作。
  const html = renderReview(groupCandidatesForReview([conflictCandidate], []) as never, {
    overwritePrompt: { candidateId: 'cand_court', fieldLabel: '法院', backendMessage: '该字段已被律师手填，覆盖需二次确认' }
  });
  assert.match(html, /data-testid="candidate-overwrite-prompt"/);
  assert.ok(html.includes(MANUAL_OVERWRITE_CONFIRM));
  assert.match(html, /确认覆盖/);
  assert.match(html, /data-testid="candidate-overwrite-cancel"/);
  assert.doesNotMatch(html, /data-testid="candidate-accept-cand_court"/, '二次确认时不再并排显示采纳按钮');
});

test('采纳成功后按服务端列表刷新，条目消失并回传最新概况', async () => {
  const order: string[] = [];
  const deps: CandidateReviewDeps = {
    accept: async (caseId, candidateId) => {
      order.push(`accept:${caseId}:${candidateId}`);
      return { profile: { ...profileFixture(), court: '新法院', updatedAt: '2026-12-11T00:10:00.000Z' } };
    },
    reject: async () => { throw new Error('unexpected reject'); },
    listPending: async () => {
      order.push('list');
      return [candidateFixture({ id: 'cand_other', field: 'causeOfAction', value: '买卖合同纠纷', quote: '案由：买卖合同纠纷', page: 2 })];
    }
  };
  const result = await acceptCandidateAndRefresh(deps, 'case_1', 'cand_1');
  assert.equal(result.outcome, 'accepted');
  assert.deepEqual(order, ['accept:case_1:cand_1', 'list'], '采纳成功后必须重新拉 pending 列表');
  if (result.outcome !== 'accepted') return;
  assert.equal(result.profile?.court, '新法院', '面板用服务端返回的概况刷新');
  assert.ok(result.candidates.every((item) => item.id !== 'cand_1'));
  const groups = groupCandidatesForReview(result.candidates, []);
  assert.ok(groups.every((group) => group.entries.every((entry) => entry.id !== 'cand_1')), '已采纳条目消失');
  const html = renderReview(groups as never);
  assert.doesNotMatch(html, /cand_1/);
});

test('忽略调用 reject 并刷新；失败原样显示后端 message，不吞错', async () => {
  const order: string[] = [];
  const okDeps: CandidateReviewDeps = {
    accept: async () => ({}),
    reject: async (caseId, candidateId) => { order.push(`reject:${caseId}:${candidateId}`); },
    listPending: async () => { order.push('list'); return []; }
  };
  const rejected = await rejectCandidateAndRefresh(okDeps, 'case_1', 'cand_1');
  assert.equal(rejected.outcome, 'rejected');
  assert.deepEqual(order, ['reject:case_1:cand_1', 'list'], '忽略成功后同样按服务端列表刷新');

  const rejectFailed = await rejectCandidateAndRefresh(
    { ...okDeps, reject: async () => { throw new ApiError('候选不存在或不属于该案件', 404, 'CANDIDATE_NOT_FOUND'); } },
    'case_1', 'cand_x'
  );
  assert.equal(rejectFailed.outcome, 'failed');
  assert.match(rejectFailed.outcome === 'failed' ? rejectFailed.message : '', /候选不存在或不属于该案件/);

  const acceptFailed = await acceptCandidateAndRefresh(
    { ...okDeps, accept: async () => { throw new ApiError('概况写盘失败：磁盘只读', 500, 'PROFILE_WRITE_FAILED'); } },
    'case_1', 'cand_1'
  );
  assert.equal(acceptFailed.outcome, 'failed');
  assert.match(acceptFailed.outcome === 'failed' ? acceptFailed.message : '', /概况写盘失败：磁盘只读/, '后端 message 原样透传');

  assert.equal(candidateErrorMessage(undefined), '操作失败，请稍后重试');
  assert.equal(candidateErrorMessage({ message: '纯文本错误' }), '纯文本错误');
  assert.equal(classifyCandidateActionError(new ApiError('普通 409', 409, 'OTHER_CONFLICT')).kind, 'failed', '非手填保护的 409 不弹覆盖确认');
});

test('无候选/无冲突时确认区不渲染；独立组件保留恢复入口与手填确认文案', () => {
  assert.deepEqual(groupCandidatesForReview([], []), []);
  assert.deepEqual(groupCandidatesForReview([candidateFixture({ id: 'done', status: 'confirmed' })], []), [], '已确认候选不再打扰');
  assert.equal(renderReview([] as never), '', '无候选时整块不渲染');

  const review = readSource('./components/ProfileCandidateReview.tsx');
  assert.match(review, /MANUAL_OVERWRITE_CONFIRM/);
  assert.match(review, /确认覆盖/);
  assert.match(review, /data-layout=/);
  assert.match(review, /role="alert"/, '失败信息有可读的告警角色');
  assert.match(review, /RejectedCandidatesToggle/, '已忽略候选必须有恢复入口');
  // 组件暂不接入案件工作区；接入待 B1 候选表/API 就绪后另行对齐。
});

test('M6-46 失效来源可以核对或忽略，不与仍有效的待确认项构成冲突', () => {
  const stale = candidateFixture({ id: 'old', sourceChanged: true, quoteVerified: false, reason: '原件已变更' });
  const current = candidateFixture({ id: 'new', value: '（2026）沪01民初1号' });
  const groups = groupCandidatesForReview([stale, current], [conflictFixture([stale, current])]);
  assert.equal(groups[0].conflictId, undefined);
  const html = renderReview(groups);
  assert.match(html, /原件已变更/);
  assert.match(html, /candidate-accept-old"[^>]*\sdisabled=/);
  assert.doesNotMatch(html, /candidate-accept-new"[^>]*\sdisabled=|candidate-reject-old"[^>]*\sdisabled=|side-by-side/);
});
