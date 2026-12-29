export interface CommandPrefillRequest {
  scopeKey: string;
  caseId: string;
  channel: 'assistant' | 'todos_logs';
  threadId: string;
  originTab: string;
  activationEpoch: number;
  nonce: number;
  text: string;
  docId?: string;
}

export interface CommandPrefillTarget extends Omit<CommandPrefillRequest, 'nonce' | 'text' | 'docId'> {
  input: string;
  revision: number;
}

export function resolveCommandPrefill(request: CommandPrefillRequest, target: CommandPrefillTarget): 'empty' | 'preview' | 'wrong_target' {
  if (request.scopeKey !== target.scopeKey || request.caseId !== target.caseId || request.channel !== target.channel ||
      request.threadId !== target.threadId || request.originTab !== target.originTab || request.activationEpoch !== target.activationEpoch) return 'wrong_target';
  return target.input ? 'preview' : 'empty';
}

export function applyCommandPrefill(
  current: { input: string; revision: number },
  text: string,
  action: 'insert' | 'replace' | 'cancel',
  replaceConfirmed: boolean
): { text: string; revision: number; previousText?: string } {
  if (action === 'cancel') return { text: current.input, revision: current.revision };
  if (action === 'replace' && !replaceConfirmed) throw new Error('替换原文需要确认');
  return {
    text: action === 'insert' ? `${current.input}${text}` : text,
    revision: current.revision + 1,
    ...(action === 'replace' ? { previousText: current.input } : {})
  };
}
