import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const launcher = fs.readFileSync(path.join(repoRoot, '启动工作台.command'), 'utf8');

test('P2-3 启动器不把一次性票据放进 open 命令行参数，改为 0600 临时跳转页并在打开后删除', () => {
  const openLines = launcher.split('\n').filter((line) => !line.trim().startsWith('#') && /(^|[\s;&|])open\s/.test(line));
  assert.equal(openLines.length, 1, '应只有一处 open 调用');
  assert.match(openLines[0]!, /open\s+"\$BOOTSTRAP_PAGE"/);
  assert.equal(openLines[0]!.includes('TICKET'), false, 'open 命令行参数不得包含启动票据');
  assert.equal(openLines[0]!.includes('wb_bootstrap'), false, 'open 命令行参数不得包含启动地址');
  assert.equal(/open\s+[^\n]*#wb_bootstrap=/.test(launcher), false);
  assert.doesNotMatch(launcher, /mktemp[^\n]*\.html/, 'macOS mktemp -t prefix.html 不会生成 .html 扩展名');
  assert.match(launcher, /mktemp\s+-d\s+-t\s+lianyue-workbench-bootstrap/);
  assert.match(launcher, /chmod\s+700\s+"\$BOOTSTRAP_DIR"/);
  assert.match(launcher, /chmod\s+600\s+"\$BOOTSTRAP_PAGE"/);
  assert.match(launcher, /BOOTSTRAP_PAGE="\$\{BOOTSTRAP_DIR\}\/bootstrap\.html"/);
  assert.match(launcher, /\(umask 077; printf[^\n]*> "\$BOOTSTRAP_PAGE"\)/);
  assert.match(launcher, /curl[^\n]*\/api\/health/);
  assert.match(launcher, /location\.replace\(/);
  assert.match(launcher, /rm\s+-rf\s+"\$\{BOOTSTRAP_DIR:-\}"/);
  assert.match(launcher, /\(sleep 10; rm -rf "\$BOOTSTRAP_DIR"\) &/);
  assert.match(launcher, /trap cleanup_bootstrap EXIT INT TERM/);
  assert.match(launcher, /WORKBENCH_BOOTSTRAP_TICKET="\$\{TICKET\}"\s+node\s+apps\/server\/dist\/index\.js/);
});

test('P2-3 手工 pnpm start 的提示包含敏感票据防共享日志警告', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'apps/server/src/index.ts'), 'utf8');
  assert.match(source, /请勿将 stdout 重定向到共享\/低权限日志/);
});

test('P1-1/P2-3 实际执行启动器跳转页构造片段：路径以 .html 结尾，目录 0700、文件 0600，并确保 bash 语法有效', () => {
  const lines = launcher.split('\n');
  const pick = (pattern: RegExp) => {
    const line = lines.find((candidate) => pattern.test(candidate));
    assert.ok(line, `启动器缺少必要片段：${pattern}`);
    return line!;
  };
  const snippet = [
    'set -euo pipefail',
    pick(/^BOOTSTRAP_DIR="\$\(mktemp -d -t lianyue-workbench-bootstrap\)"$/),
    pick(/^chmod 700 "\$BOOTSTRAP_DIR"$/),
    pick(/^BOOTSTRAP_PAGE="\$\{BOOTSTRAP_DIR\}\/bootstrap\.html"$/),
    pick(/^\(umask 077; printf[^\n]*> "\$BOOTSTRAP_PAGE"\)$/),
    'printf "%s\n%s\n" "$BOOTSTRAP_DIR" "$BOOTSTRAP_PAGE"'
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
