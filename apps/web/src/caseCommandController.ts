import type { EvidenceReceipt, EvidenceRequestBody } from './commandReceipt';

export type CaseCommandPhase = 'frozen' | 'routing' | 'routed' | 'submitting' | 'accepted' | 'failed' | 'pending_verification';

export interface CaseCommandState {
  scopeKey: string;
  caseId: string;
  threadId: string;
  operationId: string;
  text: string;
  phase: CaseCommandPhase;
  taskId?: string;
  error?: string;
}

export function createCaseCommandController() {
  const runs = new Map<string, CaseCommandState>();
  const latestBySubject = new Map<string, string>();
  let activeScope = '';
  return {
    begin(input: Pick<CaseCommandState, 'scopeKey' | 'caseId' | 'threadId' | 'operationId' | 'text'>) {
      activeScope = input.scopeKey;
      const state: CaseCommandState = { ...input, phase: 'routing' };
      runs.set(input.operationId, state);
      latestBySubject.set(`${input.scopeKey}:${input.caseId}:${input.threadId}`, input.operationId);
      return { ...state };
    },
    get(operationId: string) {
      const current = runs.get(operationId);
      return current && current.scopeKey === activeScope ? { ...current } : undefined;
    },
    mark(operationId: string, phase: CaseCommandPhase, error?: string) {
      const current = runs.get(operationId);
      if (!current || current.scopeKey !== activeScope || latestBySubject.get(`${current.scopeKey}:${current.caseId}:${current.threadId}`) !== operationId) return false;
      current.phase = phase;
      if (error) current.error = error;
      return true;
    },
    complete(operationId: string, phase: 'accepted' | 'failed' | 'pending_verification', taskId?: string) {
      const current = runs.get(operationId);
      if (!current || current.scopeKey !== activeScope || current.phase === 'accepted' || latestBySubject.get(`${current.scopeKey}:${current.caseId}:${current.threadId}`) !== operationId) return false;
      current.phase = phase;
      if (taskId) current.taskId = taskId;
      return true;
    },
    isLatest(operationId: string) {
      const current = runs.get(operationId);
      return Boolean(current && current.scopeKey === activeScope && latestBySubject.get(`${current.scopeKey}:${current.caseId}:${current.threadId}`) === operationId);
    },
    cancel(operationId: string) {
      const current = runs.get(operationId);
      if (!current || current.scopeKey !== activeScope || !['routing', 'routed'].includes(current.phase)) return false;
      runs.delete(operationId);
      return true;
    },
    invalidateScope(scopeKey: string) {
      activeScope = scopeKey;
      for (const [key, value] of runs) if (value.scopeKey !== scopeKey) runs.delete(key);
    }
  };
}

export type FrozenPhase = CaseCommandPhase | 'cancelled' | 'done' | 'review';
export type FrozenCard = {
  operationId: string; caseId: string; threadId: string; originTab: 'assistant' | 'todos' | 'logs';
  text: string; rawInput: string; referencedDocIds: string[]; skillId?: string; draftVersion: number;
  draftId: string; phase: FrozenPhase; kind?: string; taskId?: string; error?: string;
  reasoningEffort?: string; reselectFiles?: boolean; sourceVersions?: Record<string, string>;
  requestBody?: EvidenceRequestBody; receipt?: EvidenceReceipt; refreshState?: 'failed' | 'ready';
};

export function phaseLabel(phase: FrozenPhase, restored = false) {
  if (phase === 'routing' && !restored) return '正在识别指令';
  if (phase === 'submitting' && !restored) return '正在提交，尚未接单';
  if (phase === 'pending_verification' || phase === 'submitting') return '正在核实是否已接单';
  if (phase === 'accepted') return '已接单';
  if (phase === 'review') return '回原案继续核对';
  if (phase === 'failed') return '本次请求未完成';
  if (phase === 'done') return '已完成';
  return '尚未提交，继续办理';
}

/** 只保存冻结字段。外部文件、授权和任意附加对象不进入私有层。 */
export function freezeCommand(card: FrozenCard): FrozenCard {
  const { operationId, caseId, threadId, originTab, text, rawInput, skillId, draftId, draftVersion,
    phase, kind, taskId, error, reasoningEffort, reselectFiles, sourceVersions, requestBody, receipt, refreshState } = card;
  const safeRequestBody = kind === 'evidence-list' && requestBody && requestBody.operationId === operationId
    ? {
        operationId: requestBody.operationId,
        ...(Array.isArray(requestBody.documentIds) ? { documentIds: [...requestBody.documentIds] } : {}),
        ...(Array.isArray(requestBody.sourceVersions)
          ? { sourceVersions: requestBody.sourceVersions.map(item => ({ docId: item.docId, sha256: item.sha256 })) }
          : {})
      }
    : undefined;
  return { operationId, caseId, threadId, originTab, text, rawInput, skillId, draftId, draftVersion,
    phase, kind, taskId, error, reasoningEffort, reselectFiles, sourceVersions: { ...sourceVersions },
    referencedDocIds: [...card.referencedDocIds],
    ...(safeRequestBody ? { requestBody: safeRequestBody } : {}),
    ...(receipt && typeof receipt === 'object' ? { receipt: { ...receipt } } : {}),
    ...(refreshState === 'failed' || refreshState === 'ready' ? { refreshState } : {}) };
}
