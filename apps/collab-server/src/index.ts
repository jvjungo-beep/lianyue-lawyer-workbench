import { createApp } from './createApp.js';
import { runMigrations } from './db.js';

const app = await createApp();
try {
  await runMigrations(app.collabPool);
  await app.listen({ host: app.collabConfig.host, port: app.collabConfig.port });
} catch (error) {
  await app.close().catch(() => undefined);
  throw error;
}

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await app.close();
}
process.once('SIGINT', () => { void shutdown(); });
process.once('SIGTERM', () => { void shutdown(); });
