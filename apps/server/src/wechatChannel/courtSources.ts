import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { StandaloneTodoRecord } from '@litigation/shared';
import { assertSafeWechatDataRoot, readState, wechatDataRoot, wechatInboxDir, type PendingCourtIntakeItem } from './store.js';

export function wechatIntakeSourceId(fileName: string, sourceUrl?: string): string {
  return `wechat-intake:${crypto.createHash('sha256').update(`${fileName}|${sourceUrl || ''}`).digest('hex').slice(0, 12)}`;
}

function sourceFile(id: string): string {
  return path.join(wechatDataRoot(), 'wechat-court-sources', `${id.slice('wechat-intake:'.length)}.json`);
}

export function resolvePrivateWechatOriginal(filePath: string): string {
  const root = fs.realpathSync(wechatInboxDir());
  if (!fs.lstatSync(filePath, { throwIfNoEntry: false })?.isFile()) throw new Error('微信暂存原件已不存在');
  const absolute = fs.realpathSync(filePath);
  if (!absolute.startsWith(root + path.sep)) throw new Error('原件不在微信私有暂存区');
  return absolute;
}

export function rememberWechatCourtSource(item: PendingCourtIntakeItem): void {
  const id = item.standaloneSourceId;
  if (!id || !/^wechat-intake:[a-f0-9]{12}$/.test(id)) return;
  const target = sourceFile(id);
  if (!item.archivedCaseId) {
    try {
      const previous = JSON.parse(fs.readFileSync(target, 'utf8')) as PendingCourtIntakeItem;
      if (previous.archivedCaseId) return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  assertSafeWechatDataRoot(path.dirname(target));
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(item), { mode: 0o600 });
  fs.renameSync(temporary, target);
}

export function findWechatCourtSource(todo: StandaloneTodoRecord): PendingCourtIntakeItem | undefined {
  const id = todo.sourceIntakeId;
  if (!id || !/^wechat-intake:[a-f0-9]{12}$/.test(id)) return;
  const state = readState();
  const tracked = Object.values(state.pendingCourtIntakes).flatMap(batches => batches.flatMap(batch => batch.items))
    .filter(item => item.standaloneSourceId === id);
  const downloads = state.downloadedFiles.filter(file =>
    file.documentAnalysis?.todoIds.includes(todo.id) || (file.sourceUrl && wechatIntakeSourceId(file.fileName, file.sourceUrl) === id)
  ).map(file => ({
    id: file.id, filePath: file.filePath, fileName: file.fileName, status: 'ready' as const,
    docType: file.documentAnalysis?.docType || '法院文书',
    caseNumber: file.documentAnalysis?.caseNumber, summary: file.summary, standaloneSourceId: id,
    todoIds: file.documentAnalysis?.todoIds || [], todoTitles: []
  }));
  try {
    const stored = JSON.parse(fs.readFileSync(sourceFile(id), 'utf8')) as PendingCourtIntakeItem;
    if (stored.standaloneSourceId === id) {
      try { return { ...stored, filePath: resolvePrivateWechatOriginal(stored.filePath) }; }
      catch { /* Only known references may recover a missing original. */ }
      if (stored.archivedCaseId) {
        for (const item of [...tracked, ...downloads]) Object.assign(item, { archivedCaseId: stored.archivedCaseId });
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const existing = new Map<string, PendingCourtIntakeItem>();
  for (const item of [...downloads, ...tracked]) {
    try {
      const filePath = resolvePrivateWechatOriginal(item.filePath);
      existing.set(filePath, { ...item, filePath });
    } catch { /* The stored copy is no longer available. */ }
  }
  if (existing.size === 1) return existing.values().next().value;
}
