export interface IntakePendingState<T = { operationId: string }> {
  phase: 'idle' | 'loading' | 'ready' | 'partial' | 'stale' | 'error';
  items: T[];
  unreadableCount: number;
  completeness: 'known' | 'unknown';
  requestSeq: number;
  lastSuccessAt?: string;
  error?: string;
}

export function createIntakePendingState<T>(): IntakePendingState<T> {
  return { phase: 'idle', items: [], unreadableCount: 0, completeness: 'known', requestSeq: 0 };
}

export function beginIntakePendingRead<T>(state: IntakePendingState<T>, requestSeq: number): IntakePendingState<T> {
  return { ...state, requestSeq, phase: state.lastSuccessAt ? state.phase : 'loading' };
}

export function succeedIntakePendingRead<T>(
  state: IntakePendingState<T>,
  requestSeq: number,
  items: T[],
  unreadableCount: number,
  asOf: string,
  readStatus?: 'ready' | 'partial'
): IntakePendingState<T> {
  if (requestSeq !== state.requestSeq) return state;
  const completeness = readStatus === undefined ? 'unknown' : 'known';
  return { ...state, phase: unreadableCount > 0 || readStatus !== 'ready' ? 'partial' : 'ready', items, unreadableCount, completeness, lastSuccessAt: asOf, error: undefined };
}

export function nextIntakePendingRequestSeq(ref: { current: number }): number {
  ref.current += 1;
  return ref.current;
}

export function failIntakePendingRead<T>(state: IntakePendingState<T>, requestSeq: number, error: unknown): IntakePendingState<T> {
  if (requestSeq !== state.requestSeq) return state;
  return { ...state, phase: state.lastSuccessAt ? 'stale' : 'error',
    error: `读取失败，暂不能判断是否有待补办：${error instanceof Error ? error.message : String(error)}` };
}
