export type ChatRunPhase = 'idle' | 'running' | 'stopping' | 'cancelled' | 'failed';

export interface ChatRunViewInput {
  isStreaming: boolean;
  stopRequested: boolean;
  cancelled: boolean;
  error?: string | null;
  status?: string;
  startedAt?: number | null;
  now?: number;
}

export interface ChatRunView {
  phase: ChatRunPhase;
  visible: boolean;
  statusText: string;
  errorText?: string;
  elapsedMs: number;
  elapsedLabel: string;
  showSpinner: boolean;
  showStop: boolean;
  canStop: boolean;
}

export function formatElapsedTime(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor((Number.isFinite(elapsedMs) ? elapsedMs : 0) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${String(hours).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Pure view model kept separate so terminal/stop behavior is testable without a GUI. */
export function resolveChatRunView(input: ChatRunViewInput): ChatRunView {
  const errorText = input.error?.trim() || undefined;
  const phase: ChatRunPhase = errorText
    ? 'failed'
    : input.cancelled && !input.isStreaming
      ? 'cancelled'
      : input.isStreaming
        ? input.stopRequested ? 'stopping' : 'running'
        : 'idle';
  const now = input.now ?? Date.now();
  const elapsedMs = input.startedAt == null ? 0 : Math.max(0, now - input.startedAt);
  const statusText = phase === 'failed'
    ? '处理失败'
    : phase === 'cancelled'
      ? '已取消'
      : phase === 'stopping'
        ? input.status || '正在停止本次处理…'
        : phase === 'running'
          ? input.status || '正在检索案卷与推理…'
          : '';
  return {
    phase,
    visible: phase !== 'idle',
    statusText,
    errorText,
    elapsedMs,
    elapsedLabel: `已用时 ${formatElapsedTime(elapsedMs)}`,
    showSpinner: phase === 'running' || phase === 'stopping',
    showStop: phase === 'running' || phase === 'stopping',
    canStop: phase === 'running'
  };
}
