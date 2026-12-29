export interface CommandReceiptLookup {
  kind: 'assistant' | 'evidence-list' | 'case-create';
  caseId: string;
  operationId: string;
}

export async function verifyCommandReceipt(input: CommandReceiptLookup, deps: {
  getTask: (operationId: string) => Promise<{ id: string; status: string } | null>;
  getEvidence: (caseId: string, operationId: string) => Promise<{ state: string; receipt?: unknown; canRetry?: boolean }>;
  getCaseCreate: (operationId: string) => Promise<{ state: string; caseId?: string }>;
}): Promise<{ state: string; taskId?: string; receipt?: unknown; canRetry: boolean }> {
  if (input.kind === 'evidence-list') {
    const result = await deps.getEvidence(input.caseId, input.operationId);
    return { state: result.state === 'committed' ? 'committed' : result.state === 'not_applied' ? 'not_applied' : 'unknown',
      receipt: result.receipt, canRetry: result.state === 'not_applied' && result.canRetry === true };
  }
  if (input.kind === 'case-create') {
    const result = await deps.getCaseCreate(input.operationId);
    return { state: result.state === 'committed' ? 'committed' : 'unknown', receipt: result.caseId ? { caseId: result.caseId } : undefined, canRetry: false };
  }
  const task = await deps.getTask(input.operationId);
  return task ? { state: task.status, taskId: task.id, canRetry: false } : { state: 'unknown', canRetry: false };
}
