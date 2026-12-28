import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CaseProfile } from '@litigation/shared';
import { CaseInfoPanel } from './components/CaseInfoPanel';

function readSource(relPath: string): string {
  return readFileSync(fileURLToPath(new URL(relPath, import.meta.url)), 'utf8');
}

function profileFixture(): CaseProfile {
  return {
    caseId: 'case_info_panel_1',
    caseName: '面板接线测试案',
    caseNumber: '',
    court: '',
    causeOfAction: '',
    stage: '一审',
    ourPosition: 'plaintiff',
    ourParties: [],
    opponentParties: [],
    thirdParties: [],
    templateKey: 'civil_first',
    autoArchiveThreshold: 0.85,
    notes: '',
    updatedAt: '2026-12-18T00:00:00.000Z'
  };
}

test('CaseInfoPanel 最小接线：挂载候选确认区、按案件拉取 pending、采纳/驳回/409/恢复均走既有 API 与 helper', () => {
  const source = readSource('./components/CaseInfoPanel.tsx');
  assert.match(source, /listProfileCandidates\(requestCaseId, \{ status: 'pending' \}\)/, '进入案件即拉取 pending 候选');
  assert.match(source, /groupCandidatesForReview\(candidates, conflicts\)/, '抽取结果刷新确认区分组');
  assert.match(source, /await api\.extractCaseProfile\(requestCaseId\)[\s\S]*?await loadPendingCandidates\(requestCaseId, result\.conflicts\)/,
    '提取完成后拉取当前待确认全集，只传递本次冲突说明');
  assert.match(source, /pendingCandidateSnapshot\(pending\.candidates \?\? \[\], snapshot\)/,
    '按当前待确认成员核对快照，不用抽取增量代替整表');
  assert.match(source, /acceptCandidateAndRefresh/, '采纳沿用既有编排 helper');
  assert.match(source, /rejectCandidateAndRefresh/, '忽略沿用既有编排 helper');
  assert.match(source, /<ProfileCandidateReview/, '挂载候选确认区组件');
  assert.match(source, /<RejectedCandidatesToggle/, '挂载已忽略候选恢复入口');
  assert.match(source, /onConfirmOverwrite/, '409 手填保护二次确认回调已接线');
  assert.match(source, /setOverwritePrompt\(\{/, '手动冲突时展示覆盖确认');
  assert.match(source, /if \(outcome\.profile\) onProfileUpdatedRef\.current\(outcome\.profile\)/, '采纳成功刷新案件概况');
  assert.match(source, /setCandidates\(outcome\.candidates\)/, '采纳/忽略后刷新服务端 pending 列表');
  assert.match(source, /activeCaseId\.current !== requestCaseId/, '案件切换后丢弃过期响应');
  assert.match(source, /key=\{profile\.caseId\}/, '恢复入口随案件切换重置');
  assert.match(source, /setConflicts\(result\.conflicts \?\? \[\]\)/, '抽取成功保留本次冲突分组');
  assert.match(source, /setCandidates\(candidatesFromExtraction\(result\.candidates \?\? \[\], result\.conflicts \?\? \[\]\)\)/,
    '抽取成功将返回候选和冲突列表一并交给候选合并函数刷新确认区');
});

test('无候选时候选确认区不占版面', () => {
  const html = renderToStaticMarkup(React.createElement(CaseInfoPanel, {
    profile: profileFixture(),
    rootPath: '/tmp/case-info-panel-fixture',
    documentCount: 0,
    onProfileUpdated: () => {},
    onStatusChange: async () => {},
    onDismissCase: async () => {},
    onOpenFiling: () => {},
    onGenerateRetainer: () => {},
    onGenerateLetter: () => {}
  }));
  assert.doesNotMatch(html, /profile-candidate-review/);
  assert.doesNotMatch(html, /待确认 · 自动抽取候选/);
});
