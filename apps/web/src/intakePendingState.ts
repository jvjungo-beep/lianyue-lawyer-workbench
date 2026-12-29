export interface IntakePendingState<T = { operationId: string }> {
  phase: 'idle' | 'loading' | 'ready' | 'partial' | 'stale' | 'error';
  items: T[];
  unreadableCount: number;
  requestSeq: number;
  lastSuccessAt?: string;
  error?: string;
}

export function createIntakePendingState<T>(): IntakePendingState<T> {
  return { phase: 'idle', items: [], unreadableCount: 0, requestSeq: 0 };
}

export function beginIntakePendingRead<T>(state: IntakePendingState<T>, requestSeq: number): IntakePendingState<T> {
  return { ...state, requestSeq, phase: state.lastSuccessAt ? state.phase : 'loading' };
}

export function succeedIntakePendingRead<T>(state: IntakePendingState<T>, requestSeq: number, items: T[], unreadableCount: number, asOf: string): IntakePendingState<T> {
  if (requestSeq !== state.requestSeq) return state;
  return { ...state, phase: unreadableCount > 0 ? 'partial' : 'ready', items, unreadableCount, lastSuccessAt: asOf, error: undefined };
}

export function failIntakePendingRead<T>(state: IntakePendingState<T>, requestSeq: number, error: unknown): IntakePendingState<T> {
  if (requestSeq !== state.requestSeq) return state;
  return { ...state, phase: state.lastSuccessAt ? 'stale' : 'error',
    error: `读取失败，暂不能判断是否有待补办：${error instanceof Error ? error.message : String(error)}` };
}
