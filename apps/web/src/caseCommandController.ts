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
    invalidateScope(scopeKey: string) {
      activeScope = scopeKey;
      for (const [key, value] of runs) if (value.scopeKey !== scopeKey) runs.delete(key);
    }
  };
}
