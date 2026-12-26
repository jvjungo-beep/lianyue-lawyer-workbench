/**
 * 对话输入草稿：按 用户 + 案件 + 会话 + 编辑实例 隔离保存在本机私有存储。
 * 每次输入递增 draftRevision；只有收到持久化回执才视为已存本机；旧结果只能标记捕获版本已提交。
 */
export interface CommandDraft {
  draftId: string;
  ownerKey: string;
  caseId: string;
  threadId: string;
  text: string;
  revision: number;
  updatedAt: string;
}

const PREFIX = 'litigation.commandDraft.v2:';

export function commandDraftKey(ownerKey: string, caseId: string, threadId?: string): string {
  return `${PREFIX}${ownerKey}:${caseId}:${threadId || 'default'}`;
}

export function commandDraftId(ownerKey: string, caseId: string, threadId?: string): string {
  return `command:${ownerKey}:${caseId}:${threadId || 'default'}`;
}

function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readCommandDraft(key: string): CommandDraft | null {
  const storage = safeStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CommandDraft>;
    if (typeof parsed.text !== 'string' || typeof parsed.revision !== 'number' || typeof parsed.draftId !== 'string') {
      return null;
    }
    return {
      draftId: parsed.draftId,
      ownerKey: typeof parsed.ownerKey === 'string' ? parsed.ownerKey : '',
      caseId: typeof parsed.caseId === 'string' ? parsed.caseId : '',
      threadId: typeof parsed.threadId === 'string' ? parsed.threadId : 'default',
      text: parsed.text,
      revision: parsed.revision,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : ''
    };
  } catch {
    return null;
  }
}

/** 保存草稿并返回持久化回执；空文本清除本地草稿。 */
export function writeCommandDraft(input: {
  key: string;
  draftId: string;
  ownerKey: string;
  caseId: string;
  threadId?: string;
  text: string;
  previous?: CommandDraft | null;
}): CommandDraft | null {
  const storage = safeStorage();
  if (!storage) return null;
  try {
    if (!input.text) {
      storage.removeItem(input.key);
      return null;
    }
    const next: CommandDraft = {
      draftId: input.draftId,
      ownerKey: input.ownerKey,
      caseId: input.caseId,
      threadId: input.threadId || 'default',
      text: input.text,
      revision: (input.previous?.revision || 0) + 1,
      updatedAt: new Date().toISOString()
    };
    storage.setItem(input.key, JSON.stringify(next));
    return next;
  } catch {
    return null;
  }
}

/**
 * 只有在草稿仍等于捕获版本与原文时才清除；同案另一窗口的不同原文即使版本号相同也不得被旧结果删除。
 */
export function clearCommandDraftIfRevision(key: string, expectedRevision: number, expectedText?: string): boolean {
  const storage = safeStorage();
  if (!storage) return false;
  try {
    const current = readCommandDraft(key);
    if (!current || current.revision !== expectedRevision) return false;
    if (expectedText !== undefined && current.text !== expectedText) return false;
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function commandDraftOwnerKey(): string {
  if (typeof window === 'undefined') return 'unattributed';
  try {
    const raw = window.localStorage.getItem('litigation.work-author.v1');
    if (raw) {
      const parsed = JSON.parse(raw) as { id?: unknown };
      if (typeof parsed.id === 'string' && parsed.id.trim()) return parsed.id;
    }
  } catch {
    // ignore
  }
  // 未署名使用独立空间，不自动归给下一位登录者。
  return 'unattributed';
}


export function commandCardsKey(draftKey: string): string {
  return `litigation.commandCards.v2:${draftKey}`;
}

export function readStoredCommandCards<T>(key: string): T[] {
  const storage = safeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed as T[] : [];
  } catch {
    return [];
  }
}

export function writeStoredCommandCards<T>(key: string, cards: T[]): boolean {
  const storage = safeStorage();
  if (!storage) return false;
  try {
    if (cards.length === 0) {
      storage.removeItem(key);
      return true;
    }
    storage.setItem(key, JSON.stringify(cards));
    // 读回校验成功才算卡片已持久化。
    const readBack = storage.getItem(key);
    return Boolean(readBack && Array.isArray(JSON.parse(readBack)));
  } catch {
    return false;
  }
}
