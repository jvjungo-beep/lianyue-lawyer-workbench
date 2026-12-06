import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { CaseProfile, DocumentPage } from '@litigation/shared';
import { DEFAULT_COURT_FOLDER, INBOX_FOLDER_PATH, recommendArchiveFolder } from '@litigation/shared';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-v121-test-'));
process.env.CASE_STORAGE_ROOT = storage;

const { runtimeConfig } = await import('../config.js');
const { closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, getCaseRow, saveCaseRow } = await import('../db.js');
const { buildLegalPatchYaml, buildWechatPatchYaml, runAgentTurn } = await import('../dshBridge.js');
const { discardIntakeItem } = await import('../intakeEngine.js');
const { extractHearing } = await import('../hearingCandidate.js');
const { extractPreservationExpiries } = await import('../preservationCandidate.js');
const { parseDeadlineByRules, parseDshJsonObject } = await import('../commandRouter.js');
const { mergePortableProfile, NOT_A_CASE_MARKER } = await import('../casePortableMetadata.js');
const { dismissCase, listCaseDismissals, removeDismissal } = await import('../caseDismissalService.js');
const { parseTeamTodoIntent } = await import('../wechatChannel/teamTodoIntent.js');

function seedCase(id: string, caseName: string): { rootPath: string; profile: CaseProfile } {
  const rootPath = path.join(storage, id);
  fs.mkdirSync(rootPath, { recursive: true });
  const profile: CaseProfile = {
    caseId: id,
    caseName,
    caseNumber: '（2026）湘0103民初8888号',
    court: '长沙市天心区人民法院',
    causeOfAction: '合同纠纷',
    stage: '一审',
    ourPosition: 'plaintiff',
    ourParties: [],
    opponentParties: [],
    thirdParties: [],
    templateKey: 'civil_first',
    autoArchiveThreshold: 0.8,
    updatedAt: new Date().toISOString()
  };
  saveCaseRow(profile, rootPath, true);
  return { rootPath, profile };
}

const primary = seedCase('case_v121_primary', 'v0.121 回归测试案件');

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(storage, { recursive: true, force: true });
});

test('dshBridge patch YAMLs include delete double-check instruction', () => {
  const legalYaml = buildLegalPatchYaml(primary.profile.caseId, {
    provider: 'deepseek-official',
    model: 'deepseek-chat',
    maxTokens: 8192
  });
  const wechatYaml = buildWechatPatchYaml('user_1', {
    provider: 'deepseek-official',
    model: 'deepseek-chat',
    maxTokens: 8192
  });
  assert.match(legalYaml, /执行任何删除动作.*二次确认/);
  assert.match(wechatYaml, /执行任何删除动作.*二次确认/);
});

test('direct loop validates malformed tool arguments and whitelists update_case_profile', async () => {
  let requests = 0;
  const model = http.createServer(async (req, res) => {
    for await (const _chunk of req) { /* drain */ }
    requests += 1;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (requests === 1) {
      const delta = {
        tool_calls: [
          {
            index: 0,
            id: 'call_bad_json',
            type: 'function',
            function: { name: 'search_case_evidence', arguments: '{not-valid-json' }
          }
        ]
      };
      res.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
      return;
    }
    if (requests === 2) {
      const delta = {
        tool_calls: [
          {
            index: 0,
            id: 'call_profile_whitelist',
            type: 'function',
            function: {
              name: 'update_case_profile',
              arguments: JSON.stringify({
                court: '长沙市中级人民法院',
                caseId: 'evil_override',
                businessCategory: 'criminal',
                ourParties: ['bad-non-string']
              })
            }
          }
        ]
      };
      res.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
      return;
    }
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: '校验完成' } }] })}\n\ndata: [DONE]\n\n`);
  });

  await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve));
  const address = model.address();
  assert.ok(address && typeof address === 'object');
  const snapshot = { ...runtimeConfig };
  try {
    Object.assign(runtimeConfig, {
      allowCloudModels: true,
      agentEngine: 'direct',
      chatProvider: 'openai-compatible',
      chatBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      chatApiKey: '',
      chatModel: 'mock-v121'
    });
    const result = await runAgentTurn({
      caseId: primary.profile.caseId,
      userMessage: '测试工具校验',
      timeoutMs: 0,
      idleTimeoutMs: 0,
      heartbeatIntervalMs: 0,
      callbacks: {}
    });
    assert.equal(result.finalText, '校验完成');
    assert.match(result.toolTrace[0]?.summary || '', /参数格式错误|JSON/);
    const detail = getCaseRow(primary.profile.caseId);
    assert.ok(detail);
    assert.equal(detail.profile.court, '长沙市中级人民法院');
    assert.equal(detail.profile.caseId, primary.profile.caseId);
    assert.notEqual(detail.profile.businessCategory, 'criminal');
  } finally {
    Object.assign(runtimeConfig, snapshot);
    await new Promise<void>((resolve) => model.close(() => resolve()));
  }
});

test('discardIntakeItem rejects special folder names and path traversal', () => {
  assert.throws(() => discardIntakeItem('暂未归档'), /无效的暂存项编号/);
  assert.throws(() => discardIntakeItem('../escape'), /无效的暂存项编号/);
  assert.throws(() => discardIntakeItem('.'), /无效的暂存项编号/);
});

test('hearingCandidate skips judgments and past completed hearings, extracts valid summons', () => {
  const judgmentPages: DocumentPage[] = [
    {
      pageNumber: 1,
      text: '湖南省长沙市天心区人民法院民事判决书\n本院于2026年1月5日公开开庭审理了本案，现已审理终结。'
    }
  ];
  assert.equal(extractHearing(judgmentPages), undefined);

  const summonsPages: DocumentPage[] = [
    {
      pageNumber: 1,
      text: '开庭传票\n应到时间：2027年3月10日 09:30，地点：第三审判庭。'
    }
  ];
  const extracted = extractHearing(summonsPages);
  assert.ok(extracted);
  assert.equal(extracted.eventDate, '2027-03-10');
  assert.equal(extracted.eventTime, '09:30');
});

test('preservationCandidate skips lifted measures and parses ISO/wrapped expiry dates', () => {
  const pages: DocumentPage[] = [
    {
      pageNumber: 1,
      text: [
        '长沙市天心区人民法院',
        '序号1 银行存款 2025-01-10 一年 2026-01-10（已解除查封）。',
        '序号2 不动产 2026-02-01\n三年 2029-02-01。'
      ].join('\n')
    }
  ];
  const expiries = extractPreservationExpiries(pages);
  assert.equal(expiries.length, 1);
  assert.equal(expiries[0]?.eventDate, '2029-02-01');
});

test('commandRouter ignores list numbering as time, handles Feb 29 leap year, and strips <think>', () => {
  const [listItem] = parseDeadlineByRules('2026年5月8日 第2点 1: 核对证据清单', new Date(2026, 4, 1));
  assert.ok(listItem);
  assert.equal(listItem.eventTime, undefined);

  const [leapItem] = parseDeadlineByRules('每年2月29日提醒', new Date(2025, 0, 1));
  assert.ok(leapItem);
  assert.match(leapItem.eventDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(leapItem.eventDate, '2028-02-29');

  const obj = parseDshJsonObject('<think>分析中</think>\n解释：{"kind":"reply","ok":true} 完毕');
  assert.equal(obj.kind, 'reply');
  assert.equal(obj.ok, true);
});

test('archiveFolderSuggestion falls through inbox path and ignores negative/opposing dirs', () => {
  const inboxSummons = recommendArchiveFolder({
    targetFolderPath: INBOX_FOLDER_PATH,
    docType: '开庭传票',
    fileName: '开庭传票.pdf',
    realDirs: ['非法院材料/传票', '对方诉讼材料', '工作底稿']
  });
  assert.equal(inboxSummons.kind, 'new');
  assert.equal(inboxSummons.folderPath, DEFAULT_COURT_FOLDER);

  const emptyRealDirs = recommendArchiveFolder({
    targetFolderPath: INBOX_FOLDER_PATH,
    docType: '开庭传票',
    fileName: '传票.pdf',
    realDirs: []
  });
  assert.equal(emptyRealDirs.folderPath, DEFAULT_COURT_FOLDER);
});

test('mergePortableProfile preserves roleLabel and removeDismissal cleans marker', async () => {
  const merged = mergePortableProfile(primary.profile, {
    ourParties: [{ name: '甲公司', aliases: [], roleLabel: '原告（反诉被告）' }]
  });
  assert.equal(merged.ourParties[0]?.roleLabel, '原告（反诉被告）');

  const victim = seedCase('case_v121_dismiss', '待排除清理案件');
  await dismissCase(victim.profile.caseId, 'manual');
  assert.ok(fs.existsSync(path.join(victim.rootPath, NOT_A_CASE_MARKER)));
  const dismissal = listCaseDismissals().find((item) => item.profileSnapshot?.caseId === victim.profile.caseId);
  assert.ok(dismissal);
  removeDismissal(dismissal.id);
  assert.equal(fs.existsSync(path.join(victim.rootPath, NOT_A_CASE_MARKER)), false);
});

test('parseTeamTodoIntent tolerates null or empty optional fields', () => {
  const parsed = parseTeamTodoIntent(
    JSON.stringify({
      kind: 'team_todo',
      content: '今天下午联系书记员核对开庭时间',
      assigneeName: null,
      caseName: '',
      dueAt: null
    }),
    '提醒：今天下午联系书记员核对开庭时间'
  );
  assert.equal(parsed.kind, 'team_todo');
  assert.equal(parsed.content, '今天下午联系书记员核对开庭时间');
  assert.equal(parsed.assigneeName, undefined);
  assert.equal(parsed.caseName, undefined);
  assert.equal(parsed.dueAt, undefined);
});
