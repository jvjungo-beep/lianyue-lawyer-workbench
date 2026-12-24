import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CASE_FACT_WORKBENCH_DEFAULT_URL,
  CASE_FACT_WORKBENCH_HIDDEN_HREF,
  isCaseFactWorkbenchView,
  normalizeCaseFactWorkbenchUrl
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
});

test('案件事实整理预留入口：App 只接隐藏 view 分支，首页仅提示，不增加顶栏/主导航入口', () => {
  const app = readSource('./App.tsx');
  assert.match(app, /viewMode === 'case-fact' \? \(/);
  assert.match(app, /<CaseFactWorkbenchView \/>/);
  assert.match(app, /requested === 'case-fact'\) return 'case-fact'/);
  const topbar = readSource('./components/TopBar.tsx');
  assert.doesNotMatch(topbar, /案件事实整理/);
  const dashboard = readSource('./components/TodayDashboard.tsx');
  assert.match(dashboard, /data-testid="case-fact-entry-hint"/);
  assert.match(dashboard, /隐藏验收直链：\/\?view=case-fact/);
  const view = readSource('./components/CaseFactWorkbenchView.tsx');
  assert.match(view, /title="案件事实整理工作台"/);
  assert.match(view, /src=\{url\}/);
  assert.match(view, /未接入真实工作台案件、案卷或权限数据/);
});
