import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { removeTempDir, makeDirLink } from './helpers/winCompat.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'team-log-sync-'));
process.env.CASE_STORAGE_ROOT = path.join(tmp, 'local');
process.env.TEAM_TODO_DATA_ROOT = path.join(tmp, 'private');
const { runtimeConfig } = await import('../config.js');
const { closeDb, getDb, saveCaseRow } = await import('../db.js');
const { bindCaseIdentity } = await import('../caseIdentity.js');
const { createLawyer } = await import('../lawyerService.js');
const { updateTeamTodoConfig, createTeamTodo, getTeamTodoOverview } = await import('../teamTodoService.js');
const { addCaseLog, addCaseLogInTx, listCaseLogs, deleteCaseLog, updateCaseLog } = await import('../caseLogService.js');
const { teamLogs, refreshTeamLogs } = await import('../modules/teamCollab/logSync.js');
const { latestChanges } = await import('../modules/teamCollab/logFiles.js');
after(async () => { closeDb(); await removeTempDir(tmp); });

function select(device: string) {
  closeDb();
  runtimeConfig.caseStorageRoot = path.join(tmp, device, 'local');
  process.env.TEAM_TODO_DATA_ROOT = path.join(tmp, device, 'private');
  return path.join(tmp, device, 'shared');
}

async function setup(device: string, name: string, portable = 'public-case') {
  const root = select(device);
  for (const person of ['甲', '乙']) fs.mkdirSync(path.join(root, person), { recursive: true });
  const author = createLawyer({ name, phone: '', title: '律师', isDefault: true });
  saveCaseRow({ caseId: device, caseName: '合成案件', caseNumber: '合成案号', court: '', causeOfAction: '',
    stage: '一审', ourPosition: 'plaintiff', ourParties: [], opponentParties: [], thirdParties: [],
    templateKey: 'civil_first', autoArchiveThreshold: 0.85, updatedAt: '' }, runtimeConfig.caseStorageRoot, true);
  bindCaseIdentity(device, portable);
  const config = await updateTeamTodoConfig({ workLogRoot: root, todoRoot: root });
  const key = config.members.find(m => m.name === name)!.personKey;
  await updateTeamTodoConfig({ currentOperatorPersonKey: key });
  const { status } = await teamLogs(device);
  assert.equal(status.enabled, false);
  return { root, key, scope: status.scope, authorId: author.id };
}
const date = '2026-12-01';

test('Mac 和 Windows 两套私有库：历史预览不发布、跨机汇聚、离线修订、撤回和重建', async () => {
  const a = await setup('mac', '甲');
  const old = addCaseLog('mac', { date, content: '合成历史', operationId: 'old', authorId: a.authorId });
  await teamLogs('mac', { scope: a.scope, action: 'enable' });
  const preview = await teamLogs('mac', { scope: a.scope, action: 'preview' });
  assert.equal(preview.status.preview?.length, 1);
  assert.ok(!fs.existsSync(path.join(a.root, '甲', 'logs')));
  updateCaseLog('mac', old.id, { content: '已修订历史' });
  await assert.rejects(teamLogs('mac', { scope: a.scope, action: 'migrate', tokens: [preview.status.preview![0].token] }), { statusCode: 409 });
  const next = await teamLogs('mac', { scope: a.scope, action: 'preview' });
  await teamLogs('mac', { scope: a.scope, action: 'migrate', tokens: [next.status.preview![0].token] });
  const entry = { date, content: '合成进展', operationId: 'one', authorId: a.authorId };
  const one = addCaseLog('mac', entry);
  addCaseLog('mac', entry);
  const db = getDb();
  db.exec('BEGIN');
  addCaseLogInTx(db, 'mac', { ...entry, operationId: 'rollback' });
  db.exec('ROLLBACK');
  await refreshTeamLogs();
  assert.equal((await teamLogs('mac')).status.published, 2);
  const folder = path.join(a.root, '甲', 'logs', '2026-12');
  const files = fs.readdirSync(folder);
  assert.equal(files.length, 2);
  const file = path.join(folder, files.find(n => n.includes(one.id))!);
  const original = fs.readFileSync(file, 'utf8');
  assert.match(original, /portableCaseId: "public-case"/);
  assert.ok(!original.includes(tmp) && !original.includes(a.authorId));
  assert.ok(!fs.existsSync(path.join(a.root, '乙', '.workbench-member.json')));
  const b = await setup('windows', '乙');
  select('mac');
  const todo = await createTeamTodo({ caseId: 'mac', content: '合成任务', recordedByPersonKey: a.key,
    assigneePersonKey: b.key, operationId: 'task', source: 'workbench' });
  const json = JSON.parse(fs.readFileSync(path.join(a.root, 'items', todo.todoId + '.json'), 'utf8'));
  assert.equal(json.portableCaseId, 'public-case');
  assert.ok(!json.caseId);
  fs.cpSync(a.root, b.root, { recursive: true });
  select('windows');
  const received = await teamLogs('windows', { scope: b.scope, action: 'enable' });
  assert.deepEqual(received.status.issues, []);
  assert.equal(received.logs.length, 2);
  assert.ok(received.logs.every(l => l.teamReadOnly && l.caseId === 'windows'));
  assert.equal(listCaseLogs('windows').length, 0);
  const tasks = await getTeamTodoOverview();
  assert.equal(tasks.activeItems[0].caseId, 'windows');
  assert.equal(tasks.activeItems[0].assignee, b.key);
  const offline = b.root + '-offline';
  fs.renameSync(b.root, offline);
  const degraded = await teamLogs('windows');
  assert.ok(degraded.status.degraded);
  assert.equal(degraded.logs.length, 2);
  fs.renameSync(offline, b.root);
  select('mac');
  fs.renameSync(a.root, a.root + '-offline');
  updateCaseLog('mac', one.id, { content: '离线的修订' });
  assert.equal((await teamLogs('mac')).status.pending, 1);
  assert.ok(!fs.existsSync(a.root));
  fs.renameSync(a.root + '-offline', a.root);
  await refreshTeamLogs();
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  fs.cpSync(a.root, b.root, { recursive: true });
  select('windows');
  assert.ok((await teamLogs('windows')).logs.some(l => l.content === '离线的修订'));
  select('mac');
  deleteCaseLog('mac', one.id);
  await refreshTeamLogs();
  fs.cpSync(a.root, b.root, { recursive: true });
  select('windows');
  assert.deepEqual((await teamLogs('windows')).logs.map(l => l.content), ['已修订历史']);
  const fresh = await setup('rebuild', '乙');
  fs.cpSync(b.root, fresh.root, { recursive: true });
  const rebuilt = await teamLogs('rebuild', { scope: fresh.scope, action: 'enable' });
  assert.deepEqual(rebuilt.logs.map(l => l.content), ['已修订历史']);
});

test('不凭案名归案，用户核对后映射；噪音、冲突副本与符号链接隔离', async () => {
  const b = await setup('unmapped', '乙', 'another');
  const source = await setup('source', '甲');
  await teamLogs('source', { action: 'enable', scope: source.scope });
  addCaseLog('source', { date, content: '单独测试绑定', operationId: 'bind', authorId: source.authorId });
  await refreshTeamLogs();
  fs.cpSync(source.root, b.root, { recursive: true });
  select('unmapped');
  const view = await teamLogs('unmapped', { scope: b.scope, action: 'enable' });
  assert.equal(view.logs.length, 0);
  assert.equal(view.status.unmapped[0].portableCaseId, 'public-case');
  const bound = await teamLogs('unmapped', { scope: b.scope, action: 'link', portableCaseId: 'public-case' });
  assert.equal(bound.logs.length, 1);
  const folder = path.join(b.root, '甲', 'logs', '2026-12');
  fs.writeFileSync(path.join(folder, '.DS_Store'), 'noise');
  fs.writeFileSync(path.join(folder, 'a_log_b.md.partial'), 'noise');
  assert.deepEqual((await teamLogs('unmapped')).status.issues, []);
  const conflict = path.join(folder, 'a_log_b (冲突副本).md');
  fs.writeFileSync(conflict, 'copy');
  const warn = await teamLogs('unmapped');
  assert.equal(warn.logs.length, 1);
  assert.match(warn.status.issues.join(''), /冲突副本/);
  assert.equal(fs.readFileSync(conflict, 'utf8'), 'copy');
  fs.renameSync(conflict, path.join(tmp, 'isolated-copy.md'));
  const outside = path.join(tmp, 'outside');
  fs.mkdirSync(outside);
  makeDirLink(outside, path.join(b.root, '乙', 'logs'));
  addCaseLog('unmapped', { date, content: '阻止越界', operationId: 'blocked', authorId: b.authorId });
  assert.equal((await teamLogs('unmapped')).status.pending, 1);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('乱序修订按父事件汇聚；并发分叉保留共同版本并告警', () => {
  const base = { memberUuid: 'member', operationId: 'a', logId: 'log', portableCaseId: 'case', parent: null, kind: 'create' } as import('../modules/teamCollab/logFiles.js').LogChange;
  const child = { ...base, kind: 'update' as const, operationId: 'b', parent: 'a' };
  const issues: string[] = [];
  assert.equal(latestChanges([child, base], issues)[0].operationId, 'b');
  assert.equal(issues.length, 0);
  assert.equal(latestChanges([child, { ...child, operationId: 'c' }, base], issues)[0].operationId, 'a');
  assert.equal(issues.length, 1);
});

test('双机独立成员映射进入 scope：解除后隔离旧缓存与 unseen，切回恢复各自发送队列', async () => {
  const receiver = await setup('scope-receiver', '甲');
  const base = await teamLogs('scope-receiver', { scope: receiver.scope, action: 'enable' });
  const sender = await setup('scope-sender', '乙');
  await teamLogs('scope-sender', { scope: sender.scope, action: 'enable' });
  addCaseLog('scope-sender', { date, content: '独立成员共享日志', operationId: 'independent-member-log', authorId: sender.authorId });
  await refreshTeamLogs();

  select('scope-receiver');
  const independent = path.join(tmp, '独立成员映射', '乙');
  fs.mkdirSync(path.dirname(independent), { recursive: true });
  fs.cpSync(path.join(sender.root, '乙'), independent, { recursive: true });
  fs.rmSync(path.join(receiver.root, '乙'), { recursive: true, force: true });
  await updateTeamTodoConfig({ memberFolders: [independent] });
  const mappedStatus = await teamLogs('scope-receiver');
  const mappedScope = mappedStatus.status.scope;
  await teamLogs('scope-receiver', { scope: mappedScope, action: 'enable' });
  const mapped = await teamLogs('scope-receiver');
  assert.deepEqual(mapped.logs.map(log => log.content), ['独立成员共享日志']);

  const mappedPending = addCaseLog('scope-receiver', {
    date, content: '映射配置下待发送', operationId: 'mapped-scope-pending', authorId: receiver.authorId
  });
  assert.equal(getDb().prepare('SELECT sent FROM team_log_outbox WHERE log_id=?').get(mappedPending.id)?.sent, 0);
  await updateTeamTodoConfig({ memberFolders: [] });
  const unmapped = await teamLogs('scope-receiver');
  assert.equal(unmapped.status.scope, base.status.scope, '解除映射应精确恢复原 scope');
  assert.notEqual(unmapped.status.scope, mappedScope, '独立成员目录必须进入 scope');
  assert.deepEqual(unmapped.logs, [], '解除映射后不得展示旧成员缓存');
  assert.ok(!unmapped.status.issues.some(issue => issue.includes('暂时缺失')), '旧 scope 缓存不得计 unseen');

  const basePending = addCaseLog('scope-receiver', {
    date, content: '原配置仍可发送', operationId: 'base-scope-pending', authorId: receiver.authorId
  });
  const flushed = await teamLogs('scope-receiver');
  assert.equal(flushed.status.published, 1, '旧 scope 的 unseen 不得阻断当前案件 flush');
  assert.equal(getDb().prepare('SELECT sent FROM team_log_outbox WHERE log_id=?').get(basePending.id)?.sent, 1);
  assert.equal(getDb().prepare('SELECT sent FROM team_log_outbox WHERE log_id=?').get(mappedPending.id)?.sent, 0);

  await updateTeamTodoConfig({ memberFolders: [independent] });
  const restored = await teamLogs('scope-receiver');
  assert.equal(restored.status.scope, mappedScope);
  assert.equal(getDb().prepare('SELECT sent FROM team_log_outbox WHERE log_id=?').get(mappedPending.id)?.sent, 1, '切回后恢复 mapped scope 队列');
  assert.deepEqual(restored.logs.map(log => log.content), ['独立成员共享日志']);
});

test('同库切换记录人不重复展示，未署名的新增日志不自动发布，暂停不外发', async () => {
  const a = await setup('switch-user', '甲');
  await teamLogs('switch-user', { scope: a.scope, action: 'enable' });
  const entry = { date, content: '本人', operationId: 'first', authorId: a.authorId };
  addCaseLog('switch-user', entry);
  addCaseLog('switch-user', { date, content: '未署名', operationId: 'anonymous' });
  assert.equal((await teamLogs('switch-user')).status.published, 1);
  await teamLogs('switch-user', { scope: a.scope, action: 'pause' });
  addCaseLog('switch-user', { ...entry, operationId: 'paused' });
  const config = await updateTeamTodoConfig({});
  const key = config.members.find(m => m.name === '乙')!.personKey;
  await updateTeamTodoConfig({ currentOperatorPersonKey: key });
  await assert.rejects(teamLogs('switch-user', { scope: a.scope, action: 'enable' }), { statusCode: 409 });
  const { status } = await teamLogs('switch-user');
  const result = await teamLogs('switch-user', { scope: status.scope, action: 'enable' });
  assert.equal(result.logs.length, 0);
  assert.equal(listCaseLogs('switch-user').length, 3);
  assert.equal(fs.readdirSync(path.join(a.root, '甲', 'logs', '2026-12')).length, 1);
});
