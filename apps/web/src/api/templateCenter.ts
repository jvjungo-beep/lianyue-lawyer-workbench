import type {
  DraftingTemplateDocType,
  LendingRuleInput,
  LendingRulePreview,
  LendingTrialPreview,
  LendingTrialRequest,
  RehearsalInput,
  RehearsalList,
  RehearsalRecord,
  RehearsalReview,
} from '@litigation/shared';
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
const trialUrl = '/api/drafting/lending-trial';
const rehearsalUrl = '/api/drafting/lending-rehearsal/';
function jsonPost(input: unknown, signal?: AbortSignal): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  };
}

export const templateCenter = {
  previewLendingRules: (input: LendingRuleInput, signal: AbortSignal) =>
    req<LendingRulePreview>('/api/drafting/lending-rules/preview', jsonPost(input, signal)),
  lendingRules: async (input: LendingRuleInput, signal?: AbortSignal) => {
    const file = await reqBlob('/api/drafting/lending-rules', jsonPost(input, signal));
    if (!file.size || file.type.split(';')[0] !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      throw new Error('未收到有效的规则试填 Word，请重新核对。');
    }
    return file;
  },
  previewLendingTrial: (input: LendingTrialRequest, signal: AbortSignal) =>
    req<LendingTrialPreview>(trialUrl + '/preview', jsonPost(input, signal)),
  lendingTrial: async (input: LendingTrialRequest, signal?: AbortSignal) => {
    const file = await reqBlob(trialUrl, jsonPost(input, signal));
    if (!file.size || file.type.split(';')[0] !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      throw new Error('未收到有效的 Word 样张，请重新核对。');
    }
    return file;
  },
  previewLendingRehearsal: (input: RehearsalInput, signal: AbortSignal) =>
    req<RehearsalReview>(rehearsalUrl + 'preview', jsonPost(input, signal)),
  saveLendingRehearsal: (operationId: string, input: RehearsalInput, signal?: AbortSignal) =>
    req<RehearsalRecord>(rehearsalUrl + 'save', jsonPost({ operationId, input }, signal)),
  listLendingRehearsals: (signal?: AbortSignal) =>
    req<RehearsalList>(rehearsalUrl + 'list', jsonPost({}, signal)),
  readLendingRehearsal: (id: string, signal?: AbortSignal) =>
    req<RehearsalRecord>(rehearsalUrl + 'read', jsonPost({ id }, signal)),
  lendingRehearsalWord: async (id: string, signal?: AbortSignal) => {
    const file = await reqBlob(rehearsalUrl + 'word', jsonPost({ id }, signal));
    if (!file.size || file.type.split(';')[0] !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      throw new Error('该本机版本没有可用的虚拟 Word 原稿。');
    }
    return file;
  },
  replayLendingRehearsal: (operationId: string, id: string, signal?: AbortSignal) =>
    req<RehearsalRecord>(rehearsalUrl + 'replay', jsonPost({ operationId, id }, signal)),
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
