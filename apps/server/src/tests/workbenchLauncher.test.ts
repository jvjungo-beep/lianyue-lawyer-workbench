import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
  assert.match(launcher, /mktemp/);
  assert.match(launcher, /chmod\s+600\s+"\$BOOTSTRAP_PAGE"/);
  assert.match(launcher, /curl[^\n]*\/api\/health/);
  assert.match(launcher, /location\.replace\(/);
  assert.match(launcher, /rm\s+-f\s+"\$BOOTSTRAP_PAGE"/);
  assert.match(launcher, /WORKBENCH_BOOTSTRAP_TICKET="\$\{TICKET\}"\s+node\s+apps\/server\/dist\/index\.js/);
});

test('P2-3 手工 pnpm start 的提示包含敏感票据防共享日志警告', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'apps/server/src/index.ts'), 'utf8');
  assert.match(source, /请勿将 stdout 重定向到共享\/低权限日志/);
});
