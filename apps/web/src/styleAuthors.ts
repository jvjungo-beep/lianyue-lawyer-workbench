export const STYLE_AUTHORS_STORAGE_KEY = 'drafting.style.authors.v1';
export const STYLE_AUTHOR_NAME_LIMIT = 80;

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
      if (!trimmed || trimmed.length > STYLE_AUTHOR_NAME_LIMIT) continue;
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
  // 作者只允许新增、切换。不能用损坏配置的回退值或另一窗口的旧列表覆盖已有映射。
  const conflict = {
    ok: false, sessionOnly: true, listPersisted: false, activePersisted: false,
    message: '作者配置已变化或无法核对，未覆盖浏览器存储。请保留当前编辑并核对作者。',
  } as const;
  try {
    const stored = storage.getItem(key);
    const prior = stored === null ? [] : JSON.parse(stored);
    if (!Array.isArray(prior) || (!prior.length && storage.getItem(key + '.active')) ||
        prior.some(old => !state.authors.some(a => a.id === old?.id && a.name === old?.name)) ||
        state.authors.some(a => !a.name.trim() || a.name.length > STYLE_AUTHOR_NAME_LIMIT)) return conflict;
  } catch {
    return conflict;
  }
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

/** 只在用户明确保存风格时补记临时作者。已有作者不重写其他窗口的选择。 */
export function ensureStyleAuthor(storage: StyleAuthorStorage, state: StyleAuthorState) {
  try {
    const roster = storage.getItem(STYLE_AUTHORS_STORAGE_KEY);
    const active = storage.getItem(STYLE_AUTHORS_STORAGE_KEY + '.active');
    if (active && parseStyleAuthors(roster, () => '').some(a => a.id === state.activeId)) return;
  } catch {
    throw new Error('无法读取浏览器作者配置，请保留当前编辑，恢复存储后重试。');
  }
  const result = saveStyleAuthors(storage, state);
  if (!result.ok) throw new Error(result.message + '风格版本尚未保存。');
}
