import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  IncrementalScanCandidate,
  IncrementalScanConfig,
  IncrementalScanStatus,
  ScannedCaseItem
} from '@litigation/shared';
import { isUnarchivedFolderPath, runtimeConfig } from './config.js';
import { listCases } from './db.js';
import { scanLocalCasesWithAi, type AiDirClassifierFn } from './localCaseScanner.js';
import { casePathAliases } from './caseManager.js';
import { isPortableExcluded } from './casePortableMetadata.js';
import { isCaseUnderExcludedSyncRoot, isScanRootExcluded } from './excludedSyncRoots.js';

const DEFAULT_CONFIG: IncrementalScanConfig = { enabled: false, roots: [], intervalMinutes: 5, maxDepth: 3, maxDirsPerRun: 100 };
const STATE_FILE = '.incremental-case-scan.json';
const MAX_METADATA_DIRS = 5000;

type CandidateEntry = { item: IncrementalScanCandidate; fingerprint: string };
interface ScanState {
  config: IncrementalScanConfig;
  snapshots: Record<string, string>;
  candidates: Record<string, CandidateEntry>;
  ignored: Record<string, string>;
  initializedRoots: string[];
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastError: string | null;
}

let loadedRoot = '';
let state: ScanState = emptyState();
let timer: NodeJS.Timeout | null = null;
let nextCheckAt: string | null = null;
let running: Promise<void> | null = null;
let controller: AbortController | null = null;

function emptyState(): ScanState {
  return { config: { ...DEFAULT_CONFIG, roots: [] }, snapshots: {}, candidates: {}, ignored: {}, initializedRoots: [], lastStartedAt: null, lastFinishedAt: null, lastError: null };
}

function statePath(): string {
  return path.join(runtimeConfig.caseStorageRoot, STATE_FILE);
}

function loadState(): void {
  const root = path.resolve(runtimeConfig.caseStorageRoot);
  if (loadedRoot === root) return;
  loadedRoot = root;
  state = emptyState();
  try {
    const saved = JSON.parse(fs.readFileSync(statePath(), 'utf-8')) as Partial<ScanState>;
    state = { ...state, ...saved, config: { ...DEFAULT_CONFIG, ...saved.config } };
  } catch { /* first use or unreadable state: use safe defaults */ }
}

function saveState(): void {
  loadState();
  const target = statePath();
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, target);
}

function normalizeConfig(patch: Partial<IncrementalScanConfig>): IncrementalScanConfig {
  const roots = (Array.isArray(patch.roots)
    ? Array.from(new Set(patch.roots.map(raw => path.resolve(String(raw).trim())).filter(Boolean)))
    : state.config.roots)
    // 已排除的同步根不能因旧配置或“识别坚果云目录”重新回到监控范围。
    .filter(root => !isScanRootExcluded(root));
  for (const root of roots) {
    if (!path.isAbsolute(root) || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw new Error(`监控目录不存在或不可访问：${root}`);
    }
  }
  return {
    enabled: patch.enabled ?? state.config.enabled,
    roots,
    intervalMinutes: Math.max(1, Math.min(1440, Math.floor(Number(patch.intervalMinutes ?? state.config.intervalMinutes) || 5))),
    maxDepth: Math.max(1, Math.min(8, Math.floor(Number(patch.maxDepth ?? state.config.maxDepth) || 3))),
    maxDirsPerRun: Math.max(1, Math.min(200, Math.floor(Number(patch.maxDirsPerRun ?? state.config.maxDirsPerRun) || 100)))
  };
}

export function getIncrementalScanStatus(): IncrementalScanStatus {
  loadState();
  return {
    config: { ...state.config, roots: [...state.config.roots] }, running: Boolean(running),
    pendingCount: Object.keys(state.candidates).length,
    lastStartedAt: state.lastStartedAt, lastFinishedAt: state.lastFinishedAt,
    nextCheckAt,
    lastError: state.lastError
  };
}

export function updateIncrementalScanConfig(patch: Partial<IncrementalScanConfig>): IncrementalScanStatus {
  loadState();
  state.config = normalizeConfig(patch);
  state.lastError = null;
  saveState();
  schedule();
  return getIncrementalScanStatus();
}

export function listIncrementalScanCandidates(): { items: IncrementalScanCandidate[] } {
  loadState();
  const registered = new Set(listCases().flatMap(item => casePathAliases(item.rootPath)));
  const items = Object.values(state.candidates)
    .filter(entry => !casePathAliases(entry.item.absPath).some(alias => registered.has(alias))
      && fs.existsSync(entry.item.absPath)
      && !isPortableExcluded(entry.item.absPath)
      && !isCaseUnderExcludedSyncRoot(entry.item.absPath)
      && !isUnarchivedFolderPath(entry.item.absPath))
    .map(entry => ({ ...entry.item, alreadyRegisteredCaseId: null }))
    .sort((a, b) => b.discoveredAt.localeCompare(a.discoveredAt));
  return { items };
}

export function ignoreIncrementalScanCandidates(ids: string[]): IncrementalScanStatus {
  loadState();
  for (const id of ids) {
    const entry = state.candidates[id];
    if (entry) state.ignored[id] = entry.fingerprint;
    delete state.candidates[id];
  }
  saveState();
  return getIncrementalScanStatus();
}

export async function markIncrementalCandidatesRegistered(paths: string[]): Promise<void> {
  loadState();
  const registered = new Set(paths.flatMap(item => casePathAliases(item)));
  for (const [id, entry] of Object.entries(state.candidates)) {
    if (casePathAliases(entry.item.absPath).some(alias => registered.has(alias))) delete state.candidates[id];
  }
  saveState();
}

function candidateId(absPath: string): string {
  return crypto.createHash('sha256').update(absPath).digest('hex').slice(0, 24);
}

function fingerprint(directory: string): string {
  const stat = fs.statSync(directory);
  const children = fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => !entry.name.startsWith('.'))
    .map(entry => `${entry.isDirectory() ? 'd' : 'f'}:${entry.name}`)
    .sort();
  return [stat.mtimeMs, stat.size, ...children].join('|');
}

function collectDirectories(): Array<{ absPath: string; fingerprint: string; sourceRoot: string }> {
  const registered = new Set(listCases().flatMap(item => casePathAliases(item.rootPath)));
  const result: Array<{ absPath: string; fingerprint: string; sourceRoot: string }> = [];
  const queue = state.config.roots
    .filter(root => !isScanRootExcluded(root))
    .map(root => ({ absPath: fs.realpathSync(root), depth: 0, sourceRoot: root }));
  const visited = new Set<string>();
  while (queue.length && result.length < MAX_METADATA_DIRS) {
    const current = queue.shift()!;
    if (isUnarchivedFolderPath(current.absPath)) continue;
    if (visited.has(current.absPath)) continue;
    visited.add(current.absPath);
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(current.absPath, { withFileTypes: true }); } catch { continue; }
    const visible = entries.filter(entry => !entry.name.startsWith('.') && !entry.name.endsWith('.app') && entry.name !== 'node_modules');
    const directFiles = visible.some(entry => entry.isFile());
    // 监控根通常只是案件容器；它有直接文件或没有子目录时才可能本身是案件。
    const includeRoot = current.depth > 0 || directFiles || !visible.some(entry => entry.isDirectory());
    if (includeRoot) result.push({ absPath: current.absPath, fingerprint: fingerprint(current.absPath), sourceRoot: current.sourceRoot });
    if (registered.has(current.absPath) || current.depth >= state.config.maxDepth) continue;
    for (const entry of visible) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const child = path.join(current.absPath, entry.name);
      if (isUnarchivedFolderPath(child)) continue;
      queue.push({ absPath: child, depth: current.depth + 1, sourceRoot: current.sourceRoot });
    }
  }
  return result;
}

async function performCheck(classifierOverride?: AiDirClassifierFn): Promise<void> {
  loadState();
  if (!state.config.enabled || !state.config.roots.some(root => !isScanRootExcluded(root))) return;
  const currentController = new AbortController();
  controller = currentController;
  state.lastStartedAt = new Date().toISOString();
  state.lastError = null;
  saveState();
  try {
    const registered = new Set(listCases().flatMap(item => casePathAliases(item.rootPath)));
    const directories = collectDirectories();
    const changed = directories.filter(entry => {
      if (registered.has(entry.absPath) || state.ignored[candidateId(entry.absPath)] === entry.fingerprint) return false;
      const previous = state.snapshots[entry.absPath];
      if (previous === undefined) return state.initializedRoots.includes(entry.sourceRoot);
      return previous !== entry.fingerprint;
    }).slice(0, state.config.maxDirsPerRun);

    const groups = new Map<string, typeof changed>();
    for (const entry of changed) {
      const sourceRoot = entry.sourceRoot;
      if (sourceRoot) groups.set(sourceRoot, [...(groups.get(sourceRoot) || []), entry]);
    }
    for (const [sourceRoot, group] of groups) {
      const summary = await scanLocalCasesWithAi({
        rootPath: sourceRoot, maxDepth: state.config.maxDepth, maxDirs: Math.max(20, group.length),
        seedPaths: group.map(entry => entry.absPath), signal: currentController.signal, classifierOverride
      });
      const candidatesByPath = new Map(summary.cases.map(item => [path.resolve(item.absPath), item]));
      for (const entry of group) {
        const item = candidatesByPath.get(path.resolve(entry.absPath));
        if (!item || registered.has(path.resolve(item.absPath))) continue;
        const id = candidateId(item.absPath);
        state.candidates[id] = {
          fingerprint: entry.fingerprint,
          item: { ...item, id, sourceRootPath: sourceRoot, discoveredAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
        };
        delete state.ignored[id];
      }
    }
    for (const entry of directories) {
      // Uninspected overflow remains different next run; inspected directories advance the baseline.
      if (!changed.length || changed.some(item => item.absPath === entry.absPath) || registered.has(entry.absPath)) {
        state.snapshots[entry.absPath] = entry.fingerprint;
      }
    }
    state.initializedRoots = [...state.config.roots];
  } catch (error) {
    if ((error as Error)?.name !== 'AbortError') state.lastError = error instanceof Error ? error.message : String(error);
  } finally {
    state.lastFinishedAt = new Date().toISOString();
    if (controller === currentController) controller = null;
    saveState();
  }
}

export function checkIncrementalScan(classifierOverride?: AiDirClassifierFn): IncrementalScanStatus {
  loadState();
  if (!state.config.enabled || !state.config.roots.length) throw new Error('请先开启自动检查并添加至少一个监控目录');
  if (!running) running = performCheck(classifierOverride).finally(() => { running = null; schedule(); });
  return getIncrementalScanStatus();
}

function schedule(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  nextCheckAt = null;
  loadState();
  if (!state.config.enabled || !state.config.roots.length) return;
  timer = setTimeout(() => {
    try { checkIncrementalScan(); }
    catch (error) { state.lastError = error instanceof Error ? error.message : String(error); }
  }, state.config.intervalMinutes * 60000);
  timer.unref();
  nextCheckAt = new Date(Date.now() + state.config.intervalMinutes * 60000).toISOString();
}

export function startIncrementalCaseScanner(): void {
  loadState();
  schedule();
}

export async function stopIncrementalCaseScanner(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  nextCheckAt = null;
  controller?.abort();
  await running?.catch(() => undefined);
}
