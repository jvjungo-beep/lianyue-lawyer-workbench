import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';

export interface EmbeddedTestPostgres {
  databaseUrl: string;
  stop(): Promise<void>;
}

async function availablePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('无法分配隔离 PostgreSQL 端口');
  const { port } = address;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

/** 只在系统临时目录启动一次性实例；绝不使用真实数据库或项目案卷目录。 */
export async function startEmbeddedTestPostgres(): Promise<EmbeddedTestPostgres> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lianyue-collab-pg-'));
  const port = await availablePort();
  const password = 'synthetic-test-only-password';
  const postgres = new EmbeddedPostgres({
    databaseDir: path.join(root, 'data'),
    user: 'postgres',
    password,
    port,
    persistent: false,
    createPostgresUser: false
  });
  let stopped = false;
  const cleanup = async () => {
    if (stopped) return;
    stopped = true;
    await postgres.stop().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  };
  try {
    await postgres.initialise();
    await postgres.start();
    await postgres.createDatabase('collab_test');
    return {
      databaseUrl: `postgresql://postgres:${encodeURIComponent(password)}@127.0.0.1:${port}/collab_test`,
      stop: cleanup
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
