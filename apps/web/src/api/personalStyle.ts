import { req } from './client';
import type { Profile } from '../personalStyle';
const base = '/api/drafting/styles/';
function post<T>(name: string, data: unknown) {
  return req<T>(base + name, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}
export const styleApi = {
  read: (owner: string, kind: string, version?: number) =>
    post<{ latest: number; profile: Profile }>('read', { owner, kind, version }),
  save: (owner: string, kind: string, version: number, profile: Profile) =>
    post<{ latest: number }>('save', { owner, kind, version, profile, confirmed: true }),
  legacy: (file: File) => {
    const body = new FormData();
    body.append('file', file, 'reference.doc');
    return req<{ text: string }>(base + 'legacy', { method: 'POST', body });
  },
};
