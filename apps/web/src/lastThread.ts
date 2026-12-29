export interface LastThreadPreference {
  ownerKey: string;
  caseId: string;
  channel: 'assistant' | 'todos_logs';
  threadId: string;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function keyOf(input: Omit<LastThreadPreference, 'threadId'>): string {
  return `litigation.last-thread.v1:${input.ownerKey}:${input.caseId}:${input.channel}`;
}

function defaultStorage(): StorageLike | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

export function readLastThread(input: Omit<LastThreadPreference, 'threadId'>, storage = defaultStorage()): LastThreadPreference | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(keyOf(input));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastThreadPreference>;
    if (parsed.ownerKey !== input.ownerKey || parsed.caseId !== input.caseId || parsed.channel !== input.channel || typeof parsed.threadId !== 'string') return null;
    return parsed as LastThreadPreference;
  } catch { return null; }
}

export function rememberLastThread(input: LastThreadPreference, storage = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(keyOf(input), JSON.stringify({ version: 1, ...input }));
    return true;
  } catch { return false; }
}

export function clearLastThread(input: Omit<LastThreadPreference, 'threadId'>, storage = defaultStorage()): void {
  try { storage?.removeItem(keyOf(input)); } catch { /* memory selection remains */ }
}

export function chooseInitialThread(input: {
  explicitThreadId?: string;
  rememberedThreadId?: string;
  availableThreadIds: string[];
}): string {
  if (input.explicitThreadId) return input.explicitThreadId;
  if (input.rememberedThreadId && (input.rememberedThreadId === 'default' || input.availableThreadIds.includes(input.rememberedThreadId))) return input.rememberedThreadId;
  return input.availableThreadIds[0] || 'default';
}

export function resolveLastThread(input: Parameters<typeof chooseInitialThread>[0]) {
  const unavailable = (id?: string) => Boolean(id && id !== 'default' && !input.availableThreadIds.includes(id));
  if (unavailable(input.explicitThreadId)) throw new Error('原会话已删除或不可用');
  return { threadId: chooseInitialThread(input), expired: !input.explicitThreadId && unavailable(input.rememberedThreadId) };
}
