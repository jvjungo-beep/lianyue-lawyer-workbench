import { req } from './client';
import type { Letter } from '../drafting';
export type Entry = { id: string; version: number; title: string; time: string };
const base = '/api/drafting/';
function post<T>(op: string, data: unknown) {
  return req<T>(base + op, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}
export const draftingApi = {
  list: (scope: string) =>
    post<{ items: Entry[]; template: boolean; docs: { name: string; id: string }[] }>('list', { scope }),
  read: (scope: string, id: string, version: number) =>
    post<{ time: string; data: Letter }>('read', { scope, id, version }),
  save: (scope: string, id: string, version: number, data: Letter) =>
    post<{ version: number }>('save', { scope, id, version, data }),
  source: (scope: string, docId: string) => post<{ text: string }>('source', { scope, docId }),
  upload: (file: File) => {
    const body = new FormData();
    body.append('file', file);
    return req<{ text: string }>(base + 'upload', { method: 'POST', body });
  },
  assist: (mode: 'compose' | 'extract' | 'rewrite', text: string, instruction: string) =>
    post<{ text: string }>('assist', { mode, text, instruction, consent: true }),
  async word(body: string) {
    const res = await fetch(base + 'export', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Litigation-Workbench': '1',
        'X-Litigation-Direct-User': '1',
      },
      body: JSON.stringify({ body }),
    });
    if (!res.ok) throw Error('导出失败，请检查本机模板及正文长度。');
    return res.blob();
  },
  async download(body: string) {
    const blob = await draftingApi.word(body);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '律师函-内部草稿-' + Date.now() + '.docx';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  },
};
