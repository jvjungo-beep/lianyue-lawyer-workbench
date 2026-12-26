import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { closeAllCaseWatchers } from './caseManager.js';
import { closeDb, getDb, listCases } from './db.js';
import { prepareStorageRootMigrationLock, runtimeConfig, updateRuntimeSettings, WORKSPACE_ROOT } from './config.js';
import { assertSafeLocalSqliteRoot, isInsideNutstoreSyncRoot } from './nutstoreGuard.js';
import { flushLedgerRefresh, getDashboardData, listDeadlines } from './workflowService.js';

const REQUIRED_FILES = ['case-index.json', 'deadlines.json', '_工作台摘要.md'];

function atomicWrite(filePath: string, content: string | Buffer): void {
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, filePath);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function isLedgerInitialized(rootPath = runtimeConfig.caseStorageRoot): boolean {
  return REQUIRED_FILES.every((name) => fs.existsSync(path.join(rootPath, name)));
}

export function getLedgerStatus() {
  const rootPath = runtimeConfig.caseStorageRoot;
  const nutstoreCheck = isInsideNutstoreSyncRoot(rootPath);
  return {
    initialized: isLedgerInitialized(rootPath),
    rootPath,
    recommendedRoot: rootPath,
    hasExistingData: listCases().length > 0 || listDeadlines().length > 0,
    files: Object.fromEntries(REQUIRED_FILES.map((name) => [name, fs.existsSync(path.join(rootPath, name))])),
    storageInNutstore: nutstoreCheck.inside,
    ...(nutstoreCheck.inside
      ? {
          nutstoreWarning: `当前工作台主数据库位于坚果云同步目录（${nutstoreCheck.matchedRoot}），多机同步极易导致 SQLite WAL 坏库与凭据外泄，请尽快迁回本机非同步目录。`
        }
      : {})
  };
}

function appendSyncLog(action: string, details: Record<string, unknown>): void {
  const root = runtimeConfig.caseStorageRoot;
  const directory = path.join(root, '_同步记录');
  fs.mkdirSync(directory, { recursive: true });
  const day = localDate();
  fs.appendFileSync(path.join(directory, `${day}.jsonl`), `${JSON.stringify({ timestamp: new Date().toISOString(), action, ...details })}\n`, 'utf-8');
}

function localDate(): string {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function buildSummary(): string {
  const dashboard = getDashboardData();
  const cases = listCases();
  const upcoming = dashboard.upcomingDeadlines.slice(0, 30);
  const caseMap = new Map(cases.map((item) => [item.id, item.name]));
  const lines = [
    '# 律师工作台摘要',
    '',
    `> 本文件由系统根据本地台账生成，用于快速阅读，不作为独立可编辑事实源。`,
    '',
    `- 生成时间：${new Date().toISOString()}`,
    `- 在册案件：${dashboard.totalCases}`,
    `- 待确认材料：${dashboard.pendingDocuments}`,
    `- 逾期／待回填：${dashboard.overdueDeadlines}`,
    `- 同日庭期需核对：${dashboard.conflictDays}`,
    '',
    '## 近期节点与期限',
    ''
  ];
  if (!upcoming.length) lines.push('暂无待办节点。');
  for (const deadline of upcoming) {
    lines.push(`- ${deadline.eventDate}${deadline.eventTime ? ` ${deadline.eventTime}` : ''}｜${deadline.eventType}｜${caseMap.get(deadline.caseId) || deadline.caseId}｜${deadline.title}${deadline.place ? `｜${deadline.place}` : ''}`);
  }
  if (dashboard.overdueItems.length) {
    lines.push('', '## 逾期／待回填', '');
    for (const deadline of dashboard.overdueItems) {
      lines.push(`- ${deadline.eventDate}｜${deadline.eventType}｜${caseMap.get(deadline.caseId) || deadline.caseId}｜${deadline.title}`);
    }
  }
  lines.push('', '## 文件说明', '', '- `case-index.json`：案件索引和真实卷宗路径。', '- `deadlines.json`：开庭、保全及其他事务节点的统一台账。', '- `_同步记录/`：初始化、迁移和同步操作记录。', '');
  return lines.join('\n');
}

export function syncLedgerFiles(): void {
  if (!isLedgerInitialized()) return;
  writeLedgerFiles(runtimeConfig.caseStorageRoot);
}

function writeLedgerFiles(root: string, write = atomicWrite): void {
  const cases = listCases();
  const deadlines = listDeadlines();
  const caseIndex = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    cases: cases.map((item) => ({
      id: item.id,
      caseName: item.name,
      caseNumber: item.caseNumber,
      court: item.court,
      businessCategory: item.businessCategory,
      attorney: item.attorney,
      workStatus: item.workStatus || 'active',
      excluded: Boolean(item.excluded),
      rootPath: item.rootPath,
      fileCount: item.fileCount,
      inboxCount: item.inboxCount,
      updatedAt: item.updatedAt
    }))
  };
  write(path.join(root, 'case-index.json'), `${JSON.stringify(caseIndex, null, 2)}\n`);
  const deadlinesPath = path.join(root, 'deadlines.json');
  let revision = 1;
  if (fs.existsSync(deadlinesPath)) {
    try { revision = Number(JSON.parse(fs.readFileSync(deadlinesPath, 'utf-8')).revision || 0) + 1; } catch { revision = 1; }
  }
  write(deadlinesPath, `${JSON.stringify({ schemaVersion: 2, revision, updated: new Date().toISOString(), records: deadlines }, null, 2)}\n`);
  write(path.join(root, '_工作台摘要.md'), buildSummary());
}

function validateMigrationRoot(target: string): string {
  const resolved = path.resolve(target.trim());
  const current = path.resolve(runtimeConfig.caseStorageRoot);
  if (!target.trim() || resolved === path.parse(resolved).root) throw new Error('台账目录无效');
  if (resolved === WORKSPACE_ROOT || resolved.startsWith(`${WORKSPACE_ROOT}${path.sep}`)) throw new Error('台账目录不能放在代码仓库内');
  if (resolved.includes('.dsh-runtime')) throw new Error('台账目录不能放在模型运行时目录内');
  if (resolved.startsWith(`${current}${path.sep}`) || current.startsWith(`${resolved}${path.sep}`)) throw new Error('新旧台账目录不能相互嵌套');
  if (fs.existsSync(resolved) && fs.lstatSync(resolved).isSymbolicLink()) throw new Error('台账目录不能使用软链接');
  // 无论新旧目录，都要按真实路径核验（含父目录软链、大小写与坚果云根）。
  assertSafeLocalSqliteRoot(resolved);
  if (resolved !== current) {
    if (fs.existsSync(path.join(resolved, '.litigation-harness.db'))) {
      throw new Error('目标目录已有工作台数据库，不能覆盖，请改选空目录或先人工核对');
    }
  }
  fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  return resolved;
}

let ledgerOperationTail: Promise<void> = Promise.resolve();

export function initializeLedger(requestedRoot?: string): Promise<{ rootPath: string; migrated: boolean; backupPath?: string; caseCount: number; deadlineCount: number }> {
  // Serialize the complete backup/close/copy/reopen sequence within this process.
  // COPYFILE_EXCL plus the storage-root lock covers competing processes.
  const operation = ledgerOperationTail.then(() => initializeLedgerSerialized(requestedRoot));
  ledgerOperationTail = operation.then(() => undefined, () => undefined);
  return operation;
}

async function initializeLedgerSerialized(requestedRoot?: string): Promise<{ rootPath: string; migrated: boolean; backupPath?: string; caseCount: number; deadlineCount: number }> {
  await flushLedgerRefresh();
  const current = path.resolve(runtimeConfig.caseStorageRoot);
  const target = validateMigrationRoot(requestedRoot || current);
  let backupPath: string | undefined;
  if (target === current) {
    writeLedgerFiles(current);
  } else {
    const releaseTargetLock = prepareStorageRootMigrationLock(target);
    const destinationDb = path.join(target, '.litigation-harness.db');
    const changedDerivedFiles = new Map<string, Buffer | null>();
    let copiedDatabase = false;
    let migrated = false;
    try {
      // Allow pending watcher callbacks and writes to finish before the snapshot.
      await closeAllCaseWatchers();
      await flushLedgerRefresh();
      const logDir = path.join(current, '_同步记录');
      fs.mkdirSync(logDir, { recursive: true });
      backupPath = path.join(logDir, `migration-${Date.now()}-${randomUUID()}-backup.db`);
      // Keep snapshot, destination preparation and cutover synchronous: no
      // application write can interleave after VACUUM while the old DB is active.
      getDb().prepare('VACUUM INTO ?').run(backupPath);
      fs.copyFileSync(backupPath, destinationDb, fs.constants.COPYFILE_EXCL);
      copiedDatabase = true;
      writeLedgerFiles(target, (filePath, content) => {
        const existing = fs.lstatSync(filePath, { throwIfNoEntry: false });
        if (existing && !existing.isFile()) throw new Error(`目标台账文件不是普通文件：${filePath}`);
        const previous = existing ? fs.readFileSync(filePath) : null;
        atomicWrite(filePath, content);
        changedDerivedFiles.set(filePath, previous);
      });
      closeDb();
      updateRuntimeSettings({ caseStorageRoot: target });
      getDb();
      migrated = true;
    } catch (error) {
      if (runtimeConfig.caseStorageRoot === target) {
        closeDb();
        updateRuntimeSettings({ caseStorageRoot: current });
      }
      getDb();
      for (const [filePath, previous] of changedDerivedFiles) {
        if (previous) atomicWrite(filePath, previous);
        else fs.rmSync(filePath, { force: true });
      }
      if (copiedDatabase) {
        fs.rmSync(destinationDb, { force: true });
        fs.rmSync(`${destinationDb}-wal`, { force: true });
        fs.rmSync(`${destinationDb}-shm`, { force: true });
      }
      throw error;
    } finally {
      if (!migrated) releaseTargetLock();
    }
  }
  const migrated = target !== current;
  try {
    appendSyncLog(migrated ? 'ledger_migrated' : 'ledger_initialized', { targetRoot: target, backupPath });
  } catch (error) {
    console.warn(`[ledger] 台账已生效，操作日志写入失败：${error instanceof Error ? error.message : String(error)}`);
  }
  return { rootPath: target, migrated, backupPath, caseCount: listCases().length, deadlineCount: listDeadlines().length };
}
