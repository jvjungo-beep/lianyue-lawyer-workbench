import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const launcher = fs.readFileSync(path.join(repoRoot, '启动工作台.command'), 'utf8');
const lines = launcher.split('\n');

function findLine(pattern: RegExp): string {
  const line = lines.find((candidate) => pattern.test(candidate));
  assert.ok(line, `启动器缺少必要片段：${pattern}`);
  return line!;
}

function extractGuardBlock(): string {
  const start = lines.findIndex((line) => line === 'BOOTSTRAP_DIR=""');
  assert.ok(start >= 0, '启动器缺少 BOOTSTRAP_DIR="" 守卫起点');
  let end = -1;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index] === 'fi') { end = index; break; }
  }
  assert.ok(end > start, '启动器缺少 mktemp 失败守卫 fi');
  return lines.slice(start, end + 1).join('\n');
}

function extractOpenBlock(): string {
  const start = lines.findIndex((line) => line === 'if [ "${READY}" = "1" ]; then');
  assert.ok(start >= 0, '启动器缺少服务就绪打开分支');
  const waitIndex = lines.findIndex((line, index) => index > start && line === 'wait "${SERVER_PID}"');
  assert.ok(waitIndex > start, '启动器缺少 wait 结束标记');
  return lines.slice(start, waitIndex).join('\n');
}

test('P2-3 启动器不把一次性票据放进 open 命令行参数，改为 0600 临时跳转页并在打开后删除', () => {
  const openLines = lines.filter((line) => !line.trim().startsWith('#') && /(^|[\s;&|])open\s/.test(line));
  assert.equal(openLines.length, 1, '应只有一处 open 调用');
  assert.match(openLines[0]!, /open\s+"\$BOOTSTRAP_PAGE"/);
  assert.equal(openLines[0]!.includes('TICKET'), false, 'open 命令行参数不得包含启动票据');
  assert.equal(openLines[0]!.includes('wb_bootstrap'), false, 'open 命令行参数不得包含启动地址');
  assert.equal(/open\s+[^\n]*#wb_bootstrap=/.test(launcher), false);
  assert.doesNotMatch(launcher, /mktemp[^\n]*\.html/, 'macOS mktemp -t prefix.html 不会生成 .html 扩展名');
  assert.match(launcher, /mktemp\s+-d\s+-t\s+lianyue-workbench-bootstrap/);
  assert.match(launcher, /\[ -z "\$\{BOOTSTRAP_DIR:-\}" \]/);
  assert.match(launcher, /\[ ! -d "\$\{BOOTSTRAP_DIR:-\}" \]/);
  assert.match(launcher, /chmod\s+700\s+"\$BOOTSTRAP_DIR"/);
  assert.match(launcher, /chmod\s+600\s+"\$BOOTSTRAP_PAGE"/);
  assert.match(launcher, /BOOTSTRAP_PAGE="\$\{BOOTSTRAP_DIR\}\/bootstrap\.html"/);
  assert.match(launcher, /\(umask 077; printf[^\n]*> "\$BOOTSTRAP_PAGE"\)/);
  assert.match(launcher, /curl[^\n]*\/api\/health/);
  assert.match(launcher, /location\.replace\(/);
  assert.match(launcher, /if \[ -n "\$\{BOOTSTRAP_DIR:-\}" \] && \[ -d "\$\{BOOTSTRAP_DIR\}" \]; then/);
  assert.match(launcher, /rm\s+-rf\s+"\$\{BOOTSTRAP_DIR\}"/);
  assert.ok(lines.some((line) => line.trim() === '(sleep 10; rm -rf "$BOOTSTRAP_DIR") >/dev/null 2>&1 </dev/null &'),
    '后台清理必须重定向 stdin/stdout/stderr，避免持有终端 fd');
  assert.match(launcher, /trap cleanup_bootstrap EXIT INT TERM/);
  assert.match(launcher, /WORKBENCH_BOOTSTRAP_TICKET="\$\{TICKET\}"\s+node\s+apps\/server\/dist\/index\.js/);
  assert.match(launcher, /if open "\$BOOTSTRAP_PAGE"; then/);
  assert.equal(lines.filter((line) => /echo .*TICKET/.test(line)).length, 0, '错误提示不得打印票据');
});

test('P2-3 手工 pnpm start 的提示包含敏感票据防共享日志警告', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'apps/server/src/index.ts'), 'utf8');
  assert.match(source, /请勿将 stdout 重定向到共享\/低权限日志/);
});

test('P1-1/P2-3 实际执行启动器跳转页构造片段：路径以 .html 结尾，目录 0700、文件 0600，并确保 bash 语法有效', () => {
  const guardBlock = extractGuardBlock();
  const snippet = [
    guardBlock,
    findLine(/^chmod 700 "\$BOOTSTRAP_DIR"$/),
    findLine(/^BOOTSTRAP_PAGE="\$\{BOOTSTRAP_DIR\}\/bootstrap\.html"$/),
    findLine(/^\(umask 077; printf[^\n]*> "\$BOOTSTRAP_PAGE"\)$/),
    findLine(/^chmod 600 "\$BOOTSTRAP_PAGE"$/),
    'printf "%s\\n%s\\n" "$BOOTSTRAP_DIR" "$BOOTSTRAP_PAGE"'
  ].join('\n');
  if (process.platform === 'win32') return;
  const result = spawnSync('bash', ['-c', snippet], {
    encoding: 'utf8',
    env: { ...process.env, PORT_VAL: '45678', TICKET: 'synthetic-bootstrap-ticket-0123456789' }
  });
  assert.equal(result.status, 0, result.stderr);
  const [dir, page] = result.stdout.trim().split('\n');
  try {
    assert.ok(dir && page, result.stdout);
    assert.equal(path.basename(page!), 'bootstrap.html');
    assert.equal(page!.endsWith('.html'), true);
    assert.equal(page, path.join(dir!, 'bootstrap.html'));
    assert.equal(fs.statSync(dir!).mode & 0o777, 0o700, '临时跳转目录必须 0700');
    assert.equal(fs.statSync(page!).mode & 0o777, 0o600, '临时跳转页必须 0600');
    const html = fs.readFileSync(page!, 'utf8');
    assert.match(html, /http:\/\/127\.0\.0\.1:45678\/#wb_bootstrap=synthetic-bootstrap-ticket-0123456789/);
    assert.match(html, /location\.replace/);
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
  const syntax = spawnSync('bash', ['-n', path.join(repoRoot, '启动工作台.command')], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);
});

test('P2-C mktemp 失败、空输出或非目录时清晰报错退出且不继续写入跳转页', () => {
  if (process.platform === 'win32') return;
  const guardBlock = extractGuardBlock();
  for (const fake of [
    'mktemp() { return 1; }',
    'mktemp() { return 0; }',
    'mktemp() { printf "%s\\n" "/nonexistent/lianyue-bootstrap-missing"; }'
  ]) {
    const result = spawnSync('bash', ['-c', `${fake}\n${guardBlock}`], {
      encoding: 'utf8',
      env: { ...process.env, PORT_VAL: '45678', TICKET: 'synthetic-ticket' }
    });
    assert.equal(result.status, 1, `${fake}: 应非零退出`);
    assert.match(result.stderr, /无法创建临时启动跳转目录/);
    assert.match(result.stderr, /pnpm start/);
    assert.equal(result.stderr.includes('synthetic-ticket'), false);
  }
});

test('P2-C open 失败分支给出可操作错误提示并清理临时目录，不泄露票据', () => {
  if (process.platform === 'win32') return;
  const openBlock = extractOpenBlock();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lianyue-launcher-open-fail-'));
  fs.chmodSync(dir, 0o700);
  const page = path.join(dir, 'bootstrap.html');
  fs.writeFileSync(page, '<html></html>', { mode: 0o600 });
  try {
    const result = spawnSync('bash', ['-c', `open() { return 1; }\n${openBlock}`], {
      encoding: 'utf8',
      env: {
        ...process.env,
        READY: '1',
        BOOTSTRAP_DIR: dir,
        BOOTSTRAP_PAGE: page,
        TICKET: 'secret-ticket-should-not-print'
      }
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /无法用默认浏览器打开临时启动页/);
    assert.match(result.stderr, /pnpm start/);
    assert.match(result.stderr, /共享\/低权限日志/);
    assert.equal(result.stderr.includes('secret-ticket-should-not-print'), false, '错误提示不得泄露票据');
    assert.equal(fs.existsSync(dir), false, 'open 失败后应清理临时跳转目录');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function waitForBackgroundCleanup(predicate: () => boolean, timeoutMs = 10_000, intervalMs = 25): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return true;
}

test('P2-C open 成功后后台清理在重定向 fd 下运行并删除临时目录', async () => {
  if (process.platform === 'win32') return;
  const openBlock = extractOpenBlock();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lianyue-launcher-open-ok-'));
  fs.chmodSync(dir, 0o700);
  const page = path.join(dir, 'bootstrap.html');
  fs.writeFileSync(page, '<html></html>', { mode: 0o600 });
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lianyue-launcher-bin-'));
  const marker = path.join(binDir, 'bg-ran');
  const fakeSleep = path.join(binDir, 'sleep');
  fs.writeFileSync(fakeSleep, '#!/bin/bash\nprintf bg-ran > "$BG_MARKER"\nexit 0\n');
  fs.chmodSync(fakeSleep, 0o755);
  try {
    const result = spawnSync('bash', ['-c', `open() { return 0; }\n${openBlock}`], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH || ''}`,
        READY: '1',
        BOOTSTRAP_DIR: dir,
        BOOTSTRAP_PAGE: page,
        BG_MARKER: marker,
        TICKET: 'synthetic-ticket'
      }
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await waitForBackgroundCleanup(() => fs.existsSync(marker)), true, '后台清理子 shell 应实际运行');
    assert.equal(await waitForBackgroundCleanup(() => !fs.existsSync(dir)), true, '后台清理应删除临时跳转目录');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});
