import { useEffect, useState } from 'react';

export interface WorkAuthor {
  id: string;
  name: string;
}

const STORAGE_KEY = 'litigation.work-author.v1';
const CHANGE_EVENT = 'litigation:work-author-changed';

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

export function readWorkAuthor(): WorkAuthor | null {
  if (typeof window === 'undefined') return null;
  return parseWorkAuthor(window.localStorage.getItem(STORAGE_KEY));
}

export function writeWorkAuthor(author: WorkAuthor | null): void {
  if (author) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(author));
  else window.localStorage.removeItem(STORAGE_KEY);
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
}

export function useWorkAuthor(): WorkAuthor | null {
  const [author, setAuthor] = useState<WorkAuthor | null>(() => readWorkAuthor());
  useEffect(() => {
    const update = () => setAuthor(readWorkAuthor());
    window.addEventListener(CHANGE_EVENT, update);
    window.addEventListener('storage', update);
    return () => {
      window.removeEventListener(CHANGE_EVENT, update);
      window.removeEventListener('storage', update);
    };
  }, []);
  return author;
}
