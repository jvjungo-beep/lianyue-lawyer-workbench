import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CASE_FACT_WORKBENCH_ENTRY_OPTIONS,
  CASE_FACT_WORKBENCH_DEFAULT_URL,
  CASE_FACT_WORKBENCH_HIDDEN_HREF,
  buildCaseFactWorkbenchEmbedUrl,
  buildCaseFactWorkbenchHref,
  isCaseFactWorkbenchView,
  normalizeCaseFactWorkbenchCaseId,
  normalizeCaseFactWorkbenchUrl,
  readCaseFactWorkbenchRequest
} from './caseFactWorkbench';

function readSource(relPath: string): string {
  return readFileSync(fileURLToPath(new URL(relPath, import.meta.url)), 'utf8');
}

test('案件事实整理预留入口：只认 view=case-fact 隐藏直链，URL 归一化不猜测地址', () => {
  assert.equal(isCaseFactWorkbenchView('case-fact'), true);
  assert.equal(isCaseFactWorkbenchView('contract'), false);
  assert.equal(isCaseFactWorkbenchView(null), false);
  assert.equal(CASE_FACT_WORKBENCH_HIDDEN_HREF, '/?view=case-fact');
  const base = CASE_FACT_WORKBENCH_DEFAULT_URL;
  assert.equal(normalizeCaseFactWorkbenchUrl(''), base);
  assert.equal(normalizeCaseFactWorkbenchUrl('   '), base);
  assert.equal(normalizeCaseFactWorkbenchUrl('javascript:alert(1)'), base);
  assert.equal(normalizeCaseFactWorkbenchUrl('not a url'), base);
  assert.equal(normalizeCaseFactWorkbenchUrl('http://127.0.0.1:18090'), 'http://127.0.0.1:18090/');
  assert.equal(normalizeCaseFactWorkbenchUrl(' http://127.0.0.1:18090/sub '), 'http://127.0.0.1:18090/sub/');
  assert.equal(normalizeCaseFactWorkbenchUrl('https://fact.local/'), 'https://fact.local/');
  assert.equal(normalizeCaseFactWorkbenchUrl('https://fact.local/sub?theme=light'), 'https://fact.local/sub/?theme=light');
  assert.equal(normalizeCaseFactWorkbenchUrl('https://fact.local/sub/?theme=light'), 'https://fact.local/sub/?theme=light');
  assert.equal(normalizeCaseFactWorkbenchUrl('https://fact.local/sub/#frag'), 'https://fact.local/sub/#frag');
});

test('案件事实整理预留入口：App 只接隐藏 view 分支，首页仅提示，不增加顶栏/主导航入口', () => {
  const app = readSource('./App.tsx');
  assert.match(app, /viewMode === 'case-fact' \? \(/);
  assert.match(app, /readCaseFactWorkbenchRequest\(window\.location\.search\)/);
  assert.match(app, /const openCaseFactWorkbench = useCallback\(\(caseId\?: string \| null\) => \{/);
  assert.match(app, /setCaseFactRequestedCaseId\(normalizeCaseFactWorkbenchCaseId\(caseId\)\)/);
  assert.match(app, /<CaseFactWorkbenchView caseId=\{caseFactRequestedCaseId\} \/>/);
  assert.match(app, /requested === 'case-fact'\) return 'case-fact'/);
  const topbar = readSource('./components/TopBar.tsx');
  assert.doesNotMatch(topbar, /案件事实整理/);
  assert.doesNotMatch(topbar, /openCaseFactWorkbench/);
  const contextBar = readSource('./components/CaseContextBar.tsx');
  assert.doesNotMatch(contextBar, /案件事实整理|openCaseFactWorkbench/);
  assert.doesNotMatch(app, /onOpenCaseFactWorkbench=/);
  const dashboard = readSource('./components/TodayDashboard.tsx');
  assert.match(dashboard, /data-testid="case-fact-entry-hint"/);
  assert.match(dashboard, /隐藏验收直链：\/\?view=case-fact/);
  assert.match(dashboard, /onOpenCaseFactWorkbench\?: \(\) => void;/);
  assert.match(dashboard, /\{onOpenCaseFactWorkbench && \(/);
  assert.match(dashboard, /data-testid="case-fact-more-tools-entry"/);
  assert.match(dashboard, /\{!onOpenCaseFactWorkbench && \(\s*<div data-testid="case-fact-entry-hint"/);
  const view = readSource('./components/CaseFactWorkbenchView.tsx');
  assert.match(view, /title="案件事实整理工作台"/);
  assert.match(view, /caseId\?: string \| null/);
  assert.match(view, /buildCaseFactWorkbenchEmbedUrl\(url, requestedCaseId\)/);
  assert.match(view, /src=\{embedUrl\}/);
  assert.match(view, /未接入真实工作台案件、案卷或权限数据/);
});

test('案件事实整理 B 侧预配置：caseId 只编码进 URL，默认仍隐藏', () => {
  assert.deepEqual(CASE_FACT_WORKBENCH_ENTRY_OPTIONS.map((item) => item.placement), [
    'main-nav',
    'case-detail-tab',
    'case-list-action',
    'home-more-tools'
  ]);
  assert.equal(normalizeCaseFactWorkbenchCaseId('  案 1/#?  '), '案 1/#?');
  assert.equal(normalizeCaseFactWorkbenchCaseId('   '), undefined);
  assert.equal(normalizeCaseFactWorkbenchCaseId(null), undefined);

  assert.equal(buildCaseFactWorkbenchHref(), '/?view=case-fact');
  assert.equal(buildCaseFactWorkbenchHref('   '), '/?view=case-fact');
  assert.equal(
    buildCaseFactWorkbenchHref('案件 1/α?#'),
    '/?view=case-fact&caseId=' + encodeURIComponent('案件 1/α?#')
  );

  assert.equal(readCaseFactWorkbenchRequest('?view=today'), null);
  assert.deepEqual(readCaseFactWorkbenchRequest('?view=case-fact'), {});
  assert.deepEqual(readCaseFactWorkbenchRequest('?view=case-fact&caseId=   '), {});
  assert.deepEqual(
    readCaseFactWorkbenchRequest('?view=case-fact&caseId=' + encodeURIComponent('案件 1/α?#')),
    { caseId: '案件 1/α?#' }
  );

  assert.equal(buildCaseFactWorkbenchEmbedUrl(null, null), CASE_FACT_WORKBENCH_DEFAULT_URL);
  assert.equal(
    buildCaseFactWorkbenchEmbedUrl('javascript:alert(1)', '案 1/#?'),
    CASE_FACT_WORKBENCH_DEFAULT_URL + '#case=' + encodeURIComponent('案 1/#?')
  );
  assert.equal(
    buildCaseFactWorkbenchEmbedUrl('https://fact.local/sub?theme=light#old', '案 1/#?'),
    'https://fact.local/sub/?theme=light#case=' + encodeURIComponent('案 1/#?')
  );
  assert.equal(
    buildCaseFactWorkbenchEmbedUrl('https://fact.local/sub?theme=light', null),
    'https://fact.local/sub/?theme=light'
  );
});
