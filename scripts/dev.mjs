import { spawn } from 'node:child_process';

const forwardedArgs = process.argv.slice(2).filter((arg) => arg !== '--');
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const children = [];
let stopping = false;

function launch(args, env = process.env) {
  const child = spawn(pnpm, args, {
    cwd: process.cwd(),
    env,
    stdio: 'inherit'
  });
  children.push(child);
  return child;
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  const forceExit = setTimeout(() => process.exit(code), 1500);
  forceExit.unref();
  Promise.all(
    children.map(
      (child) =>
        new Promise((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) resolve();
          else child.once('exit', resolve);
        })
    )
  ).then(() => process.exit(code));
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

const backendPort = Number(process.env.DEV_BACKEND_PORT || 3090);
const backendOrigin = `http://127.0.0.1:${backendPort}`;

async function hasHealthyBackend() {
  try {
    const response = await fetch(`${backendOrigin}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return false;
    const health = await response.json();
    return health.ok === true;
  } catch {
    return false;
  }
}

if (await hasHealthyBackend()) {
  console.log(`[dev] 复用已运行的后端 ${backendOrigin}，不重复启动`);
} else {
  launch(
    ['--filter', '@litigation/server', 'dev'],
    { ...process.env, PORT: String(backendPort) }
  );
}
const web = launch(['--filter', '@litigation/web', 'exec', 'vite', ...forwardedArgs]);

for (const child of children) {
  child.on('error', (error) => {
    console.error(error);
    stop(1);
  });
  child.on('exit', (code) => {
    if (!stopping && code && code !== 0) stop(code);
  });
}

web.on('exit', (code) => {
  if (!stopping && code === 0) stop(0);
});
