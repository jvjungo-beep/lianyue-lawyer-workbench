import { useEffect, useState } from 'react';

export interface WorkAuthor {
  id: string;
  name: string;
}

const STORAGE_KEY = 'litigation.work-author.v1';
const CHANGE_EVENT = 'litigation:work-author-changed';
export const AUTHOR_CHANGE_PENDING_EVENT = 'litigation:work-author-change-pending';

let cachedWindow: Window | undefined;
let cachedAuthor: WorkAuthor | null | undefined;
let pendingExternalAuthor: WorkAuthor | null | undefined;
const authorDirtyGuards = new Set<() => boolean>();

export function parseWorkAuthor(raw: string | null): WorkAuthor | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<WorkAuthor>;
    if (typeof value.id !== 'string' || !value.id.trim() || typeof value.name !== 'string' || !value.name.trim()) return null;
    return { id: value.id, name: value.name };
  } catch {
    return null;
  }
}

/** 由离开守卫/输入草稿注册：存在未保存内容时，跨标签切换必须暂停。 */
export function registerWorkAuthorDirtyGuard(guard: () => boolean): () => void {
  authorDirtyGuards.add(guard);
  return () => { authorDirtyGuards.delete(guard); };
}

export function hasPendingExternalWorkAuthor(): boolean {
  return pendingExternalAuthor !== undefined;
}

function currentWindow(): Window | undefined {
  return typeof window === 'undefined' ? undefined : window;
}

function syncWindowCache(): Window | undefined {
  const win = currentWindow();
  if (win !== cachedWindow) {
    cachedWindow = win;
    cachedAuthor = undefined;
    pendingExternalAuthor = undefined;
  }
  return win;
}

function sameAuthor(left: WorkAuthor | null, right: WorkAuthor | null): boolean {
  return (left?.id || '') === (right?.id || '') && (left?.name || '') === (right?.name || '');
}

function dispatchChange(win: Window | undefined, eventName = CHANGE_EVENT): void {
  if (win && typeof win.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
    win.dispatchEvent(new CustomEvent(eventName));
  }
}

/**
 * 当前标签页生效的工作署名。
 * 同标签受控切换后立即生效；其他标签写入 localStorage 时，只有在没有未保存内容时才应用，
 * 否则保持旧身份，避免旧编辑器以新署名补写旧稿。
 */
export function readWorkAuthor(): WorkAuthor | null {
  const win = syncWindowCache();
  if (cachedAuthor !== undefined) return cachedAuthor;
  if (!win) return null;
  try {
    cachedAuthor = parseWorkAuthor(win.localStorage.getItem(STORAGE_KEY));
  } catch {
    cachedAuthor = null;
  }
  return cachedAuthor;
}

export function writeWorkAuthor(author: WorkAuthor | null): void {
  const win = syncWindowCache();
  if (win) {
    if (author) win.localStorage.setItem(STORAGE_KEY, JSON.stringify(author));
    else win.localStorage.removeItem(STORAGE_KEY);
  }
  cachedAuthor = author;
  pendingExternalAuthor = undefined;
  dispatchChange(win);
}

type AuthorSubscriber = (author: WorkAuthor | null) => void;
const authorSubscribers = new Set<AuthorSubscriber>();
let sharedAuthorListenerRefs = 0;
let sharedAuthorBoundWindow: Window | undefined;

function notifyAuthorSubscribers(): void {
  const value = readWorkAuthor();
  for (const subscriber of [...authorSubscribers]) {
    try { subscriber(value); } catch { /* 单个订阅者异常不影响其他订阅者 */ }
  }
}

function syncAuthorFromStorage(): void {
  const win = syncWindowCache();
  try {
    cachedAuthor = win ? parseWorkAuthor(win.localStorage.getItem(STORAGE_KEY)) : null;
  } catch {
    cachedAuthor = null;
  }
  pendingExternalAuthor = undefined;
  notifyAuthorSubscribers();
}

function handleSharedChangeEvent(): void {
  // 同标签显式派发 CHANGE_EVENT（旧脚本/受控写入）以当前 localStorage 为准同步；
  // 跨标签 storage 事件仍走 applyExternalWorkAuthor 的脏编辑器保护。
  syncAuthorFromStorage();
}

function handleSharedStorageEvent(event: StorageEvent): void {
  const win = currentWindow();
  if (!win) return;
  if (event.storageArea && event.storageArea !== win.localStorage) return;
  if (event.key !== null && event.key !== STORAGE_KEY) return;
  let next: WorkAuthor | null;
  if (event.key === null) {
    try {
      next = parseWorkAuthor(win.localStorage.getItem(STORAGE_KEY));
    } catch {
      next = null;
    }
  } else {
    next = parseWorkAuthor(event.newValue);
  }
  applyExternalWorkAuthor(next);
}

function unbindSharedAuthorListeners(): void {
  const win = sharedAuthorBoundWindow;
  sharedAuthorBoundWindow = undefined;
  if (!win) return;
  win.removeEventListener(CHANGE_EVENT, handleSharedChangeEvent);
  win.removeEventListener('storage', handleSharedStorageEvent);
}

function bindSharedAuthorListeners(win: Window): void {
  if (sharedAuthorBoundWindow === win) return;
  if (sharedAuthorBoundWindow) unbindSharedAuthorListeners();
  sharedAuthorBoundWindow = win;
  win.addEventListener(CHANGE_EVENT, handleSharedChangeEvent);
  win.addEventListener('storage', handleSharedStorageEvent);
}

function applyExternalWorkAuthor(next: WorkAuthor | null): boolean {
  const win = syncWindowCache();
  const current = readWorkAuthor();
  if (sameAuthor(current, next)) {
    pendingExternalAuthor = undefined;
    return true;
  }
  const hasDirty = [...authorDirtyGuards].some((guard) => {
    try { return guard(); } catch { return true; }
  });
  if (hasDirty) {
    pendingExternalAuthor = next;
    dispatchChange(win, AUTHOR_CHANGE_PENDING_EVENT);
    return false;
  }
  cachedAuthor = next;
  pendingExternalAuthor = undefined;
  notifyAuthorSubscribers();
  return true;
}

export function useWorkAuthor(): WorkAuthor | null {
  const [author, setAuthor] = useState<WorkAuthor | null>(() => readWorkAuthor());
  useEffect(() => {
    const win = currentWindow();
    if (!win) return;
    const subscriber: AuthorSubscriber = (next) => setAuthor(next);
    authorSubscribers.add(subscriber);
    sharedAuthorListenerRefs += 1;
    bindSharedAuthorListeners(win);
    setAuthor(readWorkAuthor());
    return () => {
      authorSubscribers.delete(subscriber);
      sharedAuthorListenerRefs = Math.max(0, sharedAuthorListenerRefs - 1);
      if (sharedAuthorListenerRefs === 0) unbindSharedAuthorListeners();
    };
  }, []);
  return author;
}

/** 仅测试使用：清除内存中的活动身份缓存。 */
export function resetWorkAuthorCacheForTests(): void {
  unbindSharedAuthorListeners();
  sharedAuthorListenerRefs = 0;
  authorSubscribers.clear();
  cachedWindow = undefined;
  cachedAuthor = undefined;
  pendingExternalAuthor = undefined;
  authorDirtyGuards.clear();
}

export { STORAGE_KEY as WORK_AUTHOR_STORAGE_KEY };
