import type {
  DraftingTemplateDocType,
  LendingRuleInput,
  LendingRulePreview,
  LendingTrialPreview,
  LendingTrialRequest,
} from '@litigation/shared';
import { req, reqBlob } from './client';
const base = '/api/drafting/templates';
export type Item = {
  id: string;
  name: string;
  category: string;
  count: number;
  docType: DraftingTemplateDocType;
};
const trialUrl = '/api/drafting/lending-trial';
function trialPost(input: LendingTrialRequest | LendingRuleInput, signal?: AbortSignal): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  };
}

export const templateCenter = {
  previewLendingRules: (input: LendingRuleInput, signal: AbortSignal) =>
    req<LendingRulePreview>('/api/drafting/lending-rules/preview', trialPost(input, signal)),
  lendingRules: async (input: LendingRuleInput, signal?: AbortSignal) => {
    const file = await reqBlob('/api/drafting/lending-rules', trialPost(input, signal));
    if (!file.size || file.type.split(';')[0] !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      throw new Error('未收到有效的规则试填 Word，请重新核对。');
    }
    return file;
  },
  previewLendingTrial: (input: LendingTrialRequest, signal: AbortSignal) =>
    req<LendingTrialPreview>(trialUrl + '/preview', trialPost(input, signal)),
  lendingTrial: async (input: LendingTrialRequest, signal?: AbortSignal) => {
    const file = await reqBlob(trialUrl, trialPost(input, signal));
    if (!file.size || file.type.split(';')[0] !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      throw new Error('未收到有效的 Word 样张，请重新核对。');
    }
    return file;
  },
  list: () => req<Item[]>(base),
  read: (id: string) => req<{ lines: string[] }>(base + '/' + id),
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
