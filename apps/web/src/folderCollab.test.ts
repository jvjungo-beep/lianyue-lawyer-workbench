import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FolderCollabAuthor, FolderCollabLog, FolderCollabSnapshot, FolderCollabTodo } from '@litigation/shared';
import {
  FOLDER_COLLAB_LOG_MAX_LENGTH,
  FOLDER_COLLAB_NOTICE,
  buildFolderCollabEventRequest,
  buildFolderCollabLogRequest,
  buildFolderCollabTodoRequest,
  folderCollabAuthorLabel,
  folderCollabAuthorName,
  folderCollabConfirmMessage,
  folderCollabDraftRevisionMismatch,
  folderCollabHasDuplicateNames,
  folderCollabPersonLabel,
  folderCollabRootRevisionChanged,
  folderCollabShortCode,
  folderCollabWriteBlockedReason,
  groupFolderCollabTodos,
  isSameWorkAuthor,
  sortFolderCollabLogs
} from './components/FolderCollabPanel';

const here = path.dirname(fileURLToPath(import.meta.url));
const readSource = (relative: string) => fs.readFileSync(path.resolve(here, relative), 'utf8');

function author(memberUuid: string, name: string): FolderCollabAuthor {
  return { memberUuid, name, personKey: `person_${memberUuid.replaceAll('-', '')}` };
}

const authors: FolderCollabAuthor[] = [
  author('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '张律师'),
  author('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '张律师'),
  author('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '李律师')
];

function todo(patch: Partial<FolderCollabTodo>): FolderCollabTodo {
  return {
    todoId: `todo_${patch.operationId || '00000000-0000-4000-8000-000000000000'}`,
    content: '任务',
    recordedBy: authors[0].personKey,
    assignee: authors[0].personKey,
    status: 'pending',
    active: true,
    createdAt: '2026-12-01T08:00:00.000Z',
    events: [],
    source: 'workbench',
    operationId: '00000000-0000-4000-8000-000000000000',
    ...patch
  };
}

function snapshot(patch: Partial<FolderCollabSnapshot> = {}): FolderCollabSnapshot {
  return {
    caseId: 'case-1',
    rootRevision: 'a'.repeat(64),
    readAt: '2026-12-28T00:00:00.000Z',
    degraded: false,
    issues: [],
    authors,
    todos: [],
    logs: [],
    ...patch
  };
}

test('署名展示：姓名 · UUID 短码，重名可展开完整 ID', () => {
  assert.equal(folderCollabShortCode(authors[0].memberUuid), 'aaaaaaaa');
  assert.equal(folderCollabAuthorLabel(authors[0], authors), '张律师 · aaaaaaaa');
  assert.equal(folderCollabAuthorLabel(authors[0], authors, true), '张律师 · aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.equal(folderCollabAuthorLabel(authors[2], authors, true), '李律师 · cccccccc-cccc-4ccc-8ccc-cccccccccccc');
  assert.equal(folderCollabHasDuplicateNames(authors), true);
  assert.equal(folderCollabHasDuplicateNames([authors[0], authors[2]]), false);
  assert.equal(folderCollabAuthorName(authors, authors[2].personKey), '李律师');
  assert.equal(folderCollabAuthorName(authors, 'person_unknown'), 'person_unknown');
});

test('任务分组：待办 / 已办 / 待核对 与状态标签一致', () => {
  const pending = todo({ operationId: '11111111-1111-4111-8111-111111111111', status: 'pending', active: true });
  const completed = todo({ operationId: '22222222-2222-4222-8222-222222222222', status: 'completed', active: false });
  const conflict = todo({ operationId: '33333333-3333-4333-8333-333333333333', status: 'conflict', active: false });
  const reopened = todo({
    operationId: '44444444-4444-4444-8444-444444444444',
    status: 'pending',
    active: true,
    events: [{
      eventId: 'event_44444444-4444-4444-8444-444444444444',
      type: 'reopened',
      operator: authors[0].personKey,
      createdAt: '2026-12-02T00:00:00.000Z',
      operationId: '55555555-5555-4555-8555-555555555555'
    }]
  });
  const groups = groupFolderCollabTodos([pending, completed, conflict, reopened]);
  assert.deepEqual(groups.pending.map((item) => item.todoId), [pending.todoId, reopened.todoId]);
  assert.deepEqual(groups.completed.map((item) => item.todoId), [completed.todoId]);
  assert.deepEqual(groups.conflict.map((item) => item.todoId), [conflict.todoId]);
});

test('事件请求显式携带基准、当前基准与 requireCurrentBase=true', () => {
  const initial = todo({ operationId: '11111111-1111-4111-8111-111111111111', currentStatusEventId: null });
  const initialRequest = buildFolderCollabEventRequest(initial, 'completed', {
    rootRevision: 'b'.repeat(64),
    authorId: 'lawyer_1',
    operationId: '22222222-2222-4222-8222-222222222222'
  });
  assert.deepEqual(initialRequest, {
    rootRevision: 'b'.repeat(64),
    authorId: 'lawyer_1',
    operationId: '22222222-2222-4222-8222-222222222222',
    type: 'completed',
    requireCurrentBase: true,
    baseStatusEventId: null
  });
  const existingEvent = {
    eventId: 'event_33333333-3333-4333-8333-333333333333',
    type: 'completed' as const,
    operator: authors[0].personKey,
    createdAt: '2026-12-02T00:00:00.000Z',
    operationId: '44444444-4444-4444-8444-444444444444'
  };
  const completed = todo({
    operationId: '11111111-1111-4111-8111-111111111111',
    status: 'completed',
    active: false,
    currentStatusEventId: existingEvent.eventId,
    events: [existingEvent]
  });
  const reopen = buildFolderCollabEventRequest(completed, 'reopened', {
    rootRevision: 'b'.repeat(64),
    authorId: 'lawyer_1',
    operationId: '55555555-5555-4555-8555-555555555555'
  });
  assert.equal(reopen.baseStatusEventId, existingEvent.eventId);
  assert.equal(reopen.requireCurrentBase, true);
  // 未填 currentStatusEventId 时回退到最近状态事件
  const fallback = buildFolderCollabEventRequest(
    { ...completed, currentStatusEventId: undefined },
    'reopened',
    { rootRevision: 'b'.repeat(64), authorId: 'lawyer_1', operationId: '66666666-6666-4666-8666-666666666666' }
  );
  assert.equal(fallback.baseStatusEventId, existingEvent.eventId);
});

test('日志/任务请求构造、排序、确认文案与起草署名校验', () => {
  const logRequest = buildFolderCollabLogRequest({
    rootRevision: 'a'.repeat(64), authorId: 'lawyer_1',
    operationId: '11111111-1111-4111-8111-111111111111', date: '2026-12-28', content: '日志正文'
  });
  assert.deepEqual(Object.keys(logRequest).sort(), ['authorId', 'content', 'date', 'operationId', 'rootRevision']);
  assert.equal(FOLDER_COLLAB_LOG_MAX_LENGTH, 20000);
  const todoRequest = buildFolderCollabTodoRequest({
    rootRevision: 'a'.repeat(64), authorId: 'lawyer_1',
    operationId: '11111111-1111-4111-8111-111111111111', content: '任务正文', assigneePersonKey: '', dueAt: ''
  });
  assert.deepEqual(Object.keys(todoRequest).sort(), ['authorId', 'content', 'operationId', 'rootRevision']);
  const withAssignee = buildFolderCollabTodoRequest({
    rootRevision: 'a'.repeat(64), authorId: 'lawyer_1',
    operationId: '11111111-1111-4111-8111-111111111111', content: '任务正文', assigneePersonKey: authors[2].personKey, dueAt: '2026-12-31'
  });
  assert.equal(withAssignee.assigneePersonKey, authors[2].personKey);
  assert.equal(withAssignee.dueAt, '2026-12-31');

  const logs: FolderCollabLog[] = [
    { logId: '1', author: '张律师', memberUuid: authors[0].memberUuid, date: '2026-12-01', createdAt: '2026-12-01T01:00:00.000Z', content: '旧' },
    { logId: '2', author: '李律师', memberUuid: authors[2].memberUuid, date: '2026-12-03', createdAt: '2026-12-03T01:00:00.000Z', content: '新' },
    { logId: '3', author: '张律师', memberUuid: authors[0].memberUuid, date: '2026-12-03', createdAt: '2026-12-03T02:00:00.000Z', content: '更新' }
  ];
  assert.deepEqual(sortFolderCollabLogs(logs).map((log) => log.logId), ['3', '2', '1']);

  const message = folderCollabConfirmMessage(todo({ content: '核对证据清单' }), 'completed', authors);
  assert.match(message, /确认办结该任务/);
  assert.match(message, /对象：核对证据清单/);
  assert.match(message, /负责人：张律师 · aaaaaaaa/);
  const reopenMessage = folderCollabConfirmMessage(todo({ content: '核对证据清单' }), 'reopened', authors);
  assert.match(reopenMessage, /重新打开/);

  assert.equal(isSameWorkAuthor({ id: 'a', name: 'José' }, { id: 'a', name: 'Jose\u0301' }), true);
  assert.equal(isSameWorkAuthor({ id: 'a', name: '张律师' }, { id: 'b', name: '张律师' }), false);
  assert.equal(isSameWorkAuthor({ id: 'a', name: '张律师' }, { id: 'a', name: '李律师' }), false);
  assert.equal(isSameWorkAuthor(null, { id: 'a', name: '张律师' }), false);
});

test('写入阻断原因与常驻提示', () => {
  assert.equal(folderCollabWriteBlockedReason(null, { id: 'a', name: '张律师' }), '正在读取本案文件夹');
  assert.match(folderCollabWriteBlockedReason(snapshot({ degraded: true }), { id: 'a', name: '张律师' }), /降级|不可写/);
  assert.match(folderCollabWriteBlockedReason(snapshot({ issues: [{ code: 'portable_id_missing', message: '缺标识' }] }), { id: 'a', name: '张律师' }), /可移植案件标识/);
  assert.match(folderCollabWriteBlockedReason(snapshot({ rootRevision: '' }), { id: 'a', name: '张律师' }), /不可用/);
  assert.match(folderCollabWriteBlockedReason(snapshot(), null), /我的署名/);
  assert.equal(folderCollabWriteBlockedReason(snapshot(), { id: 'a', name: '张律师' }), '');
  assert.equal(FOLDER_COLLAB_NOTICE, '保存到本案文件夹。现在和以后同步此文件夹的人都能看到全部记录。');
});

test('P1-2 草稿绑定的目录版本与当前版本不一致时判定隔离', () => {
  assert.equal(folderCollabRootRevisionChanged('old', 'new'), true);
  assert.equal(folderCollabRootRevisionChanged('same', 'same'), false);
  assert.equal(folderCollabRootRevisionChanged('', 'new'), false);
  assert.equal(folderCollabRootRevisionChanged('', ''), false);
  assert.equal(folderCollabRootRevisionChanged('old', ''), true);
  assert.equal(folderCollabDraftRevisionMismatch('old', 'new'), true);
  assert.equal(folderCollabDraftRevisionMismatch('same', 'same'), false);
  assert.equal(folderCollabDraftRevisionMismatch('', 'new'), false);
  assert.equal(folderCollabDraftRevisionMismatch('old', ''), true);
});

test('P1-7 任务详情与确认框显示姓名 + UUID 短码，重名可区分', () => {
  assert.equal(folderCollabPersonLabel(authors, authors[0].personKey), '张律师 · aaaaaaaa');
  assert.equal(folderCollabPersonLabel(authors, authors[1].personKey), '张律师 · bbbbbbbb');
  assert.equal(folderCollabPersonLabel(authors, authors[2].personKey), '李律师 · cccccccc');
  assert.equal(folderCollabPersonLabel(authors, `person_${'d'.repeat(32)}`), '未知署名 · dddddddd');
  assert.equal(folderCollabPersonLabel(authors, 'legacy-key'), 'legacy-key');
  const message = folderCollabConfirmMessage(todo({ content: '核对证据' }), 'completed', authors);
  assert.match(message, /负责人：张律师 · aaaaaaaa/);
});

test('面板与入口接线：常驻提示、显式 CSRF、无编辑/删除按钮、旧目录说明', () => {
  const panel = readSource('./components/FolderCollabPanel.tsx');
  assert.match(panel, /保存到本案文件夹。现在和以后同步此文件夹的人都能看到全部记录。/);
  assert.match(panel, /已写入本案文件夹/);
  assert.match(panel, /写错时另写更正说明/);
  assert.match(panel, /useWorkAuthor/);
  assert.match(panel, /readWorkAuthor/);
  assert.match(panel, /isSameWorkAuthor/);
  assert.doesNotMatch(panel, />\s*编辑(日志|该条日志)?\s*</);
  assert.doesNotMatch(panel, />\s*(删除|撤回)(日志|任务)?\s*</);
  assert.match(panel, /确认办结该任务|folderCollabConfirmMessage/);
  assert.match(panel, /draftRootRevisionRef/);
  assert.match(panel, /isolateDraftForRootChange/);
  assert.match(panel, /folderCollabDraftRevisionMismatch/);
  assert.match(panel, /ROOT_REVISION_MISMATCH/);
  assert.match(panel, /rootRevision: draftRootRevisionRef\.current \|\| currentRootRevision\(\)/);
  assert.doesNotMatch(panel, /rootRevision:\s*snapshot\.rootRevision/);
  assert.match(panel, /负责人：\{folderCollabPersonLabel\(authors, todo\.assignee/);
  assert.match(panel, /派活人：\{folderCollabPersonLabel\(authors, todo\.recordedBy/);

  const api = readSource('./api/teamCollab.ts');
  assert.match(api, /getFolderCollabSnapshot/);
  assert.match(api, /createFolderCollabLog/);
  assert.match(api, /createFolderCollabTodo/);
  assert.match(api, /addFolderCollabTodoEvent/);
  assert.match(api, /ensureWorkbenchCsrfToken/);
  assert.match(api, /X-Litigation-CSRF-Token/);
  assert.match(api, /folder-collab\/todos\/\$\{encodeURIComponent\(todoId\)\}\/events/);

  const todosView = readSource('./components/CaseTodosView.tsx');
  assert.match(todosView, /import \{ FolderCollabPanel \}/);
  assert.match(todosView, /文件夹协作/);
  assert.match(todosView, /initialTab="todos"/);
  assert.match(todosView, /if \(!visible\) setCollabOpen\(false\)/);

  const logPanel = readSource('./components/CaseLogPanel.tsx');
  assert.match(logPanel, /import \{ FolderCollabPanel \}/);
  assert.match(logPanel, /timelineSidebar && <button[\s\S]{0,300}?文件夹协作/);
  assert.match(logPanel, /initialTab="logs"/);
  assert.match(logPanel, /if \(!visible\) setFolderCollabOpen\(false\)/);

  const teamTodoPanel = readSource('./components/TeamTodoPanel.tsx');
  assert.match(teamTodoPanel, /共享目录团队任务 · 与本案文件夹分开/);
  const settings = readSource('./components/TeamTodoSettings.tsx');
  assert.match(settings, /共享目录团队任务 · 与本案文件夹分开/);
  const logControls = readSource('./components/TeamLogControls.tsx');
  assert.match(logControls, /写往原共享目录/);
  assert.match(logControls, /沿用原开关/);
});
