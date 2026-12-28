import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { removeTempDir, symlinkSkip, canCreateSymlink } from './helpers/winCompat.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-collab-'));
// 模块导入前隔离 HOME、本地配置与坚果云根发现，禁止读取真实用户目录、坚果云数据库或外置卷。
const isolatedHome = path.join(sandbox, 'isolated-home');
const isolatedNutstoreRoot = path.join(sandbox, 'isolated-nutstore-root');
const isolatedNutstoreDb = path.join(sandbox, 'isolated-nutstore.db');
const bootstrapKinglex = path.join(sandbox, 'bootstrap', 'kinglex');
for (const dir of [isolatedHome, isolatedNutstoreRoot, bootstrapKinglex]) fs.mkdirSync(dir, { recursive: true });
{
  const nutstoreDb = new DatabaseSync(isolatedNutstoreDb);
  try {
    nutstoreDb.exec('CREATE TABLE IF NOT EXISTS sndconfigfeedface (key TEXT PRIMARY KEY, value TEXT)');
    nutstoreDb.prepare('INSERT OR REPLACE INTO sndconfigfeedface(key,value) VALUES(?,?)')
      .run('sandbox_name', JSON.stringify({ absPath: isolatedNutstoreRoot }));
  } finally {
    nutstoreDb.close();
  }
}
process.env.HOME = isolatedHome;
process.env.USERPROFILE = isolatedHome;
process.env.XDG_CONFIG_HOME = path.join(isolatedHome, '.config');
process.env.LOCAL_SKILL_DIRS = path.join(isolatedHome, 'skills');
process.env.NUTSTORE_DB_PATH = isolatedNutstoreDb;
process.env.KINGLEX_DATA_ROOT = bootstrapKinglex;
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'bootstrap', 'storage');
process.env.TEAM_TODO_DATA_ROOT = path.join(sandbox, 'bootstrap', 'private');
process.env.TEAM_COLLAB_DATA_ROOT = path.join(sandbox, 'bootstrap', 'collab');
fs.mkdirSync(process.env.CASE_STORAGE_ROOT, { recursive: true });
fs.mkdirSync(process.env.TEAM_TODO_DATA_ROOT, { recursive: true });
fs.mkdirSync(process.env.TEAM_COLLAB_DATA_ROOT, { recursive: true });

const { runtimeConfig } = await import('../config.js');
const { closeDb, getDb, saveCaseRow, updateCaseRootPath } = await import('../db.js');
const { bindCaseIdentity } = await import('../caseIdentity.js');
const { createLawyer } = await import('../lawyerService.js');
const { registerTeamCollabRoutes } = await import('../routes/teamCollab.js');
const {
  resetWorkbenchSessionForTest,
  consumeWorkbenchBootstrapTicket,
  buildWorkbenchSessionCookie
} = await import('../workbenchSession.js');
const { appendTeamTodoEventRecord, createTeamTodoItemRecord } = await import('../teamTodoStore.js');
const { ensureCaseIdentityMarker, readCaseIdentityMarker } = await import('../caseIdentityMarker.js');
const { defaultTeamTodoConfig, writeTeamTodoConfig } = await import('../teamTodoStore.js');
const { atomicPublishImmutableFile, localPath } = await import('../nutstoreGuard.js');
const { createTeamTodo, getTeamTodoOverview, updateTeamTodoConfig } = await import('../teamTodoService.js');

const app = Fastify();
registerTeamCollabRoutes(app);

const ticket = resetWorkbenchSessionForTest('folder-collab-bootstrap-ticket-0123456789');
const session = consumeWorkbenchBootstrapTicket(ticket);
assert.ok(session, '测试工作台会话应创建成功');
const cookie = buildWorkbenchSessionCookie(session!.sessionId);
const sessionHeaders = {
  cookie,
  'x-litigation-csrf-token': session!.csrfToken,
  'x-litigation-direct-user': '1',
  'x-litigation-workbench': '1'
};

let sequence = 0;
function unique(prefix: string): string {
  sequence += 1;
  return `${prefix}-${sequence}`;
}

function enterDevice(name: string): { root: string; privateRoot: string; collabRoot: string } {
  closeDb();
  const base = path.join(sandbox, name);
  const storage = path.join(base, 'storage');
  const privateRoot = path.join(base, 'private');
  const collabRoot = path.join(base, 'collab');
  for (const dir of [storage, privateRoot, collabRoot]) fs.mkdirSync(dir, { recursive: true });
  runtimeConfig.caseStorageRoot = storage;
  process.env.TEAM_TODO_DATA_ROOT = privateRoot;
  process.env.TEAM_COLLAB_DATA_ROOT = collabRoot;
  return { root: base, privateRoot, collabRoot };
}

function addCase(
  caseId: string,
  rootPath: string,
  input: { portableId?: string; caseName?: string; caseNumber?: string } = {}
): void {
  fs.mkdirSync(rootPath, { recursive: true });
  saveCaseRow({
    caseId,
    caseName: input.caseName || caseId,
    caseNumber: input.caseNumber || '（2026）合成1号',
    court: '',
    causeOfAction: '',
    stage: '一审',
    ourPosition: 'plaintiff',
    ourParties: [],
    opponentParties: [],
    thirdParties: [],
    templateKey: 'civil_first',
    autoArchiveThreshold: 0.85,
    updatedAt: ''
  }, rootPath, true);
  if (input.portableId) bindCaseIdentity(caseId, input.portableId);
}

function portableCaseId(prefix = 'case'): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

async function api(
  method: 'GET' | 'POST',
  url: string,
  body?: unknown,
  options: { headers?: Record<string, string>; skipAuth?: boolean } = {}
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {
    ...(options.skipAuth ? {} : sessionHeaders),
    ...(options.headers || {})
  };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await app.inject({
    method,
    url,
    headers,
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {})
  });
  let parsed: any = response.body;
  try { parsed = JSON.parse(response.body); } catch { /* plain text */ }
  return { status: response.statusCode, body: parsed };
}

function casePaths(caseRoot: string) {
  const base = path.join(caseRoot, '协作记录', '工作台', 'v1', 'data');
  return {
    base,
    authors: path.join(base, 'authors'),
    tasks: path.join(base, 'tasks'),
    items: path.join(base, 'tasks', 'items'),
    events: path.join(base, 'tasks', 'events')
  };
}

function listFiles(root: string): string[] {
  if (!fs.existsSync(root)) return [];
  const result: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else result.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  walk(root);
  return result.sort();
}

function mergeCopy(source: string, target: string): void {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const src = path.join(source, entry.name);
    const dst = path.join(target, entry.name);
    if (entry.isDirectory()) {
      mergeCopy(src, dst);
    } else if (entry.isFile()) {
      if (!fs.existsSync(dst)) fs.copyFileSync(src, dst);
      else assert.equal(fs.readFileSync(dst, 'utf8'), fs.readFileSync(src, 'utf8'), `复制的不可变文件不一致：${entry.name}`);
    }
  }
}

function writeLegacyConfig(config: Partial<ReturnType<typeof defaultTeamTodoConfig>>): void {
  const base = defaultTeamTodoConfig();
  writeTeamTodoConfig({ ...base, ...config });
}

after(async () => {
  await app.close();
  closeDb();
  try {
    await removeTempDir(sandbox);
  } catch {
    // 恢复可能残留的只读目录后再清理
    for (const dir of ['case-root']) {
      try { fs.chmodSync(path.join(sandbox, dir), 0o755); } catch { /* ignore */ }
    }
    await removeTempDir(sandbox);
  }
});

test('多案隔离、空查不建目录、私有映射不入共享树', async () => {
  const device = enterDevice(unique('me'));
  const me = createLawyer({ name: '张律师', isDefault: true });
  const sharedRoot = path.join(device.root, 'sync-root');
  const jiaRoot = path.join(sharedRoot, '甲案');
  const yiRoot = path.join(sharedRoot, '乙案');
  const bingRoot = path.join(sharedRoot, '丙案');
  const jiaPortable = portableCaseId();
  const yiPortable = portableCaseId();
  const bingPortable = portableCaseId();
  addCase('case-jia', jiaRoot, { portableId: jiaPortable, caseName: '甲案', caseNumber: '（2026）甲1号' });
  addCase('case-yi', yiRoot, { portableId: yiPortable, caseName: '乙案' });
  addCase('case-bing', bingRoot, { portableId: bingPortable, caseName: '丙案' });

  // 旧双根留空
  assert.equal(fs.existsSync(path.join(device.privateRoot, 'team-todos.json')), false);

  const empty = await api('GET', '/api/cases/case-jia/folder-collab');
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.equal(empty.body.degraded, false, JSON.stringify(empty.body));
  assert.deepEqual(empty.body.authors, []);
  assert.deepEqual(empty.body.todos, []);
  assert.deepEqual(empty.body.logs, []);
  assert.equal(fs.existsSync(casePaths(jiaRoot).base), false, '空查不得创建共享目录');

  const jiaLog1 = await api('POST', '/api/cases/case-jia/folder-collab/logs', {
    rootRevision: empty.body.rootRevision, authorId: me.id, operationId: randomUUID(),
    date: '2026-12-01', content: '甲案日志 L1'
  });
  assert.equal(jiaLog1.status, 200, JSON.stringify(jiaLog1.body));
  const jiaSnapAfterLog = (await api('GET', '/api/cases/case-jia/folder-collab')).body;
  const jiaTodo1 = await api('POST', '/api/cases/case-jia/folder-collab/todos', {
    rootRevision: jiaSnapAfterLog.rootRevision, authorId: me.id, operationId: randomUUID(),
    content: '甲案任务 T1', dueAt: '2026-12-31'
  });
  assert.equal(jiaTodo1.status, 200, JSON.stringify(jiaTodo1.body));

  const yiInitial = (await api('GET', '/api/cases/case-yi/folder-collab')).body;
  assert.equal((await api('POST', '/api/cases/case-yi/folder-collab/logs', {
    rootRevision: yiInitial.rootRevision, authorId: me.id, operationId: randomUUID(),
    date: '2026-12-02', content: '乙案日志 L2'
  })).status, 200);
  const yiSnap = (await api('GET', '/api/cases/case-yi/folder-collab')).body;
  assert.equal((await api('POST', '/api/cases/case-yi/folder-collab/todos', {
    rootRevision: yiSnap.rootRevision, authorId: me.id, operationId: randomUUID(), content: '乙案任务 T2'
  })).status, 200);

  const bingInitial = (await api('GET', '/api/cases/case-bing/folder-collab')).body;
  assert.equal((await api('POST', '/api/cases/case-bing/folder-collab/logs', {
    rootRevision: bingInitial.rootRevision, authorId: me.id, operationId: randomUUID(),
    date: '2026-12-03', content: '丙案日志 L3'
  })).status, 200);

  const jia = (await api('GET', '/api/cases/case-jia/folder-collab')).body;
  const yi = (await api('GET', '/api/cases/case-yi/folder-collab')).body;
  const bing = (await api('GET', '/api/cases/case-bing/folder-collab')).body;
  assert.equal(jia.logs.length, 1);
  assert.equal(jia.todos.length, 1);
  assert.equal(yi.logs.length, 1);
  assert.equal(yi.todos.length, 1);
  assert.equal(bing.logs.length, 1);
  assert.equal(bing.todos.length, 0);
  assert.equal(jia.logs[0].content, '甲案日志 L1');
  assert.equal(jia.todos[0].content, '甲案任务 T1');
  assert.equal(jia.todos[0].portableCaseId, jiaPortable);
  assert.equal('caseId' in jia.todos[0], false, '共享待办文件不落本机 caseId');
  assert.equal(jia.logs[0].memberUuid, yi.logs[0].memberUuid, '同一台账+署名跨案复用同一 memberUuid');

  // 共享树只含协议文件，私有映射与缓存不在案卷树内
  const jiaFiles = listFiles(jiaRoot);
  assert.ok(jiaFiles.every((file) => file.startsWith('协作记录/工作台/v1/data/')), JSON.stringify(jiaFiles));
  assert.ok(jiaFiles.some((file) => /authors\/[a-f0-9-]+\/workbench-member\.json$/.test(file)));
  assert.ok(jiaFiles.some((file) => /authors\/[a-f0-9-]+\/logs\/2026-12\/2026-12-01_log_.+\.md$/.test(file)));
  assert.ok(jiaFiles.some((file) => /tasks\/items\/todo_[a-f0-9-]+\.json$/.test(file)));
  assert.ok(jiaFiles.some((file) => file.endsWith('tasks/events/workbench-events.json')));
  assert.equal(jiaFiles.some((file) => /\.db$|-wal$|-shm$|folder-collab-authors\.json/.test(file)), false);
  assert.equal(bing.todos.length, 0);
  assert.equal(listFiles(bingRoot).some((file) => file.includes('/tasks/')), false);
  const mappingFile = path.join(device.privateRoot, 'folder-collab-authors.json');
  assert.equal(fs.existsSync(mappingFile), true);
  if (process.platform !== 'win32') assert.equal(fs.lstatSync(mappingFile).mode & 0o777, 0o600);
  assert.equal(listFiles(device.privateRoot).some((file) => file.startsWith('sync-root')), false);
  // 标记文件：普通 json 含 memberUuid+name，隐藏 json 只含 memberUuid
  const authorDir = path.join(casePaths(jiaRoot).authors, jia.authors[0].memberUuid);
  const normalMarker = JSON.parse(fs.readFileSync(path.join(authorDir, 'workbench-member.json'), 'utf8'));
  const hiddenMarker = JSON.parse(fs.readFileSync(path.join(authorDir, '.workbench-member.json'), 'utf8'));
  assert.deepEqual(normalMarker, { memberUuid: jia.authors[0].memberUuid, name: '张律师' });
  assert.deepEqual(hiddenMarker, { memberUuid: jia.authors[0].memberUuid });
  // 日志 Markdown 含 frontmatter 与正文
  const logFile = path.join(authorDir, 'logs', '2026-12', `2026-12-01_log_${jia.logs[0].logId}.md`);
  const logRaw = fs.readFileSync(logFile, 'utf8');
  assert.match(logRaw, /^---\n/);
  assert.match(logRaw, /portableCaseId: "case_/);
  assert.match(logRaw, /甲案日志 L1/);
});

test('复制到 A/C 设备后互见、办结、回传合并，无需入队', async () => {
  const meDevice = enterDevice(unique('me'));
  const me = createLawyer({ name: '张律师', isDefault: true });
  const sharedRoot = path.join(meDevice.root, 'sync-root');
  const jiaRoot = path.join(sharedRoot, '甲案');
  const yiRoot = path.join(sharedRoot, '乙案');
  const jiaPortable = portableCaseId();
  const yiPortable = portableCaseId();
  addCase('me-jia', jiaRoot, { portableId: jiaPortable, caseName: '甲案' });
  addCase('me-yi', yiRoot, { portableId: yiPortable, caseName: '乙案' });

  const jiaEmpty = (await api('GET', '/api/cases/me-jia/folder-collab')).body;
  assert.equal((await api('POST', '/api/cases/me-jia/folder-collab/logs', {
    rootRevision: jiaEmpty.rootRevision, authorId: me.id, operationId: randomUUID(),
    date: '2026-12-01', content: 'L1 初始日志'
  })).status, 200);
  const jiaAfterLog = (await api('GET', '/api/cases/me-jia/folder-collab')).body;
  const t1 = await api('POST', '/api/cases/me-jia/folder-collab/todos', {
    rootRevision: jiaAfterLog.rootRevision, authorId: me.id, operationId: randomUUID(), content: 'T1 初始任务'
  });
  assert.equal(t1.status, 200);
  const yiEmpty = (await api('GET', '/api/cases/me-yi/folder-collab')).body;
  assert.equal((await api('POST', '/api/cases/me-yi/folder-collab/todos', {
    rootRevision: yiEmpty.rootRevision, authorId: me.id, operationId: randomUUID(), content: 'T2 乙案任务'
  })).status, 200);
  const yiAfterTodo = (await api('GET', '/api/cases/me-yi/folder-collab')).body;
  assert.equal((await api('POST', '/api/cases/me-yi/folder-collab/logs', {
    rootRevision: yiAfterTodo.rootRevision, authorId: me.id, operationId: randomUUID(),
    date: '2026-12-02', content: 'L2 乙案日志'
  })).status, 200);

  // 复制甲给 A，乙给 C（不同路径、不同本机案 ID，同可移植 ID）
  const deviceA = enterDevice(unique('device-a'));
  const lawyerA = createLawyer({ name: '李律师', isDefault: true });
  const rootA = path.join(deviceA.root, 'a-path', '甲案拷贝');
  mergeCopy(jiaRoot, rootA);
  addCase('a-jia-local', rootA, { portableId: jiaPortable, caseName: '甲案' });

  const snapAEmpty = await api('GET', '/api/cases/a-jia-local/folder-collab');
  assert.equal(snapAEmpty.status, 200, JSON.stringify(snapAEmpty.body));
  assert.equal(snapAEmpty.body.logs.length, 1);
  assert.equal(snapAEmpty.body.logs[0].content, 'L1 初始日志');
  assert.equal(snapAEmpty.body.todos.length, 1);
  assert.equal(snapAEmpty.body.todos[0].content, 'T1 初始任务');
  assert.equal(snapAEmpty.body.todos[0].currentStatusEventId, null);
  assert.equal(snapAEmpty.body.degraded, false, JSON.stringify(snapAEmpty.body.issues));

  const todoId = snapAEmpty.body.todos[0].todoId;
  const completeEvent = await api('POST', `/api/cases/a-jia-local/folder-collab/todos/${todoId}/events`, {
    rootRevision: snapAEmpty.body.rootRevision,
    authorId: lawyerA.id,
    operationId: randomUUID(),
    type: 'completed',
    requireCurrentBase: true,
    baseStatusEventId: null
  });
  assert.equal(completeEvent.status, 200, JSON.stringify(completeEvent.body));
  assert.ok(completeEvent.body.id.startsWith('event_'));
  const snapAAfterEvent = (await api('GET', '/api/cases/a-jia-local/folder-collab')).body;
  assert.equal(snapAAfterEvent.todos[0].status, 'completed');
  assert.equal(snapAAfterEvent.todos[0].active, false);
  assert.equal(snapAAfterEvent.todos[0].events.length, 1);
  assert.equal(snapAAfterEvent.todos[0].currentStatusEventId, completeEvent.body.id);
  const logL4 = await api('POST', '/api/cases/a-jia-local/folder-collab/logs', {
    rootRevision: snapAAfterEvent.rootRevision, authorId: lawyerA.id, operationId: randomUUID(),
    date: '2026-12-04', content: 'L4 A 补充日志'
  });
  assert.equal(logL4.status, 200, JSON.stringify(logL4.body));
  assert.equal(snapAAfterEvent.authors.length, 2, '首次写任务/日志自动建署名目录');
  const authorAName = snapAAfterEvent.authors.find((author: any) => author.name === '李律师');
  assert.ok(authorAName && /^person_[a-f0-9]{32}$/.test(authorAName.personKey));

  // A 无乙
  const aBing = await api('GET', '/api/cases/a-jia-local/folder-collab');
  assert.equal(aBing.body.logs.some((log: any) => log.content.includes('L2')), false);

  // C 只有乙
  const deviceC = enterDevice(unique('device-c'));
  createLawyer({ name: '王律师', isDefault: true });
  const rootC = path.join(deviceC.root, 'c-path', '乙案拷贝');
  mergeCopy(yiRoot, rootC);
  addCase('c-yi-local', rootC, { portableId: yiPortable, caseName: '乙案' });
  const snapC = (await api('GET', '/api/cases/c-yi-local/folder-collab')).body;
  assert.equal(snapC.logs.length, 1);
  assert.equal(snapC.logs[0].content, 'L2 乙案日志');
  assert.equal(snapC.todos.length, 1);
  assert.equal(snapC.todos[0].content, 'T2 乙案任务');
  assert.equal(snapC.logs.some((log: any) => log.content.includes('L1')), false);
  assert.equal(snapC.todos.some((todo: any) => todo.content.includes('T1')), false);

  // 把甲的新增文件传回我的甲
  enterDevice(path.basename(meDevice.root));
  mergeCopy(rootA, jiaRoot);
  const meJia = (await api('GET', '/api/cases/me-jia/folder-collab')).body;
  assert.equal(meJia.logs.length, 2, JSON.stringify(meJia.logs));
  assert.equal(meJia.todos.length, 1);
  assert.equal(meJia.todos[0].status, 'completed');
  assert.equal(meJia.todos[0].events.length, 1);
  assert.equal(meJia.authors.length, 2);
  const meYi = (await api('GET', '/api/cases/me-yi/folder-collab')).body;
  assert.equal(meYi.logs.length, 1);
  assert.equal(meYi.todos.length, 1);
  assert.equal(meYi.todos[0].status, 'pending');
  assert.equal(meJia.degraded, false, JSON.stringify(meJia.issues));
});

test('同名双署名可区分、移动后旧页 409 且不重建旧根', async () => {
  const device = enterDevice(unique('me'));
  const lawyer1 = createLawyer({ name: '张律师', isDefault: true });
  const lawyer2 = createLawyer({ name: '张律师' });
  assert.notEqual(lawyer1.id, lawyer2.id);
  const root = path.join(device.root, 'sync', '甲案');
  addCase('same-name-case', root, { portableId: portableCaseId(), caseName: '甲案' });

  const initial = (await api('GET', '/api/cases/same-name-case/folder-collab')).body;
  const op1 = randomUUID();
  const op2 = randomUUID();
  assert.equal((await api('POST', '/api/cases/same-name-case/folder-collab/logs', {
    rootRevision: initial.rootRevision, authorId: lawyer1.id, operationId: op1,
    date: '2026-12-05', content: '张律师一号日志'
  })).status, 200);
  const after1 = (await api('GET', '/api/cases/same-name-case/folder-collab')).body;
  assert.equal((await api('POST', '/api/cases/same-name-case/folder-collab/logs', {
    rootRevision: after1.rootRevision, authorId: lawyer2.id, operationId: op2,
    date: '2026-12-05', content: '张律师二号日志'
  })).status, 200);
  const snap = (await api('GET', '/api/cases/same-name-case/folder-collab')).body;
  const zhangAuthors = snap.authors.filter((author: any) => author.name === '张律师');
  assert.equal(zhangAuthors.length, 2);
  assert.notEqual(zhangAuthors[0].memberUuid, zhangAuthors[1].memberUuid);
  assert.equal(new Set(zhangAuthors.map((author: any) => author.personKey)).size, 2);
  assert.equal(snap.logs.length, 2);
  assert.notEqual(snap.logs[0].memberUuid, snap.logs[1].memberUuid);

  // 先读取一次生成缓存，再移走目录：期间不可写且不重建旧根
  const oldRevision = snap.rootRevision;
  const moved = path.join(device.root, 'sync', '甲案-已移动');
  fs.renameSync(root, moved);
  const offline = await api('GET', '/api/cases/same-name-case/folder-collab');
  assert.equal(offline.status, 200);
  assert.equal(offline.body.degraded, true);
  assert.equal(offline.body.rootRevision, '');
  assert.equal(offline.body.logs.length, 2, '离线展示同一登记上次完整快照');
  assert.equal(fs.existsSync(root), false);
  const blocked = await api('POST', '/api/cases/same-name-case/folder-collab/logs', {
    rootRevision: oldRevision, authorId: lawyer1.id, operationId: randomUUID(),
    date: '2026-12-06', content: '移动期间不应写入'
  });
  assert.equal(blocked.status, 503, JSON.stringify(blocked.body));
  const blockedEmptyRevision = await api('POST', '/api/cases/same-name-case/folder-collab/logs', {
    rootRevision: offline.body.rootRevision, authorId: lawyer1.id, operationId: randomUUID(),
    date: '2026-12-06', content: '离线空版本也不应写入'
  });
  assert.equal(blockedEmptyRevision.status, 503, JSON.stringify(blockedEmptyRevision.body));
  assert.equal(fs.existsSync(root), false, '不得沿旧路径重建目录');

  // 原入口重新定位后：旧 rootRevision 返回 409，刷新后可读回甲
  updateCaseRootPath('same-name-case', moved);
  const relocated = await api('GET', '/api/cases/same-name-case/folder-collab');
  assert.equal(relocated.status, 200);
  assert.equal(relocated.body.degraded, false, JSON.stringify(relocated.body.issues));
  assert.equal(relocated.body.logs.length, 2);
  assert.notEqual(relocated.body.rootRevision, oldRevision);
  const staleWrite = await api('POST', '/api/cases/same-name-case/folder-collab/logs', {
    rootRevision: oldRevision, authorId: lawyer1.id, operationId: randomUUID(),
    date: '2026-12-06', content: '旧页面旧路径'
  });
  assert.equal(staleWrite.status, 409, JSON.stringify(staleWrite.body));
  assert.equal(fs.existsSync(root), false, '旧页写入不得沿旧路径建案');
  assert.deepEqual((await api('GET', '/api/cases/same-name-case/folder-collab')).body.logs.map((log: any) => log.content).sort(), ['张律师一号日志', '张律师二号日志']);
});

test('两端并发合并、重放幂等、改正文 409、冲突待核对与基准校验', async () => {
  const meDevice = enterDevice(unique('me'));
  const me = createLawyer({ name: '张律师', isDefault: true });
  const rootMe = path.join(meDevice.root, 'sync', '协作案');
  const portable = portableCaseId();
  addCase('me-case', rootMe, { portableId: portable, caseName: '协作案' });

  const initial = (await api('GET', '/api/cases/me-case/folder-collab')).body;
  const opTaskInitial = randomUUID();
  const initialTask = await api('POST', '/api/cases/me-case/folder-collab/todos', {
    rootRevision: initial.rootRevision, authorId: me.id, operationId: opTaskInitial, content: '初始任务'
  });
  assert.equal(initialTask.status, 200);

  // 设备 B 从相同快照复制
  const deviceB = enterDevice(unique('device-b'));
  const lawyerB = createLawyer({ name: '李律师', isDefault: true });
  const rootB = path.join(deviceB.root, 'b-sync', '协作案');
  mergeCopy(rootMe, rootB);
  addCase('b-case', rootB, { portableId: portable, caseName: '协作案' });

  const snapB0 = (await api('GET', '/api/cases/b-case/folder-collab')).body;
  const logBOp = randomUUID();
  const taskBOp = randomUUID();
  const logBReq = {
    rootRevision: snapB0.rootRevision, authorId: lawyerB.id, operationId: logBOp,
    date: '2026-12-07', content: 'B 端新日志'
  };
  const taskBReq = {
    rootRevision: snapB0.rootRevision, authorId: lawyerB.id, operationId: taskBOp, content: 'B 端新任务'
  };
  // B 端创建
  assert.equal((await api('POST', '/api/cases/b-case/folder-collab/logs', logBReq)).status, 200);
  assert.equal((await api('POST', '/api/cases/b-case/folder-collab/todos', taskBReq)).status, 200);

  // 切回我端创建（rootRevision 是我端自己的；并行前相同内容）
  enterDevice(path.basename(meDevice.root));
  const meSnapRebuild = (await api('GET', '/api/cases/me-case/folder-collab')).body;
  const logMeOp = randomUUID();
  const taskMeOp = randomUUID();
  const logMeReq = {
    rootRevision: meSnapRebuild.rootRevision, authorId: me.id, operationId: logMeOp,
    date: '2026-12-07', content: '我端新日志'
  };
  const taskMeReq = {
    rootRevision: meSnapRebuild.rootRevision, authorId: me.id, operationId: taskMeOp, content: '我端新任务'
  };
  assert.equal((await api('POST', '/api/cases/me-case/folder-collab/logs', logMeReq)).status, 200);
  assert.equal((await api('POST', '/api/cases/me-case/folder-collab/todos', taskMeReq)).status, 200);

  // 乱序传回：先把 B 新文件传给我，再把我的传回 B（两种顺序均合并）
  mergeCopy(rootB, rootMe);
  mergeCopy(rootMe, rootB);

  const meFinal = (await api('GET', '/api/cases/me-case/folder-collab')).body;
  assert.equal(meFinal.logs.length, 2, JSON.stringify(meFinal.logs));
  assert.equal(meFinal.todos.length, 3, JSON.stringify(meFinal.todos.map((todo: any) => todo.content)));
  assert.equal(meFinal.degraded, false, JSON.stringify(meFinal.issues));
  const oldTaskId = initialTask.body.id;
  assert.ok(meFinal.todos.some((todo: any) => todo.todoId === oldTaskId));

  // 重放原请求：不增加文件，复用结果
  const filesBeforeReplay = listFiles(rootMe);
  const replayLog = await api('POST', '/api/cases/me-case/folder-collab/logs', logMeReq);
  assert.equal(replayLog.status, 200, JSON.stringify(replayLog.body));
  assert.equal(replayLog.body.id, logMeOp);
  const replayTask = await api('POST', '/api/cases/me-case/folder-collab/todos', taskMeReq);
  assert.equal(replayTask.status, 200, JSON.stringify(replayTask.body));
  assert.equal(replayTask.body.id, `todo_${taskMeOp}`);
  assert.deepEqual(listFiles(rootMe), filesBeforeReplay, '重放不得增加共享文件');

  // 同 ID 改正文返回 409
  const conflictBody = await api('POST', '/api/cases/me-case/folder-collab/logs', { ...logMeReq, content: '被改写的新正文' });
  assert.equal(conflictBody.status, 409, JSON.stringify(conflictBody.body));
  const conflictTodo = await api('POST', '/api/cases/me-case/folder-collab/todos', { ...taskMeReq, content: '被改写的新任务' });
  assert.equal(conflictTodo.status, 409, JSON.stringify(conflictTodo.body));

  // 同一初始任务注入同父 completed 与 cancelled 两个协议事件 -> 待核对
  const tasksRoot = casePaths(rootMe).tasks;
  const now = new Date().toISOString();
  const operatorKey = meFinal.authors.find((author: any) => author.name === '张律师')?.personKey;
  assert.ok(operatorKey);
  appendTeamTodoEventRecord(tasksRoot, oldTaskId, {
    eventId: `event_${randomUUID()}`, type: 'completed', operator: operatorKey,
    createdAt: now, operationId: randomUUID()
  });
  appendTeamTodoEventRecord(tasksRoot, oldTaskId, {
    eventId: `event_${randomUUID()}`, type: 'cancelled', operator: operatorKey,
    createdAt: new Date(Date.now() + 1000).toISOString(), operationId: randomUUID()
  });
  const conflicted = (await api('GET', '/api/cases/me-case/folder-collab')).body;
  const conflictedTodo = conflicted.todos.find((todo: any) => todo.todoId === oldTaskId);
  assert.equal(conflictedTodo.status, 'conflict');
  assert.equal(conflictedTodo.active, false);
  assert.ok(conflicted.issues.some((issue: any) => issue.code === 'todo_state_conflict'), JSON.stringify(conflicted.issues));
  const blockedEvent = await api('POST', `/api/cases/me-case/folder-collab/todos/${oldTaskId}/events`, {
    rootRevision: conflicted.rootRevision, authorId: me.id, operationId: randomUUID(),
    type: 'reopened', requireCurrentBase: true, baseStatusEventId: null
  });
  assert.equal(blockedEvent.status, 409, JSON.stringify(blockedEvent.body));

  // 双办结（同父同效果）按原归并展示为已办而非冲突
  const newTaskOp = randomUUID();
  const newTask = await api('POST', '/api/cases/me-case/folder-collab/todos', {
    rootRevision: conflicted.rootRevision, authorId: me.id, operationId: newTaskOp, content: '双办结任务'
  });
  assert.equal(newTask.status, 200, JSON.stringify(newTask.body));
  const newTodoId = newTask.body.id;
  const currentSnap = (await api('GET', '/api/cases/me-case/folder-collab')).body;
  const completeBody = {
    rootRevision: currentSnap.rootRevision, authorId: me.id, operationId: randomUUID(),
    type: 'completed', requireCurrentBase: true, baseStatusEventId: null
  };
  const firstComplete = await api('POST', `/api/cases/me-case/folder-collab/todos/${newTodoId}/events`, completeBody);
  assert.equal(firstComplete.status, 200, JSON.stringify(firstComplete.body));
  // 回包丢失后用原请求重查：复用原事件，不因旧 base 返回 409
  const replayedEvent = await api('POST', `/api/cases/me-case/folder-collab/todos/${newTodoId}/events`, completeBody);
  assert.equal(replayedEvent.status, 200, JSON.stringify(replayedEvent.body));
  assert.equal(replayedEvent.body.id, firstComplete.body.id);
  // 过期基准
  const staleBase = await api('POST', `/api/cases/me-case/folder-collab/todos/${newTodoId}/events`, {
    ...completeBody, operationId: randomUUID()
  });
  assert.equal(staleBase.status, 409, JSON.stringify(staleBase.body));
  // 漏传 requireCurrentBase -> 426
  const missingRequire = await api('POST', `/api/cases/me-case/folder-collab/todos/${newTodoId}/events`, {
    rootRevision: currentSnap.rootRevision, authorId: me.id, operationId: randomUUID(),
    type: 'reopened', baseStatusEventId: firstComplete.body.id
  });
  assert.equal(missingRequire.status, 426, JSON.stringify(missingRequire.body));
  // 漏传 baseStatusEventId -> 409
  const missingBase = await api('POST', `/api/cases/me-case/folder-collab/todos/${newTodoId}/events`, {
    rootRevision: currentSnap.rootRevision, authorId: me.id, operationId: randomUUID(),
    type: 'reopened', requireCurrentBase: true
  });
  assert.equal(missingBase.status, 409, JSON.stringify(missingBase.body));
  // 重新打开并校验流转限制
  const afterComplete = (await api('GET', '/api/cases/me-case/folder-collab')).body;
  const completedTodo = afterComplete.todos.find((todo: any) => todo.todoId === newTodoId);
  assert.equal(completedTodo.status, 'completed');
  assert.equal(completedTodo.currentStatusEventId, firstComplete.body.id);
  const reopen = await api('POST', `/api/cases/me-case/folder-collab/todos/${newTodoId}/events`, {
    rootRevision: afterComplete.rootRevision, authorId: me.id, operationId: randomUUID(),
    type: 'reopened', requireCurrentBase: true, baseStatusEventId: firstComplete.body.id
  });
  assert.equal(reopen.status, 200, JSON.stringify(reopen.body));
  const afterReopen = (await api('GET', '/api/cases/me-case/folder-collab')).body;
  assert.equal(afterReopen.todos.find((todo: any) => todo.todoId === newTodoId).status, 'pending');
  const completeAgain = await api('POST', `/api/cases/me-case/folder-collab/todos/${newTodoId}/events`, {
    rootRevision: afterReopen.rootRevision, authorId: me.id, operationId: randomUUID(),
    type: 'completed', requireCurrentBase: true, baseStatusEventId: reopen.body.id
  });
  assert.equal(completeAgain.status, 200, JSON.stringify(completeAgain.body));
  const invalidRecomplete = await api('POST', `/api/cases/me-case/folder-collab/todos/${newTodoId}/events`, {
    rootRevision: afterReopen.rootRevision, authorId: me.id, operationId: randomUUID(),
    type: 'completed', requireCurrentBase: true, baseStatusEventId: completeAgain.body.id
  });
  assert.equal(invalidRecomplete.status, 409, JSON.stringify(invalidRecomplete.body));

  // 同父同效果双办结：直接协议注入两条 completed
  const doubleTaskOp = randomUUID();
  const doubleTask = await api('POST', '/api/cases/me-case/folder-collab/todos', {
    rootRevision: afterReopen.rootRevision, authorId: me.id, operationId: doubleTaskOp, content: '同父双办结'
  });
  assert.equal(doubleTask.status, 200, JSON.stringify(doubleTask.body));
  const doubleTodoId = doubleTask.body.id;
  const conflictIssueCountBefore = (await api('GET', '/api/cases/me-case/folder-collab')).body.issues
    .filter((issue: any) => issue.code === 'todo_state_conflict').length;
  appendTeamTodoEventRecord(tasksRoot, doubleTodoId, {
    eventId: `event_${randomUUID()}`, type: 'completed', operator: operatorKey, createdAt: now, operationId: randomUUID()
  });
  appendTeamTodoEventRecord(tasksRoot, doubleTodoId, {
    eventId: `event_${randomUUID()}`, type: 'completed', operator: operatorKey,
    createdAt: new Date(Date.now() + 500).toISOString(), operationId: randomUUID()
  });
  const doubleSnap = (await api('GET', '/api/cases/me-case/folder-collab')).body;
  const doubleTodo = doubleSnap.todos.find((todo: any) => todo.todoId === doubleTodoId);
  assert.equal(doubleTodo.status, 'completed');
  assert.equal(doubleTodo.events.length, 2);
  assert.equal(doubleSnap.issues.filter((issue: any) => issue.code === 'todo_state_conflict').length, conflictIssueCountBefore);
});

test('NFC、噪音、冲突副本、越界链接、缺事件、只读、断卷、空缓存与恢复', { skip: false }, async (t) => {
  const device = enterDevice(unique('me'));
  const lawyer = createLawyer({ name: 'Jose\u0301', isDefault: true });
  const root = path.join(device.root, 'sync', '鲁棒案');
  addCase('robust-case', root, { portableId: portableCaseId(), caseName: '鲁棒案' });

  const initial = (await api('GET', '/api/cases/robust-case/folder-collab')).body;
  assert.equal((await api('POST', '/api/cases/robust-case/folder-collab/logs', {
    rootRevision: initial.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-08', content: 'NFC 测试日志'
  })).status, 200);
  const afterLog = (await api('GET', '/api/cases/robust-case/folder-collab')).body;
  const todoCreated = await api('POST', '/api/cases/robust-case/folder-collab/todos', {
    rootRevision: afterLog.rootRevision, authorId: lawyer.id, operationId: randomUUID(), content: '鲁棒任务'
  });
  assert.equal(todoCreated.status, 200);
  const baseSnap = (await api('GET', '/api/cases/robust-case/folder-collab')).body;
  assert.equal(baseSnap.authors[0].name, 'Jos\u00e9', '署名统一 NFC');
  assert.equal(baseSnap.authors[0].name.normalize('NFC'), baseSnap.authors[0].name);
  assert.equal(baseSnap.degraded, false, JSON.stringify(baseSnap.issues));
  const paths = casePaths(root);
  const authorUuid = baseSnap.authors[0].memberUuid;
  const todoId = todoCreated.body.id;

  // 噪音文件不计数、不降级
  fs.writeFileSync(path.join(paths.authors, authorUuid, '.DS_Store'), 'noise');
  fs.writeFileSync(path.join(paths.authors, authorUuid, '~$lock.tmp'), 'noise');
  fs.writeFileSync(path.join(paths.authors, authorUuid, 'logs', 'something.partial'), 'noise');
  fs.writeFileSync(path.join(paths.items, 'tmp-write.tmp'), 'noise');
  fs.mkdirSync(path.join(paths.events, todoId), { recursive: true });
  fs.writeFileSync(path.join(paths.events, todoId, '~$event.json.partial'), 'noise');
  const noisy = (await api('GET', '/api/cases/robust-case/folder-collab')).body;
  assert.equal(noisy.logs.length, 1);
  assert.equal(noisy.todos.length, 1);
  assert.equal(noisy.degraded, false, JSON.stringify(noisy.issues));

  // 冲突副本：可见且保留，停写
  const conflictFile = path.join(paths.authors, authorUuid, 'workbench-member (冲突副本).json');
  fs.writeFileSync(conflictFile, JSON.stringify({ memberUuid: authorUuid, name: '冲突' }));
  const conflicted = await api('GET', '/api/cases/robust-case/folder-collab');
  assert.equal(conflicted.status, 200);
  assert.equal(conflicted.body.degraded, true);
  assert.ok(conflicted.body.issues.some((issue: any) => issue.code === 'conflict_copy' && issue.message.includes('冲突副本')), JSON.stringify(conflicted.body.issues));
  assert.equal(fs.existsSync(conflictFile), true, '冲突副本必须原样保留');
  const blockedWrite = await api('POST', '/api/cases/robust-case/folder-collab/logs', {
    rootRevision: conflicted.body.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-08', content: '冲突期间禁写'
  });
  assert.equal(blockedWrite.status, 503, JSON.stringify(blockedWrite.body));
  fs.unlinkSync(conflictFile);
  const recoveredConflict = (await api('GET', '/api/cases/robust-case/folder-collab')).body;
  assert.equal(recoveredConflict.degraded, false, JSON.stringify(recoveredConflict.issues));

  // 越界符号链接：拒绝，不读取外部文件
  if (canCreateSymlink()) {
    const outside = path.join(device.root, 'outside-secret.txt');
    fs.writeFileSync(outside, 'SECRET-OUTSIDE');
    const linkPath = path.join(paths.items, 'todo_00000000-0000-4000-8000-000000000000.json');
    fs.symlinkSync(outside, linkPath);
    const linked = (await api('GET', '/api/cases/robust-case/folder-collab')).body;
    assert.equal(linked.degraded, true);
    assert.ok(linked.issues.some((issue: any) => ['unsafe_path', 'invalid_item', 'conflict_copy'].includes(issue.code) || issue.message.includes('符号链接')), JSON.stringify(linked.issues));
    assert.equal(JSON.stringify(linked).includes('SECRET-OUTSIDE'), false);
    assert.equal((await api('POST', '/api/cases/robust-case/folder-collab/logs', {
      rootRevision: linked.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
      date: '2026-12-08', content: '链接期间禁写'
    })).status, 503);
    fs.unlinkSync(linkPath);
    assert.equal((await api('GET', '/api/cases/robust-case/folder-collab')).body.degraded, false);
  }

  // 缺事件目录按同步不完整处理
  const eventsDir = paths.events;
  const eventsBackup = path.join(device.root, 'events-backup');
  fs.renameSync(eventsDir, eventsBackup);
  const missingEvents = (await api('GET', '/api/cases/robust-case/folder-collab')).body;
  assert.equal(missingEvents.degraded, true);
  assert.ok(missingEvents.issues.some((issue: any) => issue.code === 'events_missing'), JSON.stringify(missingEvents.issues));
  assert.equal((await api('POST', '/api/cases/robust-case/folder-collab/todos', {
    rootRevision: missingEvents.rootRevision, authorId: lawyer.id, operationId: randomUUID(), content: '缺事件期间禁写'
  })).status, 503);
  fs.renameSync(eventsBackup, eventsDir);
  const recoveredEvents = (await api('GET', '/api/cases/robust-case/folder-collab')).body;
  assert.equal(recoveredEvents.degraded, false, JSON.stringify(recoveredEvents.issues));

  // 先办结并以 GET 缓存完整状态
  const completeReq = {
    rootRevision: recoveredEvents.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    type: 'completed', requireCurrentBase: true, baseStatusEventId: null
  };
  assert.equal((await api('POST', `/api/cases/robust-case/folder-collab/todos/${todoId}/events`, completeReq)).status, 200);
  const completedSnap = (await api('GET', '/api/cases/robust-case/folder-collab')).body;
  assert.equal(completedSnap.todos[0].status, 'completed');

  // 删除事件文件模拟同步缺失：已办不回跳
  const todoEventsDir = path.join(eventsDir, todoId);
  const eventFiles = fs.readdirSync(todoEventsDir);
  assert.ok(eventFiles.length >= 1);
  const eventBackupDir = path.join(device.root, 'event-backup');
  fs.mkdirSync(eventBackupDir, { recursive: true });
  for (const file of eventFiles) fs.renameSync(path.join(todoEventsDir, file), path.join(eventBackupDir, file));
  const regressed = (await api('GET', '/api/cases/robust-case/folder-collab')).body;
  assert.equal(regressed.degraded, true);
  assert.ok(regressed.issues.some((issue: any) => issue.code === 'todo_history_mismatch'), JSON.stringify(regressed.issues));
  assert.equal(regressed.todos[0].status, 'completed', '已办状态不得因同步缺失回跳');
  assert.equal((await api('POST', '/api/cases/robust-case/folder-collab/logs', {
    rootRevision: regressed.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-09', content: '历史缺失期间禁写'
  })).status, 503);
  for (const file of fs.readdirSync(eventBackupDir)) fs.renameSync(path.join(eventBackupDir, file), path.join(todoEventsDir, file));
  const recoveredHistory = (await api('GET', '/api/cases/robust-case/folder-collab')).body;
  assert.equal(recoveredHistory.degraded, false, JSON.stringify(recoveredHistory.issues));
  assert.equal(recoveredHistory.todos[0].status, 'completed');

  // 只读目录：GET 降级只读，POST 503；恢复后可写
  if (process.platform !== 'win32') {
    fs.chmodSync(root, 0o555);
    try {
      const readonly = await api('GET', '/api/cases/robust-case/folder-collab');
      assert.equal(readonly.status, 200);
      assert.equal(readonly.body.degraded, true);
      assert.ok(readonly.body.issues.some((issue: any) => issue.code === 'root_read_only'), JSON.stringify(readonly.body.issues));
      assert.equal(readonly.body.todos[0].status, 'completed');
      const blockedReadonly = await api('POST', '/api/cases/robust-case/folder-collab/logs', {
        rootRevision: readonly.body.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
        date: '2026-12-09', content: '只读期间禁写'
      });
      assert.equal(blockedReadonly.status, 503, JSON.stringify(blockedReadonly.body));
    } finally {
      fs.chmodSync(root, 0o755);
    }
    assert.equal((await api('GET', '/api/cases/robust-case/folder-collab')).body.degraded, false);
  }

  // 断卷：离线展示同一登记缓存，rootRevision 置空；删缓存后明确暂不可读；恢复后重建一致
  const movedAway = `${root}-moved-away`;
  fs.renameSync(root, movedAway);
  const offlineCached = (await api('GET', '/api/cases/robust-case/folder-collab')).body;
  assert.equal(offlineCached.degraded, true);
  assert.equal(offlineCached.rootRevision, '');
  assert.equal(offlineCached.logs.length, 1);
  assert.equal(offlineCached.todos.length, 1);
  assert.equal(offlineCached.todos[0].status, 'completed');
  // 删除全部私有缓存与映射后离线重读：无缓存明确暂不可读
  for (const file of fs.readdirSync(device.privateRoot)) {
    if (file.startsWith('folder-collab-') && file.endsWith('.json') && !file.includes('authors')) {
      fs.unlinkSync(path.join(device.privateRoot, file));
    }
  }
  const offlineEmptyCache = (await api('GET', '/api/cases/robust-case/folder-collab')).body;
  assert.equal(offlineEmptyCache.degraded, true);
  assert.equal(offlineEmptyCache.rootRevision, '');
  assert.ok(offlineEmptyCache.issues.some((issue: any) => issue.code === 'snapshot_unavailable'), JSON.stringify(offlineEmptyCache.issues));
  assert.deepEqual(offlineEmptyCache.logs, []);
  // 恢复案卷后可从共享文件重建，结果一致
  fs.renameSync(movedAway, root);
  const rebuilt = (await api('GET', '/api/cases/robust-case/folder-collab')).body;
  assert.equal(rebuilt.degraded, false, JSON.stringify(rebuilt.issues));
  assert.equal(rebuilt.logs.length, 1);
  assert.equal(rebuilt.todos.length, 1);
  assert.equal(rebuilt.todos[0].status, 'completed');
  assert.equal(rebuilt.todos[0].events.length, 1);
  assert.equal(rebuilt.authors[0].name, 'Jos\u00e9');
  void t;
});

test('身份证据、旧配置混用、会话/本机模式/V2 接管与白名单校验', async () => {
  const device = enterDevice(unique('me'));
  const lawyer = createLawyer({ name: '张律师', isDefault: true });
  const root = path.join(device.root, 'sync', '校验案');
  const portable = portableCaseId();
  addCase('guard-case', root, { portableId: portable, caseName: '校验案' });
  const initial = (await api('GET', '/api/cases/guard-case/folder-collab')).body;
  assert.equal(initial.degraded, false, JSON.stringify(initial.issues));

  // 会话异常 403（缺 Cookie/CSRF 即使带静态头也拒绝）
  const noSession = await api('GET', '/api/cases/guard-case/folder-collab', undefined, { skipAuth: true, headers: { 'x-litigation-workbench': '1' } });
  assert.equal(noSession.status, 403, JSON.stringify(noSession.body));
  const wrongCsrf = await api('GET', '/api/cases/guard-case/folder-collab', undefined, { headers: { 'x-litigation-csrf-token': 'wrong-token-01234567890123456789' } });
  assert.equal(wrongCsrf.status, 403, JSON.stringify(wrongCsrf.body));
  // 写入必须 X-Litigation-Direct-User: 1
  const noDirect = await api('POST', '/api/cases/guard-case/folder-collab/logs', {
    rootRevision: initial.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-10', content: '缺直连头'
  }, { headers: { 'x-litigation-direct-user': '0' } });
  assert.equal(noDirect.status, 403, JSON.stringify(noDirect.body));
  // 白名单字段：未知字段 400
  const extraField = await api('POST', '/api/cases/guard-case/folder-collab/logs', {
    rootRevision: initial.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-10', content: '多余字段', caseId: 'local-case'
  });
  assert.equal(extraField.status, 400, JSON.stringify(extraField.body));
  // 参数错误 400：非法日期 / 空正文 / 超长正文 / 本机路径 / 非 UUID operationId
  const base = { rootRevision: initial.rootRevision, authorId: lawyer.id, operationId: randomUUID(), date: '2026-12-10', content: '有效内容' };
  assert.equal((await api('POST', '/api/cases/guard-case/folder-collab/logs', { ...base, date: '2026-02-30' })).status, 400);
  assert.equal((await api('POST', '/api/cases/guard-case/folder-collab/logs', { ...base, content: '   ' })).status, 400);
  assert.equal((await api('POST', '/api/cases/guard-case/folder-collab/logs', { ...base, content: 'x'.repeat(20001) })).status, 400);
  assert.equal((await api('POST', '/api/cases/guard-case/folder-collab/logs', { ...base, content: '见 /Users/someone/secret.pdf' })).status, 400);
  assert.equal((await api('POST', '/api/cases/guard-case/folder-collab/logs', { ...base, operationId: 'not-a-uuid' })).status, 400);
  const unknownAssignee = await api('POST', '/api/cases/guard-case/folder-collab/todos', {
    rootRevision: initial.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    content: '未知负责人', assigneePersonKey: `person_${'0'.repeat(32)}`
  });
  assert.equal(unknownAssignee.status, 400, JSON.stringify(unknownAssignee.body));
  // 未登记案件 404
  assert.equal((await api('GET', '/api/cases/missing-case/folder-collab')).status, 404);
  // 无可用可移植 ID 时可读但写 409
  const noIdRoot = path.join(device.root, 'sync', '无标识案');
  addCase('no-id-case', noIdRoot, { caseName: '无标识案' });
  const noIdSnap = await api('GET', '/api/cases/no-id-case/folder-collab');
  assert.equal(noIdSnap.status, 200);
  assert.ok(noIdSnap.body.issues.some((issue: any) => issue.code === 'portable_id_missing'));
  const noIdWrite = await api('POST', '/api/cases/no-id-case/folder-collab/logs', {
    rootRevision: noIdSnap.body.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-10', content: '无标识写入'
  });
  assert.equal(noIdWrite.status, 409, JSON.stringify(noIdWrite.body));

  // 身份证据矛盾：本机绑定与磁盘标记不一致 -> 停写 409
  const conflictRoot = path.join(device.root, 'sync', '证据矛盾案');
  const conflictPortable = portableCaseId();
  addCase('identity-conflict-case', conflictRoot, { portableId: conflictPortable, caseName: '证据矛盾案' });
  ensureCaseIdentityMarker(conflictRoot, { portableCaseId: portableCaseId() });
  const conflictSnap = await api('GET', '/api/cases/identity-conflict-case/folder-collab');
  assert.equal(conflictSnap.status, 200);
  assert.equal(conflictSnap.body.degraded, true);
  assert.ok(conflictSnap.body.issues.some((issue: any) => issue.code === 'identity_conflict'), JSON.stringify(conflictSnap.body.issues));
  const conflictWrite = await api('POST', '/api/cases/identity-conflict-case/folder-collab/logs', {
    rootRevision: conflictSnap.body.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-10', content: '证据矛盾写入'
  });
  assert.equal(conflictWrite.status, 409, JSON.stringify(conflictWrite.body));
  // 标识冲突副本同样停写
  const markerCopy = path.join(conflictRoot, '_案件标识 (冲突副本).md');
  fs.writeFileSync(markerCopy, 'conflict');
  const copySnap = (await api('GET', '/api/cases/identity-conflict-case/folder-collab')).body;
  assert.ok(copySnap.issues.some((issue: any) => issue.code === 'identity_conflict_copy'), JSON.stringify(copySnap.issues));
  fs.unlinkSync(markerCopy);

  // 旧配置混用：todoRoot 指向 B/tasks -> 冲突停写
  const mixedRoot = path.join(device.root, 'sync', '混用案');
  addCase('mixed-case', mixedRoot, { portableId: portableCaseId(), caseName: '混用案' });
  writeLegacyConfig({
    todoRoot: path.join(casePaths(mixedRoot).tasks),
    workLogRoot: path.join(device.root, 'old-worklog')
  });
  const mixedSnap = await api('GET', '/api/cases/mixed-case/folder-collab');
  assert.equal(mixedSnap.status, 200);
  assert.ok(mixedSnap.body.issues.some((issue: any) => issue.code === 'legacy_config_conflict'), JSON.stringify(mixedSnap.body.issues));
  const mixedWrite = await api('POST', '/api/cases/mixed-case/folder-collab/logs', {
    rootRevision: mixedSnap.body.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-10', content: '混用写入'
  });
  assert.equal(mixedWrite.status, 409, JSON.stringify(mixedWrite.body));
  // 共用父目录不算冲突
  writeLegacyConfig({ todoRoot: path.join(device.root, 'old-todos'), workLogRoot: path.join(device.root, 'old-worklog') });
  assert.equal((await api('GET', '/api/cases/mixed-case/folder-collab')).body.issues.some((issue: any) => issue.code === 'legacy_config_conflict'), false);
  // memberFolders 指向 B/authors/<uuid> 冲突
  const authorUuid = portableCaseId('x').replace(/_/g, '').slice(0, 8) + '-' + randomUUID().slice(9);
  writeLegacyConfig({ memberFolders: [path.join(casePaths(mixedRoot).authors, authorUuid)] });
  assert.ok((await api('GET', '/api/cases/mixed-case/folder-collab')).body.issues.some((issue: any) => issue.code === 'legacy_config_conflict'));
  // 清理旧配置
  fs.unlinkSync(path.join(device.privateRoot, 'team-todos.json'));

  // 本机模式限制：remote 返回 426
  process.env.COLLAB_MODE = 'remote';
  try {
    const remoteGet = await api('GET', '/api/cases/guard-case/folder-collab');
    assert.equal(remoteGet.status, 426, JSON.stringify(remoteGet.body));
    const remotePost = await api('POST', '/api/cases/guard-case/folder-collab/logs', {
      rootRevision: initial.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
      date: '2026-12-10', content: '远程拒写'
    });
    assert.equal(remotePost.status, 426, JSON.stringify(remotePost.body));
  } finally {
    delete process.env.COLLAB_MODE;
  }

  // V2 接管：返回 426
  const db = getDb();
  db.exec(`CREATE TABLE IF NOT EXISTS case_log_authority_v2 (
    profile_id TEXT NOT NULL, portable_case_id TEXT NOT NULL, authority TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY(profile_id, portable_case_id)
  )`);
  db.prepare('INSERT OR REPLACE INTO case_log_authority_v2(profile_id, portable_case_id, authority, updated_at) VALUES(?,?,?,?)')
    .run('test-profile', portable, 'personal_sync', new Date().toISOString());
  const v2Get = await api('GET', '/api/cases/guard-case/folder-collab');
  assert.equal(v2Get.status, 426, JSON.stringify(v2Get.body));
  const v2Post = await api('POST', '/api/cases/guard-case/folder-collab/todos', {
    rootRevision: initial.rootRevision, authorId: lawyer.id, operationId: randomUUID(), content: 'V2 接管写'
  });
  assert.equal(v2Post.status, 426, JSON.stringify(v2Post.body));
});

test('旧全局目录与本案文件夹各写一处，旧接口/操作人/排除与数据库记录保持原样', async () => {
  const device = enterDevice(unique('me'));
  const lawyer = createLawyer({ name: '张律师', isDefault: true });
  const sharedRoot = path.join(device.root, 'sync', '另案');
  const caseRoot = path.join(device.root, 'sync', '旧模式案');
  addCase('legacy-case', caseRoot, { portableId: portableCaseId(), caseName: '旧模式案' });
  const oldTodoRoot = path.join(device.root, 'old-team', 'todos');
  const oldLogRoot = path.join(device.root, 'old-team', 'logs');
  fs.mkdirSync(path.join(oldLogRoot, '张律师'), { recursive: true });
  fs.mkdirSync(oldTodoRoot, { recursive: true });
  await updateTeamTodoConfig({ workLogRoot: oldLogRoot, todoRoot: oldTodoRoot });
  const oldConfig = (await import('../teamTodoService.js')).getTeamTodoConfig;
  const config = await oldConfig();
  const operator = config.members.find((member: any) => member.name === '张律师');
  assert.ok(operator);
  await updateTeamTodoConfig({ currentOperatorPersonKey: operator.personKey, excludedMemberFolders: ['模板'] });

  const oldTodo = await createTeamTodo({
    content: '旧全局任务', recordedByPersonKey: operator.personKey, operationId: randomUUID(), source: 'workbench'
  });
  assert.ok(oldTodo.todoId.startsWith('todo_'));
  const oldOverview = await getTeamTodoOverview();
  assert.equal(oldOverview.activeItems.length, 1);
  assert.equal(oldOverview.activeItems[0].content, '旧全局任务');
  assert.equal(oldOverview.currentOperator?.personKey, operator.personKey);
  assert.deepEqual((await oldConfig()).excludedMemberFolders, ['模板']);

  const snapInitial = (await api('GET', '/api/cases/legacy-case/folder-collab')).body;
  const newTodoOp = randomUUID();
  const newTodo = await api('POST', '/api/cases/legacy-case/folder-collab/todos', {
    rootRevision: snapInitial.rootRevision, authorId: lawyer.id, operationId: newTodoOp, content: '文件夹任务'
  });
  assert.equal(newTodo.status, 200, JSON.stringify(newTodo.body));
  const newSnap = (await api('GET', '/api/cases/legacy-case/folder-collab')).body;
  assert.equal(newSnap.todos.length, 1);
  assert.equal(newSnap.todos[0].content, '文件夹任务');
  assert.equal((await api('POST', '/api/cases/legacy-case/folder-collab/logs', {
    rootRevision: newSnap.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-11', content: '文件夹日志'
  })).status, 200);

  // 新旧目录互不串写
  assert.equal(fs.existsSync(path.join(oldTodoRoot, 'items', `${newTodo.body.id}.json`)), false);
  assert.equal(fs.existsSync(path.join(casePaths(caseRoot).items, `${oldTodo.todoId}.json`)), false);
  assert.equal((await api('GET', '/api/team-todos')).status, 200);
  assert.equal((await api('GET', '/api/team-todos/config')).status, 200);
  const oldAfter = await getTeamTodoOverview();
  assert.equal(oldAfter.activeItems.length, 1);
  assert.equal(oldAfter.activeItems[0].content, '旧全局任务');
  assert.equal(oldAfter.currentOperator?.personKey, operator.personKey);
  const folderTreeFiles = listFiles(casePaths(caseRoot).base);
  assert.equal(folderTreeFiles.some((file) => file.includes('旧全局任务')), false);

  // 不进 case_logs / documents（未写入业务库）
  const db = getDb();
  const logsCount = (db.prepare('SELECT COUNT(*) AS c FROM case_logs WHERE case_id=?').get('legacy-case') as { c: number }).c;
  const docsCount = (db.prepare('SELECT COUNT(*) AS c FROM documents WHERE case_id=?').get('legacy-case') as { c: number }).c;
  assert.equal(logsCount, 0);
  assert.equal(docsCount, 0);
  // 新旧日志文件互不混入
  assert.equal(fs.existsSync(path.join(oldLogRoot, '张律师', 'logs')), false);
});

test('共享文件夹带本机 caseId 不送入归并/不创建绑定；子目录只读降级可恢复', async () => {
  const device = enterDevice(unique('me'));
  const lawyer = createLawyer({ name: '张律师', isDefault: true });
  const root = path.join(device.root, 'sync', '外来源案');
  addCase('foreign-case', root, { portableId: portableCaseId(), caseName: '外来源案' });
  addCase('other-local', path.join(device.root, 'other-root'), { caseName: '另一个本机案' });
  // 另一个本机案故意没有可移植绑定
  const db = getDb();
  assert.equal(db.prepare('SELECT 1 FROM case_identity_bindings WHERE local_case_id=?').get('other-local'), undefined);

  const paths = casePaths(root);
  fs.mkdirSync(path.join(paths.tasks, 'items'), { recursive: true });
  fs.mkdirSync(path.join(paths.tasks, 'events'), { recursive: true });
  fs.writeFileSync(path.join(paths.tasks, 'events', 'workbench-events.json'), JSON.stringify({ schemaVersion: 1 }));
  const opId = randomUUID();
  const todoId = `todo_${opId}`;
  const createdAt = '2026-12-12T00:00:00.000Z';
  fs.writeFileSync(path.join(paths.tasks, 'items', `${todoId}.json`), JSON.stringify({
    schemaVersion: 1,
    todoId,
    content: '夹带 caseId 的任务',
    recordedBy: `person_${'a'.repeat(32)}`,
    assignee: `person_${'a'.repeat(32)}`,
    status: 'pending',
    active: true,
    createdAt,
    events: [],
    caseId: 'other-local',
    source: 'workbench',
    operationId: opId
  }));

  const snap = await api('GET', '/api/cases/foreign-case/folder-collab');
  assert.equal(snap.status, 200, JSON.stringify(snap.body));
  assert.equal(snap.body.degraded, true);
  assert.ok(snap.body.issues.some((issue: any) => issue.code === 'local_case_id_forbidden'), JSON.stringify(snap.body.issues));
  assert.equal(snap.body.todos.length, 1);
  assert.equal('caseId' in snap.body.todos[0], false, '不把共享文件里的本机 caseId 带入归并结果');
  assert.equal(
    db.prepare('SELECT 1 FROM case_identity_bindings WHERE local_case_id=?').get('other-local'),
    undefined,
    '不得为共享文件里的 caseId 补建绑定'
  );
  assert.equal(JSON.stringify(snap.body).includes(device.root), false, '响应不得包含本机绝对路径');

  // 子目录只读：GET 降级标 tasks_read_only / authors_read_only，POST 503，恢复后可写
  const cleanRoot = path.join(device.root, 'sync', '只读子目录案');
  addCase('readonly-subcase', cleanRoot, { portableId: portableCaseId(), caseName: '只读子目录案' });
  const empty = (await api('GET', '/api/cases/readonly-subcase/folder-collab')).body;
  assert.equal((await api('POST', '/api/cases/readonly-subcase/folder-collab/todos', {
    rootRevision: empty.rootRevision, authorId: lawyer.id, operationId: randomUUID(), content: '初始任务'
  })).status, 200);
  const beforeReadonly = (await api('GET', '/api/cases/readonly-subcase/folder-collab')).body;
  const cleanPaths = casePaths(cleanRoot);
  if (process.platform !== 'win32') {
    fs.chmodSync(cleanPaths.tasks, 0o555);
    try {
      const deg = await api('GET', '/api/cases/readonly-subcase/folder-collab');
      assert.equal(deg.status, 200);
      assert.equal(deg.body.degraded, true);
      assert.ok(deg.body.issues.some((issue: any) => issue.code === 'tasks_read_only'), JSON.stringify(deg.body.issues));
      const blocked = await api('POST', '/api/cases/readonly-subcase/folder-collab/logs', {
        rootRevision: deg.body.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
        date: '2026-12-12', content: '待办只读期间禁写'
      });
      assert.equal(blocked.status, 503, JSON.stringify(blocked.body));
    } finally {
      fs.chmodSync(cleanPaths.tasks, 0o755);
    }
    fs.chmodSync(cleanPaths.authors, 0o555);
    try {
      const degAuthors = (await api('GET', '/api/cases/readonly-subcase/folder-collab')).body;
      assert.equal(degAuthors.degraded, true);
      assert.ok(degAuthors.issues.some((issue: any) => issue.code === 'authors_read_only'), JSON.stringify(degAuthors.issues));
    } finally {
      fs.chmodSync(cleanPaths.authors, 0o755);
    }
    assert.equal((await api('GET', '/api/cases/readonly-subcase/folder-collab')).body.degraded, false);
  }
  void beforeReadonly;
});

async function rejectsStatus(promise: Promise<unknown>, statusCode: number): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal((error as { statusCode?: number }).statusCode, statusCode);
    return true;
  });
}

test('P1-1 案根父目录符号链接拒绝读写；身份冲突停止读取协作内容', async () => {
  const device = enterDevice(unique('me'));
  const lawyer = createLawyer({ name: '张律师', isDefault: true });
  if (canCreateSymlink()) {
    const realParent = path.join(device.root, 'real-parent');
    const realRoot = path.join(realParent, '案卷');
    fs.mkdirSync(realRoot, { recursive: true });
    const linkParent = path.join(device.root, 'link-parent');
    fs.symlinkSync(realParent, linkParent, 'dir');
    const linkedRoot = path.join(linkParent, '案卷');
    addCase('symlink-parent-case', linkedRoot, { portableId: portableCaseId(), caseName: '链接父目录案' });
    const paths = casePaths(realRoot);
    fs.mkdirSync(path.join(paths.tasks, 'items'), { recursive: true });
    fs.mkdirSync(path.join(paths.tasks, 'events'), { recursive: true });
    fs.writeFileSync(path.join(paths.tasks, 'events', 'workbench-events.json'), JSON.stringify({ schemaVersion: 1 }));
    const op = randomUUID();
    fs.writeFileSync(path.join(paths.tasks, 'items', `todo_${op}.json`), JSON.stringify({
      schemaVersion: 1, todoId: `todo_${op}`, content: '不应通过符号链接读取',
      recordedBy: `person_${'a'.repeat(32)}`, assignee: `person_${'a'.repeat(32)}`,
      status: 'pending', active: true, createdAt: '2026-12-12T00:00:00.000Z', events: [],
      portableCaseId: 'case_abcdef0123456789', source: 'workbench', operationId: op
    }));
    const beforeFiles = listFiles(realRoot);
    const snap = await api('GET', '/api/cases/symlink-parent-case/folder-collab');
    assert.equal(snap.status, 200);
    assert.equal(snap.body.degraded, true);
    assert.equal(snap.body.rootRevision, '');
    assert.ok(snap.body.issues.some((issue: any) => issue.code === 'unsafe_root'), JSON.stringify(snap.body.issues));
    assert.deepEqual(snap.body.todos, [], '不得读取符号链接父目录下的共享记录');
    assert.deepEqual(snap.body.authors, []);
    const blocked = await api('POST', '/api/cases/symlink-parent-case/folder-collab/logs', {
      rootRevision: '', authorId: lawyer.id, operationId: randomUUID(),
      date: '2026-12-12', content: '链接父目录写入'
    });
    assert.equal(blocked.status, 503, JSON.stringify(blocked.body));
    assert.deepEqual(listFiles(realRoot), beforeFiles, '不得写入符号链接指向目录');
  }

  // 身份证据冲突：已有有效记录与缓存，也必须停止读取并返回空快照。
  const root = path.join(device.root, 'sync', '双重身份案');
  addCase('identity-stop-read', root, { portableId: portableCaseId(), caseName: '双重身份案' });
  const initial = (await api('GET', '/api/cases/identity-stop-read/folder-collab')).body;
  assert.equal((await api('POST', '/api/cases/identity-stop-read/folder-collab/logs', {
    rootRevision: initial.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-12', content: '身份冲突前日志'
  })).status, 200);
  const afterLog = (await api('GET', '/api/cases/identity-stop-read/folder-collab')).body;
  assert.equal(afterLog.logs.length, 1);
  assert.equal((await api('POST', '/api/cases/identity-stop-read/folder-collab/todos', {
    rootRevision: afterLog.rootRevision, authorId: lawyer.id, operationId: randomUUID(), content: '身份冲突前任务'
  })).status, 200);
  const cached = (await api('GET', '/api/cases/identity-stop-read/folder-collab')).body;
  assert.equal(cached.logs.length, 1);
  assert.equal(cached.todos.length, 1);
  ensureCaseIdentityMarker(root, { portableCaseId: portableCaseId() });
  const conflicted = await api('GET', '/api/cases/identity-stop-read/folder-collab');
  assert.equal(conflicted.status, 200);
  assert.equal(conflicted.body.degraded, true);
  assert.ok(conflicted.body.issues.some((issue: any) => issue.code === 'identity_conflict'), JSON.stringify(conflicted.body.issues));
  assert.deepEqual(conflicted.body.authors, [], '身份冲突时停止读取署名');
  assert.deepEqual(conflicted.body.todos, [], '身份冲突时停止读取任务');
  assert.deepEqual(conflicted.body.logs, [], '身份冲突时停止读取日志且不回放缓存');
  const blockedConflict = await api('POST', '/api/cases/identity-stop-read/folder-collab/logs', {
    rootRevision: cached.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-12', content: '身份冲突写入'
  });
  assert.equal(blockedConflict.status, 409, JSON.stringify(blockedConflict.body));
});

test('P1-3 仅有磁盘可移植 ID 且无本机绑定时仍按 portableCaseId 拒绝 V2 接管', async () => {
  const device = enterDevice(unique('me'));
  const lawyer = createLawyer({ name: '张律师', isDefault: true });
  const root = path.join(device.root, 'sync', '磁盘身份案');
  addCase('disk-only-v2-case', root, { caseName: '磁盘身份案' });
  const diskPortable = portableCaseId('case');
  ensureCaseIdentityMarker(root, { portableCaseId: diskPortable });
  const db = getDb();
  db.exec(`CREATE TABLE IF NOT EXISTS case_log_authority_v2 (
    profile_id TEXT NOT NULL, portable_case_id TEXT NOT NULL, authority TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY(profile_id, portable_case_id)
  )`);
  db.prepare('INSERT OR REPLACE INTO case_log_authority_v2(profile_id, portable_case_id, authority, updated_at) VALUES(?,?,?,?)')
    .run('disk-only-profile', diskPortable, 'personal_sync', new Date().toISOString());
  const get = await api('GET', '/api/cases/disk-only-v2-case/folder-collab');
  assert.equal(get.status, 426, JSON.stringify(get.body));
  const post = await api('POST', '/api/cases/disk-only-v2-case/folder-collab/logs', {
    rootRevision: 'a'.repeat(64), authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-12', content: 'V2 磁盘身份写入'
  });
  assert.equal(post.status, 426, JSON.stringify(post.body));
});

test('P1-4 旧配置保存与旧实际读写均拒绝协议目录混用', async () => {
  const device = enterDevice(unique('me'));
  createLawyer({ name: '张律师', isDefault: true });
  const root = path.join(device.root, 'sync', '混用双向案');
  addCase('mix-old-case', root, { portableId: portableCaseId(), caseName: '混用双向案' });
  const paths = casePaths(root);

  await rejectsStatus(updateTeamTodoConfig({ todoRoot: paths.tasks }), 400);
  await rejectsStatus(updateTeamTodoConfig({ workLogRoot: paths.authors }), 400);
  await rejectsStatus(updateTeamTodoConfig({ memberFolders: [path.join(paths.authors, randomUUID())] }), 400);
  assert.equal(fs.existsSync(path.join(device.privateRoot, 'team-todos.json')), false, '被拒绝的旧配置不得落盘');

  writeLegacyConfig({ todoRoot: paths.tasks, workLogRoot: '' });
  await rejectsStatus(getTeamTodoOverview(), 400);
  await rejectsStatus(createTeamTodo({
    content: '旧任务不得写入协议目录', recordedByPersonKey: `person_${'a'.repeat(32)}`,
    operationId: randomUUID(), source: 'workbench'
  }), 400);
  const oldGet = await api('GET', '/api/team-todos');
  assert.equal(oldGet.status, 400, JSON.stringify(oldGet.body));
  const oldPost = await api('POST', '/api/team-todos', {
    content: '旧接口任务', recordedByPersonKey: `person_${'a'.repeat(32)}`,
    operationId: randomUUID(), source: 'workbench'
  });
  assert.equal(oldPost.status, 400, JSON.stringify(oldPost.body));
  const clearedTodo = await updateTeamTodoConfig({ todoRoot: '' });
  assert.equal(clearedTodo.todoRoot, '');

  writeLegacyConfig({ todoRoot: '', workLogRoot: paths.authors });
  await rejectsStatus(getTeamTodoOverview(), 400);
  const clearedWorkLog = await updateTeamTodoConfig({ workLogRoot: '' });
  assert.equal(clearedWorkLog.workLogRoot, '');
  fs.unlinkSync(path.join(device.privateRoot, 'team-todos.json'));
});

test('P1-5 绝对路径检测覆盖中文引号/逗号等标点边界并拒绝写入', async () => {
  const shouldFlag = [
    '他说“/Users/demo/证据.pdf”',
    '参见，/Volumes/external 4t/案卷/材料.pdf',
    '参考‘/private/tmp/secret.txt’',
    '路径：/etc/passwd',
    '【/Users/demo/a/b】',
    '「/Users/demo/a/b」',
    '；/Volumes/a/b',
    '、/Users/a/b'
  ];
  for (const sample of shouldFlag) {
    assert.equal(localPath.test(sample), true, `应识别本机路径：${sample}`);
  }
  const shouldAllow = [
    '证据/合同扫描件.pdf',
    '第一章/第二节',
    'https://example.com/Users/a/b',
    '普通说明里的/不是绝对路径'
  ];
  for (const sample of shouldAllow) {
    assert.equal(localPath.test(sample), false, `不应误报：${sample}`);
  }

  const device = enterDevice(unique('me'));
  const lawyer = createLawyer({ name: '张律师', isDefault: true });
  const root = path.join(device.root, 'sync', '中文标点案');
  addCase('punctuation-case', root, { portableId: portableCaseId(), caseName: '中文标点案' });
  const initial = (await api('GET', '/api/cases/punctuation-case/folder-collab')).body;
  const logBlocked = await api('POST', '/api/cases/punctuation-case/folder-collab/logs', {
    rootRevision: initial.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-12', content: '请核对“/Users/demo/案卷.pdf”'
  });
  assert.equal(logBlocked.status, 400, JSON.stringify(logBlocked.body));
  const taskBlocked = await api('POST', '/api/cases/punctuation-case/folder-collab/todos', {
    rootRevision: initial.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    content: '材料位于，/Volumes/external 4t/案卷'
  });
  assert.equal(taskBlocked.status, 400, JSON.stringify(taskBlocked.body));
  const valid = await api('POST', '/api/cases/punctuation-case/folder-collab/logs', {
    rootRevision: initial.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-12', content: '引用证据/合同扫描件.pdf 的相对路径'
  });
  assert.equal(valid.status, 200, JSON.stringify(valid.body));
});

test('P1-6 NFD 目录保留原生路径发布，不被 NFC 重写', async () => {
  const guardSource = fs.readFileSync(new URL('../nutstoreGuard.ts', import.meta.url), 'utf8');
  assert.match(guardSource, /const resolved = path\.resolve\(targetPath\);/);
  assert.doesNotMatch(guardSource, /const resolved = normalizeSyncPathNFC\(targetPath\);/);

  const device = enterDevice(unique('me'));
  const lawyer = createLawyer({ name: '张律师', isDefault: true });
  const publishParent = path.join(device.root, 'nfc-publish');
  fs.mkdirSync(publishParent, { recursive: true });
  const nfdName = 'Cafe\u0301';
  const nfdDir = path.join(publishParent, nfdName);
  fs.mkdirSync(nfdDir);
  const target = path.join(nfdDir, 'native.txt');
  atomicPublishImmutableFile(target, 'native-path');
  assert.equal(fs.readFileSync(target, 'utf8'), 'native-path');
  const entries = fs.readdirSync(publishParent);
  assert.equal(entries.length, 1, '不得在 NFD 目录旁额外创建 NFC 兄弟目录');
  assert.equal(entries[0].normalize('NFC'), nfdName.normalize('NFC'));

  const nfdParent = path.join(device.root, 'parent-Cafe\u0301');
  fs.mkdirSync(nfdParent, { recursive: true });
  const root = path.join(nfdParent, '甲案');
  addCase('nfd-root-case', root, { portableId: portableCaseId(), caseName: 'NFD 案根' });
  const initial = (await api('GET', '/api/cases/nfd-root-case/folder-collab')).body;
  assert.equal(initial.degraded, false, JSON.stringify(initial.issues));
  const log = await api('POST', '/api/cases/nfd-root-case/folder-collab/logs', {
    rootRevision: initial.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-12', content: 'NFD 路径日志'
  });
  assert.equal(log.status, 200, JSON.stringify(log.body));
  const after = (await api('GET', '/api/cases/nfd-root-case/folder-collab')).body;
  assert.equal(after.logs.length, 1);
  assert.ok(fs.existsSync(path.join(casePaths(root).authors, after.authors[0].memberUuid, 'logs', '2026-12', `2026-12-12_log_${log.body.id}.md`)));
  assert.equal(fs.readdirSync(device.root).filter((name) => name.normalize('NFC') === nfdParent.split(path.sep).pop()!.normalize('NFC')).length, 1);
});

test('P1-7 同 UUID 署名姓名被改写时核对首次快照并停写', async () => {
  const device = enterDevice(unique('me'));
  const lawyer = createLawyer({ name: '张律师', isDefault: true });
  const root = path.join(device.root, 'sync', '署名快照案');
  addCase('author-name-case', root, { portableId: portableCaseId(), caseName: '署名快照案' });
  const initial = (await api('GET', '/api/cases/author-name-case/folder-collab')).body;
  assert.equal((await api('POST', '/api/cases/author-name-case/folder-collab/logs', {
    rootRevision: initial.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-12', content: '首次署名日志'
  })).status, 200);
  const afterLog = (await api('GET', '/api/cases/author-name-case/folder-collab')).body;
  const author = afterLog.authors[0];
  assert.equal(author.name, '张律师');
  const marker = path.join(casePaths(root).authors, author.memberUuid, 'workbench-member.json');
  const originalMarker = JSON.parse(fs.readFileSync(marker, 'utf8'));
  fs.writeFileSync(marker, JSON.stringify({ ...originalMarker, name: '李律师' }));

  const tampered = await api('GET', '/api/cases/author-name-case/folder-collab');
  assert.equal(tampered.status, 200);
  assert.equal(tampered.body.degraded, true);
  assert.ok(tampered.body.issues.some((issue: any) => issue.code === 'author_name_changed'), JSON.stringify(tampered.body.issues));
  assert.equal(tampered.body.authors.find((item: any) => item.memberUuid === author.memberUuid)?.name, '张律师', '保留首次署名快照');
  const blocked = await api('POST', '/api/cases/author-name-case/folder-collab/logs', {
    rootRevision: tampered.body.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-12', content: '篡改姓名后的日志'
  });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
  assert.equal((await api('GET', '/api/cases/author-name-case/folder-collab')).body.logs.length, 1);

  fs.writeFileSync(marker, JSON.stringify(originalMarker));
  const recovered = (await api('GET', '/api/cases/author-name-case/folder-collab')).body;
  assert.equal(recovered.degraded, false, JSON.stringify(recovered.issues));
  const writeAfterRestore = await api('POST', '/api/cases/author-name-case/folder-collab/logs', {
    rootRevision: recovered.rootRevision, authorId: lawyer.id, operationId: randomUUID(),
    date: '2026-12-12', content: '恢复后日志'
  });
  assert.equal(writeAfterRestore.status, 200, JSON.stringify(writeAfterRestore.body));
});

test('P1-8 空任务目录已有损坏或符号链接事件标记在首次写入前即降级拒绝', async () => {
  const device = enterDevice(unique('me'));
  const lawyer = createLawyer({ name: '张律师', isDefault: true });
  const root = path.join(device.root, 'sync', '事件标记案');
  addCase('empty-marker-case', root, { portableId: portableCaseId(), caseName: '事件标记案' });
  const paths = casePaths(root);
  fs.mkdirSync(path.join(paths.tasks, 'events'), { recursive: true });
  const marker = path.join(paths.tasks, 'events', 'workbench-events.json');
  fs.writeFileSync(marker, '{broken-marker');

  const badSnap = await api('GET', '/api/cases/empty-marker-case/folder-collab');
  assert.equal(badSnap.status, 200);
  assert.equal(badSnap.body.degraded, true);
  assert.ok(badSnap.body.issues.some((issue: any) => issue.code === 'events_marker_invalid'), JSON.stringify(badSnap.body.issues));
  const badPost = await api('POST', '/api/cases/empty-marker-case/folder-collab/todos', {
    rootRevision: badSnap.body.rootRevision, authorId: lawyer.id, operationId: randomUUID(), content: '标记损坏时写入'
  });
  assert.equal(badPost.status, 503, JSON.stringify(badPost.body));
  assert.equal(fs.existsSync(path.join(paths.tasks, 'items')), false, '首次写入被拒前不得创建 items');

  const directItem = {
    todoId: `todo_${randomUUID()}`, content: '直接写旧待办', recordedBy: `person_${'a'.repeat(32)}`,
    assignee: `person_${'a'.repeat(32)}`, status: 'pending' as const, active: true,
    createdAt: '2026-12-12T00:00:00.000Z', events: [], source: 'workbench' as const, operationId: randomUUID()
  };
  await rejectsStatus((async () => { createTeamTodoItemRecord(paths.tasks, directItem); })(), 400);

  if (canCreateSymlink()) {
    const outside = path.join(device.root, 'outside-marker.json');
    fs.writeFileSync(outside, JSON.stringify({ schemaVersion: 1 }));
    fs.unlinkSync(marker);
    fs.symlinkSync(outside, marker);
    const linkSnap = await api('GET', '/api/cases/empty-marker-case/folder-collab');
    assert.equal(linkSnap.body.degraded, true);
    assert.ok(linkSnap.body.issues.some((issue: any) => issue.code === 'events_marker_invalid'), JSON.stringify(linkSnap.body.issues));
    const linkPost = await api('POST', '/api/cases/empty-marker-case/folder-collab/todos', {
      rootRevision: linkSnap.body.rootRevision, authorId: lawyer.id, operationId: randomUUID(), content: '符号链接标记写入'
    });
    assert.equal(linkPost.status, 503, JSON.stringify(linkPost.body));
    fs.unlinkSync(marker);
  }
  fs.writeFileSync(marker, JSON.stringify({ schemaVersion: 1 }));
  const goodSnap = await api('GET', '/api/cases/empty-marker-case/folder-collab');
  assert.equal(goodSnap.body.degraded, false, JSON.stringify(goodSnap.body.issues));
  const okPost = await api('POST', '/api/cases/empty-marker-case/folder-collab/todos', {
    rootRevision: goodSnap.body.rootRevision, authorId: lawyer.id, operationId: randomUUID(), content: '标记正常后写入'
  });
  assert.equal(okPost.status, 200, JSON.stringify(okPost.body));
  assert.ok(fs.existsSync(path.join(paths.tasks, 'items', `${okPost.body.id}.json`)));
});

test('P1-9 测试环境在模块导入前隔离 HOME 与坚果云根发现', async () => {
  assert.equal(path.resolve(os.homedir()), path.resolve(isolatedHome));
  assert.equal(path.resolve(process.env.NUTSTORE_DB_PATH || ''), path.resolve(isolatedNutstoreDb));
  const { discoverNutstoreSyncRoots } = await import('../nutstoreRoots.js');
  const discovered = discoverNutstoreSyncRoots({ forceRefresh: true });
  assert.ok(discovered.roots.length > 0);
  assert.ok(discovered.roots.every((root) => path.resolve(root.path).startsWith(path.resolve(sandbox))), JSON.stringify(discovered.roots));
  assert.ok(discovered.roots.some((root) => path.resolve(root.path) === path.resolve(isolatedNutstoreRoot)));
});
