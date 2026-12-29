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
  sourceSha?: string;
}

export interface CommandPrefillTarget extends Omit<CommandPrefillRequest, 'nonce' | 'text' | 'docId'> {
  loaded?: boolean;
  input: string;
  revision: number;
}

export function resolveCommandPrefill(request: CommandPrefillRequest, target: CommandPrefillTarget): 'empty' | 'preview' | 'wrong_target' | 'waiting' {
  if (request.scopeKey !== target.scopeKey || request.caseId !== target.caseId || request.channel !== target.channel ||
      request.threadId !== target.threadId || request.originTab !== target.originTab || request.activationEpoch !== target.activationEpoch) return 'wrong_target';
  if (target.loaded === false) return 'waiting';
  return target.input ? 'preview' : 'empty';
}

export function applyCommandPrefill(
  current: { input: string; revision: number; selectionStart?: number; selectionEnd?: number },
  text: string,
  action: 'insert' | 'replace' | 'cancel',
  replaceConfirmed: boolean
): { text: string; revision: number; previousText?: string } {
  if (action === 'cancel') return { text: current.input, revision: current.revision };
  if (action === 'replace' && !replaceConfirmed) throw new Error('替换原文需要确认');
  const start = Math.max(0, Math.min(current.input.length, current.selectionStart ?? current.input.length));
  const end = Math.max(start, Math.min(current.input.length, current.selectionEnd ?? start));
  return {
    text: action === 'insert' ? current.input.slice(0, start) + text + current.input.slice(end) : text,
    revision: current.revision + 1,
    ...(action === 'replace' ? { previousText: current.input } : {})
  };
}
