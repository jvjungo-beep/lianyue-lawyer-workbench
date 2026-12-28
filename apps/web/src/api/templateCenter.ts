import type { DraftingTemplateDocType } from '@litigation/shared';
import { req, reqBlob } from './client';
const base = '/api/drafting/templates';
export type Item = {
  id: string;
  name: string;
  category: string;
  count: number;
  docType: DraftingTemplateDocType;
  /** 读取原件时识别的不可整段替换行，不写回模板库。 */
  fieldOnlyRows?: number[];
};
export const templateCenter = {
  list: () => req<Item[]>(base),
  read: (id: string) => req<{ lines: string[]; fieldOnlyRows?: number[] }>(base + '/' + id),
  add(file: File, category: string, docType?: DraftingTemplateDocType) {
    const body = new FormData();
    body.append('file', file);
    const query = new URLSearchParams({ category });
    if (docType !== undefined) query.set('docType', docType);
    return req<{ added: boolean; id: string; docType: DraftingTemplateDocType }>(base + '?' + query, {
      method: 'POST',
      body,
    });
  },
  async word(item: Item, values: string[], parties: Record<string, string[]> = {}) {
    const blob = await reqBlob(base + '/' + item.id + '/word', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values, parties }),
    });
    return new File([blob], item.name + '-内部草稿.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
  },
};
