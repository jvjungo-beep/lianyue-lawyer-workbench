import type { api } from './api';

export interface EvidenceRequestBody {
  operationId: string;
  documentIds?: string[];
  sourceVersions?: Array<{ docId: string; sha256: string }>;
}

export interface CommandReceiptLookup {
  kind: 'assistant' | 'evidence-list' | 'case-create';
  caseId: string;
  operationId: string;
  requestBody?: EvidenceRequestBody;
}

export type EvidenceReceipt = Awaited<ReturnType<typeof api.generateEvidenceList>>['receipt'];
type Operation = Awaited<ReturnType<typeof api.getEvidenceListOperation>>;
type EvidenceQuery = Pick<Operation, 'state' | 'artifactState'> & Partial<Pick<Operation, 'caseId' | 'operationId' | 'canRetry'>> & { receipt?: unknown };
type Verification = { state: string; taskId?: string; receipt?: unknown; canRetry: boolean; artifactState?: Operation['artifactState'] };

// 仅当前页的新鲜核实授权一次点击。刷新、序列化或提交后必须重新核实。
const retries = new WeakMap<Verification, string>();

function frozenRequest(input: CommandReceiptLookup) {
  const request = input.requestBody;
  if (input.kind !== 'evidence-list' || !input.caseId || !input.operationId || !request
    || request.operationId !== input.operationId
    || Object.keys(request).some(k => !['operationId','documentIds','sourceVersions'].includes(k))
    || (request.documentIds !== undefined && (!Array.isArray(request.documentIds)
      || request.documentIds.some(id => typeof id !== 'string' || !id.trim())))
    || (request.sourceVersions !== undefined && (!Array.isArray(request.sourceVersions)
      || request.sourceVersions.some(v => typeof v?.docId !== 'string' || !v.docId || typeof v.sha256 !== 'string' || !v.sha256)))) return null;
  return JSON.stringify([input.caseId, request]);
}

export function verifyEvidenceReceipt(input: CommandReceiptLookup, result: EvidenceQuery): Verification {
  const unknown = { state: 'unknown', canRetry: false };
  if (!input.operationId?.trim() || !input.caseId || input.kind !== 'evidence-list'
    || (result.caseId != null && result.caseId !== input.caseId)
    || (result.operationId != null && result.operationId !== input.operationId)) return unknown;
  const receipt = result.receipt as Partial<EvidenceReceipt> | undefined;
  if (result.state === 'committed' && typeof receipt?.documentId === 'string' && receipt.documentId
    && (!receipt.caseId || receipt.caseId === input.caseId)) {
    return { state: 'committed', receipt, canRetry: false, artifactState: result.artifactState };
  }
  const frozen = frozenRequest(input);
  if (frozen && !result.receipt && result.state === 'not_applied' && result.canRetry === true
    && result.caseId === input.caseId && result.operationId === input.operationId) {
    const verified = { state: 'not_applied', canRetry: true };
    retries.set(verified, frozen);
    return verified;
  }
  return unknown;
}

export async function retryEvidenceList(input: CommandReceiptLookup, verified: Verification, generate: typeof api.generateEvidenceList) {
  const frozen = frozenRequest(input);
  if (!frozen || !verified.canRetry || verified.state !== 'not_applied' || retries.get(verified) !== frozen) {
    throw new Error('缺少原请求或有效核实结果，请重新核实');
  }
  retries.delete(verified);
  const { documentIds, sourceVersions } = input.requestBody!;
  return generate(input.caseId, documentIds, input.operationId, sourceVersions, true);
}

export async function verifyCommandReceipt(input: CommandReceiptLookup, deps: {
  getTask: (operationId: string) => Promise<{ id: string; status: string } | null>;
  getEvidence: (caseId: string, operationId: string) => Promise<EvidenceQuery>;
  getCaseCreate: (operationId: string) => Promise<{ state: string; caseId?: string }>;
}): Promise<Verification> {
  if (!input.operationId?.trim()) return { state: 'unknown', canRetry: false };
  if (input.kind === 'evidence-list') {
    const result = await deps.getEvidence(input.caseId, input.operationId);
    return verifyEvidenceReceipt(input, result);
  }
  if (input.kind === 'case-create') {
    const result = await deps.getCaseCreate(input.operationId);
    return { state: result.state === 'committed' ? 'committed' : 'unknown', receipt: result.caseId ? { caseId: result.caseId } : undefined, canRetry: false };
  }
  if (input.kind !== 'assistant') return { state: 'unknown', canRetry: false };
  const task = await deps.getTask(input.operationId);
  return task ? { state: task.status, taskId: task.id, canRetry: false } : { state: 'unknown', canRetry: false };
}
