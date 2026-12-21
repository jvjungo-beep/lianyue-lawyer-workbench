export const STYLE_AUTHORS_STORAGE_KEY = 'drafting.style.authors.v1';

export type StyleAuthor = { id: string; name: string };
export type StyleAuthorState = { authors: StyleAuthor[]; activeId: string };
export type StyleAuthorLoadResult = StyleAuthorState & { readError: boolean };
export type StyleAuthorSaveResult =
  | { ok: true; sessionOnly: false }
  | {
      ok: false;
      sessionOnly: true;
      listPersisted: boolean;
      activePersisted: boolean;
      message: string;
    };
export interface StyleAuthorStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

type LoadOptions = { key?: string; createId?: () => string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const browserUuid = () => globalThis.crypto.randomUUID();

/** Parse without touching storage; a missing/corrupt roster gets one in-memory default author. */
export function parseStyleAuthors(raw: string | null, createId: () => string = browserUuid): StyleAuthor[] {
  let value: unknown;
  try {
    value = raw === null ? null : JSON.parse(raw);
  } catch {
    value = null;
  }
  const authors: StyleAuthor[] = [];
  const seen = new Set<string>();
  if (Array.isArray(value)) {
    for (const candidate of value) {
      if (!candidate || typeof candidate !== 'object') continue;
      const { id, name } = candidate as Record<string, unknown>;
      if (typeof id !== 'string' || !uuid.test(id) || seen.has(id) || typeof name !== 'string') continue;
      const trimmed = name.trim();
      if (!trimmed || trimmed.length > 80) continue;
      seen.add(id);
      authors.push({ id, name: trimmed });
    }
  }
  return authors.length ? authors : [{ id: createId(), name: '我的风格' }];
}

function activeValue(raw: string | null): string {
  if (!raw) return '';
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'string' ? parsed : raw;
  } catch {
    return raw;
  }
}

/** Safe for useState initialization: this function never writes or repairs localStorage. */
export function loadStyleAuthors(storage: StyleAuthorStorage, options: LoadOptions = {}): StyleAuthorLoadResult {
  const key = options.key || STYLE_AUTHORS_STORAGE_KEY;
  let roster: string | null = null;
  let active: string | null = null;
  let readError = false;
  try {
    roster = storage.getItem(key);
  } catch {
    readError = true;
  }
  try {
    active = storage.getItem(key + '.active');
  } catch {
    readError = true;
  }
  const authors = parseStyleAuthors(roster, options.createId);
  const requested = activeValue(active);
  return {
    authors,
    activeId: authors.some((author) => author.id === requested) ? requested : authors[0].id,
    readError,
  };
}

/** Explicit action/effect only; failures leave the in-memory state usable for this session. */
export function saveStyleAuthors(
  storage: StyleAuthorStorage,
  state: StyleAuthorState,
  key = STYLE_AUTHORS_STORAGE_KEY,
): StyleAuthorSaveResult {
  try {
    storage.setItem(key, JSON.stringify(state.authors));
  } catch {
    return {
      ok: false,
      sessionOnly: true,
      listPersisted: false,
      activePersisted: false,
      message: '无法写入浏览器存储，本次作者及选择变更仅在本次会话有效。',
    };
  }
  try {
    storage.setItem(key + '.active', state.activeId);
    return { ok: true, sessionOnly: false };
  } catch {
    return {
      ok: false,
      sessionOnly: true,
      listPersisted: true,
      activePersisted: false,
      message: '作者列表已保存；当前作者选择仅在本次会话有效。',
    };
  }
}
