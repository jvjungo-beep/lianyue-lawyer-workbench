export type AgentRunStatus = 'running' | 'cancelling' | 'done' | 'failed' | 'cancelled';
export type AgentRunTerminalStatus = Extract<AgentRunStatus, 'done' | 'failed' | 'cancelled'>;
export type AgentRunControlCode =
  | 'AGENT_RUN_CANCELLED'
  | 'AGENT_RUN_TIMEOUT'
  | 'AGENT_RUN_IDLE_TIMEOUT'
  | 'AGENT_RUN_DISCONNECTED'
  | 'AGENT_RUN_SHUTDOWN'
  | 'AGENT_RUN_FAILED';

/** A deliberate control-flow termination. These errors must never trigger a second engine fallback. */
export class AgentRunControlError extends Error {
  readonly code: AgentRunControlCode;
  readonly terminalStatus: Extract<AgentRunTerminalStatus, 'failed' | 'cancelled'>;

  constructor(
    code: AgentRunControlCode,
    message: string,
    terminalStatus: Extract<AgentRunTerminalStatus, 'failed' | 'cancelled'> =
      code === 'AGENT_RUN_TIMEOUT' || code === 'AGENT_RUN_IDLE_TIMEOUT' || code === 'AGENT_RUN_FAILED'
        ? 'failed'
        : 'cancelled'
  ) {
    super(message);
    this.name = 'AgentRunControlError';
    this.code = code;
    this.terminalStatus = terminalStatus;
  }
}

export function getAgentRunControlError(error: unknown): AgentRunControlError | null {
  return error instanceof AgentRunControlError ? error : null;
}

export function isAgentRunControlError(error: unknown): error is AgentRunControlError {
  return getAgentRunControlError(error) !== null;
}

export function agentRunControlErrorFromSignal(signal: AbortSignal): AgentRunControlError {
  const controlled = getAgentRunControlError(signal.reason);
  if (controlled) return controlled;
  const reason = signal.reason instanceof Error ? signal.reason.message : typeof signal.reason === 'string' ? signal.reason : '';
  return new AgentRunControlError('AGENT_RUN_CANCELLED', reason || '任务已取消');
}

export function throwIfAgentRunAborted(signal: AbortSignal): void {
  if (signal.aborted) throw agentRunControlErrorFromSignal(signal);
}

export interface AgentRunRecord {
  taskId: string;
  caseId: string;
  status: AgentRunStatus;
  currentStatus?: string;
  reason?: string;
  errorCode?: AgentRunControlCode;
  startedAt: string;
  updatedAt: string;
  lastHeartbeatAt: string;
  completedAt?: string;
}

export interface AgentRunTransition {
  record: AgentRunRecord | null;
  /** True only for the call that performed this state transition. */
  changed: boolean;
  /** True when the task was already in a terminal state. */
  alreadyTerminal: boolean;
}

export type AgentRunCleanup = (reason: AgentRunControlError) => void | Promise<void>;

interface CleanupEntry {
  callback: AgentRunCleanup;
  promise?: Promise<void>;
}

interface RegistryEntry {
  record: AgentRunRecord;
  controller: AbortController;
  cleanups: Set<CleanupEntry>;
  requestedTerminalStatus?: 'failed' | 'cancelled';
  abortError?: AgentRunControlError;
  externalSignal?: AbortSignal;
  externalAbortListener?: () => void;
}

export interface RegisteredAgentRun {
  taskId: string;
  caseId: string;
  signal: AbortSignal;
  heartbeat: (currentStatus?: string) => AgentRunTransition;
  finish: (
    status: AgentRunTerminalStatus,
    details?: { reason?: string; error?: unknown }
  ) => AgentRunTransition;
  cancel: (reason?: string) => AgentRunTransition;
}

export interface AgentRunAbortOptions {
  reason?: string;
  code?: AgentRunControlCode;
  terminalStatus?: 'failed' | 'cancelled';
  error?: unknown;
}

const runs = new Map<string, RegistryEntry>();
const MAX_RETAINED_TERMINAL_RUNS = 500;

function nowIso(): string {
  return new Date().toISOString();
}

function isTerminal(status: AgentRunStatus): status is AgentRunTerminalStatus {
  return status === 'done' || status === 'failed' || status === 'cancelled';
}

function snapshot(entry: RegistryEntry): AgentRunRecord {
  return { ...entry.record };
}

function transition(entry: RegistryEntry | undefined, changed = false): AgentRunTransition {
  return {
    record: entry ? snapshot(entry) : null,
    changed,
    alreadyTerminal: entry ? isTerminal(entry.record.status) : false
  };
}

function pruneTerminalRuns(): void {
  if (runs.size <= MAX_RETAINED_TERMINAL_RUNS) return;
  const terminal = Array.from(runs.values())
    .filter((entry) => isTerminal(entry.record.status))
    .sort((a, b) => (a.record.completedAt || '').localeCompare(b.record.completedAt || ''));
  for (const entry of terminal) {
    if (runs.size <= MAX_RETAINED_TERMINAL_RUNS) break;
    runs.delete(entry.record.taskId);
  }
}

function controlErrorForAbort(entry: RegistryEntry, options: AgentRunAbortOptions): AgentRunControlError {
  const supplied = getAgentRunControlError(options.error);
  if (supplied) return supplied;
  const terminalStatus = options.terminalStatus || 'cancelled';
  const code = options.code || (terminalStatus === 'failed' ? 'AGENT_RUN_FAILED' : 'AGENT_RUN_CANCELLED');
  return new AgentRunControlError(code, options.reason || (terminalStatus === 'failed' ? '任务已中断' : '任务已取消'), terminalStatus);
}

function startCleanup(entry: RegistryEntry, cleanup: CleanupEntry): void {
  if (cleanup.promise || !entry.abortError) return;
  const reason = entry.abortError;
  // Delete the runtime from its owner pool synchronously in the callback. The
  // promise is retained for graceful shutdown, but cleanup failures cannot
  // resurrect or re-complete an already cancelled task.
  cleanup.promise = Promise.resolve()
    .then(() => cleanup.callback(reason))
    .catch((error) => {
      console.error(
        `[agentRunRegistry] ${entry.record.taskId} 清理失败：${error instanceof Error ? error.message : String(error)}`
      );
    });
}

function startAllCleanups(entry: RegistryEntry): void {
  for (const cleanup of entry.cleanups) startCleanup(entry, cleanup);
}

function detachExternalSignal(entry: RegistryEntry): void {
  if (entry.externalSignal && entry.externalAbortListener) {
    entry.externalSignal.removeEventListener('abort', entry.externalAbortListener);
  }
  entry.externalSignal = undefined;
  entry.externalAbortListener = undefined;
}

/** Internal/general abort entry point used by total and idle timeout guards. */
export function abortAgentRun(taskId: string, options: AgentRunAbortOptions = {}): AgentRunTransition {
  const entry = runs.get(taskId);
  if (!entry || isTerminal(entry.record.status) || entry.record.status === 'cancelling') {
    return transition(entry);
  }

  const abortError = controlErrorForAbort(entry, options);
  entry.abortError = abortError;
  entry.requestedTerminalStatus = abortError.terminalStatus;
  entry.record.status = 'cancelling';
  entry.record.reason = abortError.message;
  entry.record.errorCode = abortError.code;
  entry.record.updatedAt = nowIso();
  entry.controller.abort(abortError);
  startAllCleanups(entry);
  return transition(entry, true);
}

export function cancelAgentRun(
  taskId: string,
  options: string | { reason?: string; code?: 'AGENT_RUN_CANCELLED' | 'AGENT_RUN_DISCONNECTED' | 'AGENT_RUN_SHUTDOWN' } = {}
): AgentRunTransition {
  const normalized = typeof options === 'string' ? { reason: options } : options;
  return abortAgentRun(taskId, {
    reason: normalized.reason || '用户停止本次处理',
    code: normalized.code || 'AGENT_RUN_CANCELLED',
    terminalStatus: 'cancelled'
  });
}

export function registerAgentRun(input: {
  taskId: string;
  caseId: string;
  signal?: AbortSignal;
  currentStatus?: string;
}): RegisteredAgentRun {
  if (!input.taskId.trim()) throw new Error('taskId 不能为空');
  if (!input.caseId.trim()) throw new Error('caseId 不能为空');
  if (runs.has(input.taskId)) throw new Error(`任务 ${input.taskId} 已登记，不能重复使用 taskId`);

  const timestamp = nowIso();
  const entry: RegistryEntry = {
    record: {
      taskId: input.taskId,
      caseId: input.caseId,
      status: 'running',
      currentStatus: input.currentStatus,
      startedAt: timestamp,
      updatedAt: timestamp,
      lastHeartbeatAt: timestamp
    },
    controller: new AbortController(),
    cleanups: new Set()
  };
  runs.set(input.taskId, entry);
  pruneTerminalRuns();

  if (input.signal) {
    entry.externalSignal = input.signal;
    entry.externalAbortListener = () => {
      const reason = agentRunControlErrorFromSignal(input.signal!);
      abortAgentRun(input.taskId, { error: reason });
    };
    if (input.signal.aborted) entry.externalAbortListener();
    else input.signal.addEventListener('abort', entry.externalAbortListener, { once: true });
  }

  return {
    taskId: input.taskId,
    caseId: input.caseId,
    signal: entry.controller.signal,
    heartbeat: (currentStatus) => heartbeatAgentRun(input.taskId, currentStatus),
    finish: (status, details) => finishAgentRun(input.taskId, status, details),
    cancel: (reason) => cancelAgentRun(input.taskId, reason)
  };
}

export function heartbeatAgentRun(taskId: string, currentStatus?: string): AgentRunTransition {
  const entry = runs.get(taskId);
  if (!entry || isTerminal(entry.record.status)) return transition(entry);
  const timestamp = nowIso();
  entry.record.lastHeartbeatAt = timestamp;
  entry.record.updatedAt = timestamp;
  if (currentStatus !== undefined) entry.record.currentStatus = currentStatus;
  return transition(entry, true);
}

export function finishAgentRun(
  taskId: string,
  status: AgentRunTerminalStatus,
  details: { reason?: string; error?: unknown } = {}
): AgentRunTransition {
  const entry = runs.get(taskId);
  if (!entry || isTerminal(entry.record.status)) return transition(entry);

  const controlled = getAgentRunControlError(details.error);
  if (controlled && !entry.abortError) {
    entry.abortError = controlled;
    entry.requestedTerminalStatus = controlled.terminalStatus;
  }
  const finalStatus = entry.requestedTerminalStatus || (entry.record.status === 'cancelling' ? 'cancelled' : status);
  const timestamp = nowIso();
  entry.record.status = finalStatus;
  entry.record.reason = entry.record.reason || details.reason || controlled?.message;
  entry.record.errorCode = entry.record.errorCode || controlled?.code;
  entry.record.updatedAt = timestamp;
  entry.record.completedAt = timestamp;
  detachExternalSignal(entry);

  if (finalStatus === 'done') entry.cleanups.clear();
  else {
    if (!entry.abortError) {
      entry.abortError = new AgentRunControlError(
        finalStatus === 'cancelled' ? 'AGENT_RUN_CANCELLED' : 'AGENT_RUN_FAILED',
        entry.record.reason || (finalStatus === 'cancelled' ? '任务已取消' : '任务失败'),
        finalStatus
      );
    }
    startAllCleanups(entry);
  }
  pruneTerminalRuns();
  return transition(entry, true);
}

/**
 * Register runtime teardown after asynchronous harness acquisition. If cancel
 * won the race before acquisition completed, the cleanup is invoked immediately.
 */
export function setAgentRunCleanup(taskId: string, callback: AgentRunCleanup): () => void {
  const entry = runs.get(taskId);
  if (!entry || entry.record.status === 'done') return () => {};
  const cleanup: CleanupEntry = { callback };
  entry.cleanups.add(cleanup);
  if (entry.abortError) startCleanup(entry, cleanup);
  return () => {
    if (!cleanup.promise) entry.cleanups.delete(cleanup);
  };
}

export function getAgentRun(taskId: string): AgentRunRecord | null {
  const entry = runs.get(taskId);
  return entry ? snapshot(entry) : null;
}

export function listActiveAgentRuns(caseId?: string): AgentRunRecord[] {
  return Array.from(runs.values())
    .filter((entry) => !isTerminal(entry.record.status) && (!caseId || entry.record.caseId === caseId))
    .map(snapshot);
}

export function listActiveAgentRunIds(): string[] {
  return listActiveAgentRuns().map((run) => run.taskId);
}

export function cancelAgentRunsForCase(caseId: string, reason = '案件任务已停止'): AgentRunTransition[] {
  return listActiveAgentRuns(caseId).map((run) => cancelAgentRun(run.taskId, reason));
}

export function waitForAgentRunCleanup(taskId: string): Promise<void> {
  const entry = runs.get(taskId);
  if (!entry) return Promise.resolve();
  startAllCleanups(entry);
  return Promise.all(Array.from(entry.cleanups, (cleanup) => cleanup.promise || Promise.resolve())).then(() => undefined);
}

/** Cancel all in-flight work and await registered runtime teardown during service shutdown. */
export async function closeAllAgentRuns(reason = '服务关闭，任务已中断'): Promise<void> {
  const active = listActiveAgentRuns();
  for (const run of active) {
    cancelAgentRun(run.taskId, { reason, code: 'AGENT_RUN_SHUTDOWN' });
    finishAgentRun(run.taskId, 'cancelled', { reason });
  }
  await Promise.all(active.map((run) => waitForAgentRunCleanup(run.taskId)));
}
