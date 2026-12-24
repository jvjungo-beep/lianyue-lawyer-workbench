import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { readTeamTodoConfig } from '../../teamTodoStore.js';
import { refreshTeamLogs } from './logSync.js';
import { isIgnoredSyncNoiseFile } from '../../nutstoreGuard.js';
import { collabMode } from './remoteConfig.js';

// 只观察已确认的成员目录，监听不可用时仍定期补扫。进程关闭时取消全部回调。
export function monitorTeamLogs(app: FastifyInstance) {
  if (collabMode() === 'remote') return;
  let closed = false;
  let running = false;
  let debounce: NodeJS.Timeout | undefined;
  const watches = new Map<string, fs.FSWatcher>();
  function schedule() {
    if (closed) return;
    clearTimeout(debounce);
    debounce = setTimeout(tick, 2500);
    debounce.unref();
  }
  async function tick() {
    if (closed || running) return;
    running = true;
    try {
      const enabled = await refreshTeamLogs();
      if (closed) return;
      const dirs = new Set(enabled ? readTeamTodoConfig().members
        .filter(m => m.available && m.identityConfirmed).map(m => m.workLogFolder) : []);
      for (const [dir, watch] of watches) if (!dirs.has(dir)) {
        watch.close();
        watches.delete(dir);
      }
      for (const dir of dirs) if (!watches.has(dir)) {
        try {
          const watcher = fs.watch(dir, { recursive: true, persistent: false }, (_, file) => {
            if (!file || !isIgnoredSyncNoiseFile(file.split(/[\\/]/).pop() || '')) schedule();
          });
          watcher.on('error', () => { watcher.close(); watches.delete(dir); });
          watches.set(dir, watcher);
        } catch { /* 目录暂不可监听，继续定时刷新 */ }
      }
    } catch {
      app.log.warn('团队工作日志暂时不可同步，保留本机发送队列');
    } finally { running = false; }
  }
  const interval = setInterval(tick, 30000);
  interval.unref();
  app.addHook('onClose', async () => {
    closed = true;
    clearInterval(interval);
    clearTimeout(debounce);
    for (const watcher of watches.values()) watcher.close();
  });
}
