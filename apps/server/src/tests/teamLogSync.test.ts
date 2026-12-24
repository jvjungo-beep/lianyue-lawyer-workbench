import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { removeTempDir, makeDirLink } from './helpers/winCompat.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'team-log-sync-'));
process.env.CASE_STORAGE_ROOT = path.join(tmp, 'local');
process.env.TEAM_TODO_DATA_ROOT = path.join(tmp, 'private');
const { runtimeConfig } = await import('../config.js');
const { closeDb, getDb, saveCaseRow } = await import('../db.js');
const { bindCaseIdentity } = await import('../caseIdentity.js');
const { createLawyer } = await import('../lawyerService.js');
const { updateTeamTodoConfig, createTeamTodo, getTeamTodoOverview } = await import('../teamTodoService.js');
const { addCaseLog, addCaseLogInTx, listCaseLogs, deleteCaseLog: deleteLegacy, updateCaseLog: updateLegacy } = await import('../caseLogService.js');
const { currentLocalLogRevision } = await import('../modules/teamCollab/localLogVersions.js');

function updateCaseLog(caseId: string, logId: string, patch: Parameters<typeof updateLegacy>[2]) {
  return updateLegacy(caseId, logId, {
    ...patch,
    expectedRevision: patch.expectedRevision ?? currentLocalLogRevision(getDb(), logId),
    operationId: patch.operationId || `test-update-${randomUUID()}`
  });
}

function deleteCaseLog(caseId: string, logId: string) {
  const log = listCaseLogs(caseId).find(item => item.id === logId)!;
  const expectedRevision = currentLocalLogRevision(getDb(), logId);
  const operationId = `test-delete-${randomUUID()}`;
  const confirmationId = randomUUID();
  getDb().prepare(`INSERT INTO collab_confirmations
    (confirmation_id,owner_key,operation_id,action,target_json,expires_at,created_at) VALUES (?,?,?,?,?,?,?)`)
    .run(confirmationId, log.authorId || log.authorName || 'local:default', operationId, 'delete', JSON.stringify({
      caseId, logId, expectedRevision, reason: '测试明确二次确认'
    }), new Date(Date.now() + 60_000).toISOString(), new Date().toISOString());
  return deleteLegacy(caseId, logId, { expectedRevision, operationId, confirmationId });
}
const { teamLogs, refreshTeamLogs } = await import('../modules/teamCollab/logSync.js');
const { latestChanges, publishChange } = await import('../modules/teamCollab/logFiles.js');
after(async () => { closeDb(); await removeTempDir(tmp); });

function select(device: string) {
  closeDb();
  runtimeConfig.caseStorageRoot = path.join(tmp, device, 'local');
  process.env.TEAM_TODO_DATA_ROOT = path.join(tmp, device, 'private');
  return path.join(tmp, device, 'shared');
}

async function setup(device: string, name: string, portable = 'public-case') {
  const root = select(device);
  for (const person of new Set(['甲', '乙', name])) fs.mkdirSync(path.join(root, person), { recursive: true });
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

function outbox(logId: string) {
  return (getDb().prepare('SELECT op,payload,sent,blocked_reason FROM team_log_outbox WHERE log_id=? ORDER BY rowid').all(logId) as unknown as Array<{
    op: string; payload: string; sent: number; blocked_reason: string | null;
  }>).map(row => ({ ...row, change: JSON.parse(row.payload) as import('../modules/teamCollab/logFiles.js').LogChange }));
}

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

test('其他成员共享入站日志含本机路径时产生 issue 且不得展示', async () => {
  const sender = await setup('inbound-path-sender', '乙');
  await teamLogs('inbound-path-sender', { scope: sender.scope, action: 'enable' });
  const entry = addCaseLog('inbound-path-sender', { date, content: '入站前安全共享正文', operationId: 'inbound-path-log', authorId: sender.authorId });
  await refreshTeamLogs();
  const receiver = await setup('inbound-path-receiver', '甲');
  await teamLogs('inbound-path-receiver', { scope: receiver.scope, action: 'enable' });
  fs.rmSync(path.join(receiver.root, '乙'), { recursive: true, force: true });
  fs.cpSync(path.join(sender.root, '乙'), path.join(receiver.root, '乙'), { recursive: true });
  const folder = path.join(receiver.root, '乙', 'logs', '2026-12');
  const file = path.join(folder, fs.readdirSync(folder).find(name => name.includes(entry.id))!);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('入站前安全共享正文', '入站紧邻/Users/zhang/案件.pdf'));
  const received = await teamLogs('inbound-path-receiver');
  assert.equal(received.logs.some(log => log.id.includes(entry.id)), false);
  assert.ok(received.status.issues.some(issue => issue.includes('本机路径')));
});

test('删案时缺父 withdraw 重接最近已发布 create，断链接收端不得继续显示原文', async () => {
  const a = await setup('c1-remove-source', '甲');
  await teamLogs('c1-remove-source', { scope: a.scope, action: 'enable' });
  const entry = addCaseLog('c1-remove-source', { date, content: '撤回前原文', operationId: 'c1-remove-create', authorId: a.authorId });
  await refreshTeamLogs();
  const b = await setup('c1-remove-receiver', '乙');
  fs.cpSync(a.root, b.root, { recursive: true });
  const initial = await teamLogs('c1-remove-receiver', { scope: b.scope, action: 'enable' });
  assert.deepEqual(initial.logs.map(log => log.content), ['撤回前原文']);

  select('c1-remove-source');
  fs.renameSync(a.root, a.root + '-offline');
  updateCaseLog('c1-remove-source', entry.id, { content: '尚未发布的修订' });
  deleteCaseLog('c1-remove-source', entry.id);
  const { dismissCase } = await import('../caseDismissalService.js');
  await dismissCase('c1-remove-source');
  fs.renameSync(a.root + '-offline', a.root);
  await refreshTeamLogs();
  const rows = outbox(entry.id);
  const create = rows.find(row => row.change.kind === 'create')!;
  const update = rows.find(row => row.change.kind === 'update')!;
  const withdraw = rows.find(row => row.change.kind === 'withdraw')!;
  assert.equal(update.sent, 2);
  assert.equal(withdraw.sent, 1);
  assert.equal(withdraw.change.parent, create.op, '禁止按已取消 update 原样发送 withdraw');
  assert.match(withdraw.blocked_reason || '', /重接/);
  const issues: string[] = [];
  assert.deepEqual(latestChanges([create.change, { ...withdraw.change, parent: update.op }], issues), [], '断链撤回必须隐藏原文');
  assert.ok(issues.length > 0);

  fs.cpSync(a.root, b.root, { recursive: true });
  select('c1-remove-receiver');
  const received = await teamLogs('c1-remove-receiver');
  assert.deepEqual(received.logs, [], '有效重接后接收端应撤回原文');
});

test('暂停时 pending update 后的 withdraw 同样重接并取消被跨越的旧任务', async () => {
  const a = await setup('c1-pause-source', '甲');
  await teamLogs('c1-pause-source', { scope: a.scope, action: 'enable' });
  const entry = addCaseLog('c1-pause-source', { date, content: '暂停撤回原文', operationId: 'c1-pause-create', authorId: a.authorId });
  await refreshTeamLogs();
  fs.renameSync(a.root, a.root + '-offline');
  updateCaseLog('c1-pause-source', entry.id, { content: '暂停时未发修订' });
  deleteCaseLog('c1-pause-source', entry.id);
  await teamLogs('c1-pause-source', { scope: a.scope, action: 'pause' });
  fs.renameSync(a.root + '-offline', a.root);
  await refreshTeamLogs();
  const rows = outbox(entry.id);
  const create = rows.find(row => row.change.kind === 'create')!;
  const update = rows.find(row => row.change.kind === 'update')!;
  const withdraw = rows.find(row => row.change.kind === 'withdraw')!;
  assert.equal(update.sent, 2, '被后续撤回跨越的 pending update 不得恢复后重发');
  assert.equal(withdraw.sent, 1);
  assert.equal(withdraw.change.parent, create.op);
  await teamLogs('c1-pause-source', { scope: a.scope, action: 'enable' });
  await refreshTeamLogs();
  assert.equal(outbox(entry.id).find(row => row.change.kind === 'update')?.sent, 2);
});

test('从未发布的 create→withdraw 全链 no-op，恢复同步也不得补发原文', async () => {
  const a = await setup('c1-no-root', '甲');
  await teamLogs('c1-no-root', { scope: a.scope, action: 'enable' });
  fs.renameSync(a.root, a.root + '-offline');
  const entry = addCaseLog('c1-no-root', { date, content: '从未共享的原文', operationId: 'c1-no-root-create', authorId: a.authorId });
  deleteCaseLog('c1-no-root', entry.id);
  await teamLogs('c1-no-root', { scope: a.scope, action: 'pause' });
  fs.renameSync(a.root + '-offline', a.root);
  await refreshTeamLogs();
  const rows = outbox(entry.id);
  assert.equal(rows.find(row => row.change.kind === 'withdraw')?.sent, 2, '无已发布祖先的 withdraw 只能 no-op 隔离');
  assert.match(rows.find(row => row.change.kind === 'withdraw')?.blocked_reason || '', /无.*发布|没有.*发布/);
  assert.equal(rows.find(row => row.change.kind === 'create')?.sent, 2, '未发布祖先也必须取消以免恢复后重新出现');
  assert.equal(fs.existsSync(path.join(a.root, '甲', 'logs')), false);
  assert.equal(fs.existsSync(path.join(a.root, '甲', 'events', entry.id)), false);
  await teamLogs('c1-no-root', { scope: a.scope, action: 'enable' });
  await refreshTeamLogs();
  assert.equal(fs.existsSync(path.join(a.root, '甲', 'logs')), false);
});

test('崩溃后 create 文件已落盘但 sent=0 时依据共享缓存修复父链并撤回', async () => {
  const a = await setup('c1-crashed-create', '甲');
  await teamLogs('c1-crashed-create', { scope: a.scope, action: 'enable' });
  const entry = addCaseLog('c1-crashed-create', { date, content: '崩溃前已落盘原文', operationId: 'c1-crash-create', authorId: a.authorId });
  const create = outbox(entry.id)[0];
  const { getTeamTodoConfig } = await import('../teamTodoService.js');
  const config = await getTeamTodoConfig();
  publishChange(create.change, config.members.find(member => member.personKey === config.currentOperatorPersonKey)!);
  assert.equal(outbox(entry.id)[0].sent, 0, '模拟文件发布后、sent=1 落库前崩溃');
  assert.equal(fs.existsSync(path.join(a.root, '甲', 'logs', '2026-12', `${date}_log_${entry.id}.md`)), true);
  fs.renameSync(a.root, a.root + '-offline');
  deleteCaseLog('c1-crashed-create', entry.id);
  await teamLogs('c1-crashed-create', { scope: a.scope, action: 'pause' });
  fs.renameSync(a.root + '-offline', a.root);
  await refreshTeamLogs();
  const rows = outbox(entry.id);
  assert.equal(rows.find(row => row.change.kind === 'create')?.sent, 1, '共享缓存确认已落盘后必须修复 sent');
  assert.equal(rows.find(row => row.change.kind === 'withdraw')?.sent, 1);
  assert.equal(rows.find(row => row.change.kind === 'withdraw')?.change.parent, create.op);
  const b = await setup('c1-crash-receiver', '乙');
  fs.cpSync(a.root, b.root, { recursive: true });
  const received = await teamLogs('c1-crash-receiver', { scope: b.scope, action: 'enable' });
  assert.deepEqual(received.logs, [], '已落盘原文必须被撤回而不是永久残留');
});

test('撤回父链无法确定时保持 pending 并产生 issue，不得原样外发', async () => {
  const a = await setup('c1-unknown-parent', '甲');
  await teamLogs('c1-unknown-parent', { scope: a.scope, action: 'enable' });
  const entry = addCaseLog('c1-unknown-parent', { date, content: '父链未知', operationId: 'c1-unknown-create', authorId: a.authorId });
  await refreshTeamLogs();
  const create = outbox(entry.id)[0];
  deleteCaseLog('c1-unknown-parent', entry.id);
  getDb().prepare('DELETE FROM team_log_outbox WHERE op=?').run(create.op);
  const view = await teamLogs('c1-unknown-parent');
  const withdraw = outbox(entry.id)[0];
  assert.equal(withdraw.sent, 0);
  assert.ok(view.status.issues.some(issue => /父链|祖先/.test(issue)));
  assert.equal(view.status.pending, 1);
  assert.equal(fs.existsSync(path.join(a.root, '甲', 'events', entry.id, withdraw.op + '.json')), false);
});

test('同名律师缺少 lawyerId 时带 author_id 日志不按姓名共享，legacy 仅人工迁移', async () => {
  const a = await setup('same-name-lawyers', '同名');
  const second = createLawyer({ name: '同名', phone: '', title: '律师', isDefault: false });
  const config = await updateTeamTodoConfig({});
  assert.equal(config.members.find(member => member.name === '同名')?.lawyerId, undefined);
  await teamLogs('same-name-lawyers', { scope: a.scope, action: 'enable' });
  addCaseLog('same-name-lawyers', { date, content: '第一位同名律师', operationId: 'same-name-first', authorId: a.authorId });
  addCaseLog('same-name-lawyers', { date, content: '第二位同名律师', operationId: 'same-name-second', authorId: second.id });
  const blocked = await teamLogs('same-name-lawyers');
  assert.equal(blocked.status.pending, 0);
  assert.equal(blocked.status.published, 0);
  assert.equal(fs.existsSync(path.join(a.root, '同名', 'logs')), false);

  const legacyId = randomUUID();
  getDb().prepare(`INSERT INTO case_logs(id,case_id,case_name,log_date,content,source,operation_id,author_id,author_name,created_at)
    VALUES(?,?,?,?,?,'manual',?,NULL,?,?)`).run(legacyId, 'same-name-lawyers', '合成案件', date, '同名 legacy 历史', 'same-name-legacy', '同名', new Date().toISOString());
  const preview = await teamLogs('same-name-lawyers', { scope: a.scope, action: 'preview' });
  assert.deepEqual(preview.status.preview?.map(row => row.id), [legacyId]);
  await teamLogs('same-name-lawyers', { scope: a.scope, action: 'migrate', tokens: [preview.status.preview![0].token] });
  assert.equal((await teamLogs('same-name-lawyers')).status.published, 1);
});

test('暂停后仍按持久 outbox 返回 shared 与计数，已共享日志仍禁止绕过暂停修改', async () => {
  const a = await setup('pause-shared', '甲');
  await teamLogs('pause-shared', { scope: a.scope, action: 'enable' });
  const published = addCaseLog('pause-shared', { date, content: '暂停前已共享', operationId: 'pause-shared-published', authorId: a.authorId });
  await refreshTeamLogs();
  const pending = addCaseLog('pause-shared', { date, content: '暂停前待发送', operationId: 'pause-shared-pending', authorId: a.authorId });
  const paused = await teamLogs('pause-shared', { scope: a.scope, action: 'pause' });
  assert.deepEqual(paused.logs, []);
  assert.ok(paused.shared.has(published.id), '暂停不得抹去已共享身份');
  assert.ok(paused.shared.has(pending.id), '暂停不得抹去待发送身份');
  assert.equal(paused.status.published, 1);
  assert.equal(paused.status.pending, 1);
  assert.throws(() => updateCaseLog('pause-shared', published.id, { content: '暂停后不得直接修改' }), { statusCode: 409 });
});

test('案件移除事务取消未发 create/update，withdraw 无 enabled 仍发且无效任务不阻塞其他案件', async () => {
  const a = await setup('lifecycle-main', '甲', 'lifecycle-public');
  await teamLogs('lifecycle-main', { scope: a.scope, action: 'enable' });
  const otherRoot = path.join(tmp, 'lifecycle-other-case-root');
  fs.mkdirSync(otherRoot, { recursive: true });
  saveCaseRow({ caseId: 'lifecycle-other', caseName: '另一案件', caseNumber: '另一案号', court: '', causeOfAction: '',
    stage: '一审', ourPosition: 'plaintiff', ourParties: [], opponentParties: [], thirdParties: [],
    templateKey: 'civil_first', autoArchiveThreshold: 0.85, updatedAt: '' }, otherRoot, true);
  bindCaseIdentity('lifecycle-other', 'lifecycle-other-public');
  await teamLogs('lifecycle-other', { scope: a.scope, action: 'enable' });

  const withdrawn = addCaseLog('lifecycle-main', { date, content: '稍后撤回', operationId: 'lifecycle-withdraw-create', authorId: a.authorId });
  const updated = addCaseLog('lifecycle-main', { date, content: '原共享正文', operationId: 'lifecycle-update-create', authorId: a.authorId });
  await refreshTeamLogs();
  assert.equal(getDb().prepare('SELECT sent FROM team_log_outbox WHERE log_id=?').get(withdrawn.id)?.sent, 1);

  fs.renameSync(a.root, a.root + '-offline');
  const pendingCreate = addCaseLog('lifecycle-main', { date, content: '尚未发布即移除', operationId: 'lifecycle-pending-create', authorId: a.authorId });
  updateCaseLog('lifecycle-main', updated.id, { content: '尚未发布的修订' });
  deleteCaseLog('lifecycle-main', withdrawn.id);
  const templatePayload = JSON.parse(String(getDb().prepare('SELECT payload FROM team_log_outbox WHERE log_id=? ORDER BY rowid DESC LIMIT 1').get(withdrawn.id)?.payload));
  const invalidOperationId = randomUUID();
  getDb().prepare('INSERT INTO team_log_outbox(op,scope,case_id,log_id,payload) VALUES(?,?,?,?,?)').run(
    invalidOperationId, a.scope, 'lifecycle-other', randomUUID(), JSON.stringify({
      ...templatePayload, operationId: invalidOperationId, logId: randomUUID(), kind: 'create', parent: null,
      portableCaseId: 'wrong-binding', content: '无效绑定不得外发'
    })
  );
  const otherPending = addCaseLog('lifecycle-other', { date, content: '其他案件继续发布', operationId: 'lifecycle-other-pending', authorId: a.authorId });
  await teamLogs('lifecycle-other', { scope: a.scope, action: 'pause' });
  const { dismissCase } = await import('../caseDismissalService.js');
  await dismissCase('lifecycle-main');

  const cancelled = (getDb().prepare('SELECT log_id,payload,sent,blocked_reason FROM team_log_outbox WHERE log_id IN (?,?) ORDER BY rowid')
    .all(pendingCreate.id, updated.id) as Array<{ log_id: string; payload: string; sent: number; blocked_reason: string | null }>)
    .filter(row => row.log_id === pendingCreate.id || JSON.parse(row.payload).kind === 'update');
  assert.equal(getDb().prepare('SELECT enabled FROM team_log_settings WHERE scope=? AND case_id=?').get(a.scope, 'lifecycle-main')?.enabled, 0);
  assert.equal(cancelled.length, 2);
  assert.ok(cancelled.every(row => row.sent === 2), 'pending create/update 必须取消而不是物理删除');
  assert.ok(cancelled.every(row => typeof row.blocked_reason === 'string' && row.blocked_reason.length > 0), '取消原因必须可审计');
  assert.equal(getDb().prepare('SELECT sent FROM team_log_outbox WHERE log_id=? ORDER BY rowid DESC LIMIT 1').get(withdrawn.id)?.sent, 0);
  assert.equal(getDb().prepare('SELECT 1 FROM case_identity_bindings WHERE local_case_id=?').get('lifecycle-main'), undefined);
  fs.renameSync(a.root + '-offline', a.root);

  assert.equal(await refreshTeamLogs(), true, '只有 pending withdraw 时也必须刷新并保持监听');
  const withdrawPayload = JSON.parse(String(getDb().prepare('SELECT payload FROM team_log_outbox WHERE log_id=? ORDER BY rowid DESC LIMIT 1').get(withdrawn.id)?.payload));
  assert.equal(getDb().prepare('SELECT sent FROM team_log_outbox WHERE log_id=? ORDER BY rowid DESC LIMIT 1').get(withdrawn.id)?.sent, 1);
  assert.equal(fs.existsSync(path.join(a.root, '甲', 'events', withdrawn.id, withdrawPayload.operationId + '.json')), true);
  assert.equal(getDb().prepare('SELECT sent FROM team_log_outbox WHERE log_id=?').get(otherPending.id)?.sent, 0, 'pause 的其他案件不应误发');

  const other = await teamLogs('lifecycle-other', { scope: a.scope, action: 'enable' });
  assert.equal(getDb().prepare('SELECT sent FROM team_log_outbox WHERE op=?').get(invalidOperationId)?.sent, 2, '无效绑定任务应隔离');
  assert.equal(getDb().prepare('SELECT sent FROM team_log_outbox WHERE log_id=?').get(otherPending.id)?.sent, 1, '无效任务不得阻塞后续其他案件');
  assert.equal(other.status.published, 1);
  assert.equal(other.status.pending, 0);
});

test('案件删除回滚时同步设置和 outbox 取消状态一并回滚', async () => {
  const a = await setup('lifecycle-rollback', '甲', 'lifecycle-rollback-public');
  await teamLogs('lifecycle-rollback', { scope: a.scope, action: 'enable' });
  const withdrawn = addCaseLog('lifecycle-rollback', { date, content: '回滚前已共享', operationId: 'rollback-withdraw-create', authorId: a.authorId });
  await refreshTeamLogs();
  const pending = addCaseLog('lifecycle-rollback', { date, content: '回滚后仍待发送', operationId: 'rollback-pending-create', authorId: a.authorId });
  deleteCaseLog('lifecycle-rollback', withdrawn.id);
  const { prepareTeamLogsForCaseRemoval } = await import('../modules/teamCollab/teamLogLifecycle.js');
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  prepareTeamLogsForCaseRemoval(db, 'lifecycle-rollback');
  db.prepare('DELETE FROM cases WHERE id=?').run('lifecycle-rollback');
  assert.equal(db.prepare('SELECT sent FROM team_log_outbox WHERE log_id=?').get(pending.id)?.sent, 2);
  db.exec('ROLLBACK');
  assert.ok(db.prepare('SELECT id FROM cases WHERE id=?').get('lifecycle-rollback'));
  assert.ok(db.prepare('SELECT local_case_id FROM case_identity_bindings WHERE local_case_id=?').get('lifecycle-rollback'));
  assert.equal(db.prepare('SELECT enabled FROM team_log_settings WHERE scope=? AND case_id=?').get(a.scope, 'lifecycle-rollback')?.enabled, 1);
  assert.equal(db.prepare('SELECT sent FROM team_log_outbox WHERE log_id=?').get(pending.id)?.sent, 0);
  assert.equal(db.prepare('SELECT sent FROM team_log_outbox WHERE log_id=? ORDER BY rowid DESC LIMIT 1').get(withdrawn.id)?.sent, 0);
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
