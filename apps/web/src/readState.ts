export type ReadPhase = 'idle' | 'loading' | 'ready' | 'partial' | 'stale' | 'error' | 'forbidden' | 'not_configured';

export interface ReadState<T> {
  scopeKey: string;
  requestSeq: number;
  phase: ReadPhase;
  data?: T;
  lastSuccessAt?: string;
  error?: string;
  errorCode?: string;
  errorStatus?: number;
  missingSources?: string[];
}

export function createReadState<T>(scopeKey: string): ReadState<T> {
  return { scopeKey, requestSeq: 0, phase: 'idle' };
}

export function beginRead<T>(state: ReadState<T>, requestSeq: number): ReadState<T> {
  if (requestSeq <= state.requestSeq) return state;
  return { ...state, requestSeq, phase: state.phase === 'idle' ? 'loading' : state.phase };
}

export function succeedRead<T>(state: ReadState<T>, requestSeq: number, data: T, asOf: string, missingSources?: string[]): ReadState<T> {
  if (requestSeq !== state.requestSeq) return state;
  return {
    ...state, phase: missingSources?.length ? 'partial' : 'ready', data, lastSuccessAt: asOf,
    error: undefined, errorCode: undefined, errorStatus: undefined, missingSources
  };
}

export function failRead<T>(state: ReadState<T>, requestSeq: number, error: unknown): ReadState<T> {
  if (requestSeq !== state.requestSeq) return state;
  const status = (error as { status?: number })?.status;
  const rawCode = (error as { code?: unknown })?.code;
  const code = typeof rawCode === 'string' && rawCode ? rawCode : undefined;
  const message = error instanceof Error ? error.message : String(error);
  if (status === 403 || status === 401) {
    return { ...state, phase: 'forbidden', data: undefined, error: message, errorStatus: status, errorCode: code, missingSources: undefined };
  }
  return { ...state, phase: state.data === undefined ? 'error' : 'stale', error: message, errorStatus: status, errorCode: code };
}
