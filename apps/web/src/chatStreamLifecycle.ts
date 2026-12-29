export function detachChatStreamSubscription({ abortRef, controller }: {
  abortRef: { current: AbortController | null };
  controller?: AbortController;
}): boolean {
  if (controller && abortRef.current !== controller) return false;
  const active = abortRef.current;
  if (!active) return false;
  active.abort();
  abortRef.current = null;
  return true;
}

interface ChatStreamResetters {
  abortRef: { current: AbortController | null };
  /** When supplied, only this request's finally may reset state. */
  controller?: AbortController;
  setIsStreaming: (value: boolean) => void;
  setStopRequested: (value: boolean) => void;
  setStreamingStartedAt: (value: number | null) => void;
  setStreamingStatus: (value: string) => void;
  setStreamingText: (value: string) => void;
  setStreamingTools: (value: Array<{ name: string; status: string; summary?: string }>) => void;
  setActiveTaskId: (value: string | null) => void;
}

/** Reset one stream fully; an old request must never clear a newer request's state. */
export function resetChatStreaming({
  abortRef,
  controller,
  setIsStreaming,
  setStopRequested,
  setStreamingStartedAt,
  setStreamingStatus,
  setStreamingText,
  setStreamingTools,
  setActiveTaskId
}: ChatStreamResetters): boolean {
  if (controller && abortRef.current !== controller) return false;
  if (controller) abortRef.current = controller;
  abortRef.current?.abort();
  abortRef.current = null;
  setIsStreaming(false);
  setStopRequested(false);
  setStreamingStartedAt(null);
  setStreamingStatus('');
  setStreamingText('');
  setStreamingTools([]);
  setActiveTaskId(null);
  return true;
}
