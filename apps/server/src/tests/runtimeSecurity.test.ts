import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs, { type PathLike } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { isLoopbackHostname, isLoopbackOrigin, isWorkbenchOrigin, registerLocalApiGuard } from '../localApiGuard.js';
import { assertPrivateFile, removeTempDir } from './helpers/winCompat.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-security-'));
process.env.CASE_STORAGE_ROOT = root;
const {
  acquireStorageRootLock,
  releaseAllStorageRootLocks,
  runtimeConfig,
  updateRuntimeSettings
} = await import('../config.js');

const app = Fastify();
registerLocalApiGuard(app);
await app.register(cors, {
  delegator: (req, callback) => callback(null, {
    origin: Boolean(req.headers.origin && isWorkbenchOrigin(req.headers.origin, req.headers.host)),
    allowedHeaders: ['Content-Type', 'X-Litigation-Workbench']
  })
});
app.route({
  method: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
  url: '/api/write',
  handler: async () => ({ ok: true })
});
app.post('/not-api', async () => ({ ok: true }));
app.patch('/api/settings', async (req) => updateRuntimeSettings(req.body));

after(async () => {
  await app.close();
  releaseAllStorageRootLocks();
  await removeTempDir(root);
});

test('localApiGuard 统一保护所有 /api 非 GET/HEAD/OPTIONS', async () => {
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE'] as const) {
    const missing = await app.inject({ method, url: '/api/write' });
    assert.equal(missing.statusCode, 403, `${method} 缺头`);
    assert.match(missing.json().error, /缺少工作台请求标识/);

    const foreign = await app.inject({
      method,
      url: '/api/write',
      headers: { origin: 'https://untrusted.invalid', 'x-litigation-workbench': '1' }
    });
    assert.equal(foreign.statusCode, 403, `${method} foreign Origin`);

    const localOperations = await app.inject({
      method,
      url: '/api/write',
      headers: { 'x-litigation-workbench': '1' }
    });
    assert.equal(localOperations.statusCode, 200, `${method} 本机运维显式头`);
  }

  assert.equal((await app.inject({ method: 'GET', url: '/api/write', headers: { origin: 'https://foreign.invalid' } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'HEAD', url: '/api/write' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: '/not-api' })).statusCode, 200);
});

test('loopback Origin 包含 IPv6，伪装主机仍拒绝，CORS 预检一致', async () => {
  for (const origin of ['http://127.0.0.1:5173', 'http://localhost:5173', 'http://[::1]:5173']) {
    assert.equal(isLoopbackOrigin(origin), true);
    const accepted = await app.inject({
      method: 'POST', url: '/api/write', headers: { origin, host: new URL(origin).host, 'x-litigation-workbench': '1' }
    });
    assert.equal(accepted.statusCode, 200, origin);
  }
  assert.equal(isLoopbackHostname('[::1]'), true);
  assert.equal(isLoopbackHostname('::1'), true);
  assert.equal(isLoopbackOrigin('http://127.0.0.1.evil.invalid'), false);
  assert.equal(isLoopbackOrigin('null'), false);
  assert.equal(isWorkbenchOrigin('http://127.0.0.1:5173', '127.0.0.1:3090'), false);

  const preflight = await app.inject({
    method: 'OPTIONS',
    url: '/api/write',
    headers: {
      origin: 'http://[::1]:5173',
      host: '[::1]:5173',
      'access-control-request-method': 'PATCH',
      'access-control-request-headers': 'content-type,x-litigation-workbench'
    }
  });
  assert.notEqual(preflight.statusCode, 403);
  assert.equal(preflight.headers['access-control-allow-origin'], 'http://[::1]:5173');
});

test('设置 PATCH 严格拒绝未知字段、错误类型和非法候选，内存不部分修改', async () => {
  const before = { ...runtimeConfig };
  const invalidResponse = await app.inject({
    method: 'PATCH', url: '/api/settings', headers: { 'x-litigation-workbench': '1' },
    payload: { chatModel: 'route-must-not-commit', unknown: true }
  });
  assert.equal(invalidResponse.statusCode, 400);
  assert.equal(runtimeConfig.chatModel, before.chatModel);
  for (const patch of [
    null,
    [],
    { unknown: true },
    { chatProvider: 'unknown-provider' },
    { chatModel: 'should-not-apply', mineruTier: 'invalid' },
    { chatContextWindow: 8000 },
    { qwenReasoningEffort: 'none' },
    { qwenReasoningEffort: 'medium' },
    { qwenReasoningEffort: 'invalid' },
    { qwenReasoningEffort: 1 },
    { deepseekReasoningEffort: 'medium' },
    { deepseekReasoningEffort: 'invalid' },
    { deepseekReasoningEffort: 1 },
    { allowCloudModels: 'false' }
  ]) {
    assert.throws(() => updateRuntimeSettings(patch));
    assert.equal(runtimeConfig.chatModel, before.chatModel);
    assert.equal(runtimeConfig.mineruTier, before.mineruTier);
    assert.equal(runtimeConfig.allowCloudModels, before.allowCloudModels);
    assert.equal(runtimeConfig.qwenReasoningEffort, before.qwenReasoningEffort);
    assert.equal(runtimeConfig.deepseekReasoningEffort, before.deepseekReasoningEffort);
  }

  runtimeConfig.mineruTier = 'broken-existing-state' as typeof runtimeConfig.mineruTier;
  assert.throws(() => updateRuntimeSettings({ chatModel: 'must-not-commit' }), /mineruTier/);
  assert.equal(runtimeConfig.chatModel, before.chatModel);
  Object.assign(runtimeConfig, before);
});

test('设置候选成功落盘后原子替换，权限为 0600 且无临时残留', () => {
  const result = updateRuntimeSettings({ chatModel: 'atomic-model', chatContextWindow: 131072, qwenReasoningEffort: 'high', deepseekReasoningEffort: 'max' });
  assert.equal(result.chatModel, 'atomic-model');
  assert.equal(result.qwenReasoningEffort, 'high');
  assert.equal(result.deepseekReasoningEffort, 'max');
  const file = path.join(runtimeConfig.caseStorageRoot, '.litigation-harness-settings.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf-8'));
  assert.equal(saved.chatModel, 'atomic-model');
  assert.equal(saved.chatContextWindow, 131072);
  assert.equal(saved.qwenReasoningEffort, 'high');
  assert.equal(saved.deepseekReasoningEffort, 'max');
  assertPrivateFile(file, root);
  assert.equal(fs.readdirSync(root).some((name) => name.includes('.tmp')), false);
});

test('设置落盘失败时保留旧内存与旧文件，并回滚已提交的新根文件', async (t) => {
  const oldRoot = runtimeConfig.caseStorageRoot;
  const oldFile = path.join(oldRoot, '.litigation-harness-settings.json');
  const oldContent = fs.readFileSync(oldFile, 'utf-8');
  const oldModel = runtimeConfig.chatModel;
  const target = path.join(root, 'second-root');
  const originalRename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from: PathLike, to: PathLike) => {
    if (path.dirname(String(from)) === oldRoot) throw new Error('synthetic rename failure');
    return originalRename(from, to);
  });

  assert.throws(() => updateRuntimeSettings({ caseStorageRoot: target, chatModel: 'uncommitted-model' }), /synthetic rename failure/);
  assert.equal(runtimeConfig.caseStorageRoot, oldRoot);
  assert.equal(runtimeConfig.chatModel, oldModel);
  assert.equal(fs.readFileSync(oldFile, 'utf-8'), oldContent);
  assert.equal(fs.existsSync(path.join(target, '.litigation-harness-settings.json')), false);
});

test('存储根锁拒绝活进程、回收已死亡 PID，并对损坏锁 fail-closed', () => {
  const lockRoot = path.join(root, 'locked-root');
  const release = acquireStorageRootLock(lockRoot);
  const lockFile = path.join(lockRoot, '.litigation-harness-server.lock');
  assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf-8')).pid, process.pid);
  assert.throws(() => acquireStorageRootLock(lockRoot), /已锁定/);
  release();
  assert.equal(fs.existsSync(lockFile), false);

  fs.mkdirSync(lockRoot, { recursive: true });
  fs.writeFileSync(lockFile, JSON.stringify({ pid: 2147483647, token: 'stale' }));
  const reclaimed = acquireStorageRootLock(lockRoot);
  assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf-8')).pid, process.pid);
  reclaimed();

  fs.writeFileSync(lockFile, '{broken');
  assert.throws(() => acquireStorageRootLock(lockRoot), /无法核验/);
  assert.equal(fs.readFileSync(lockFile, 'utf-8'), '{broken');
  fs.rmSync(lockFile);

  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, token: 'other-owner' }));
  assert.throws(() => acquireStorageRootLock(lockRoot), /另一个工作台进程/);
  assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf-8')).token, 'other-owner');
  fs.rmSync(lockFile);
});
