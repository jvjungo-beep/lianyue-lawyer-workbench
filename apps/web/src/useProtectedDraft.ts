import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { createPrivateDraftController } from './privateDrafts';

const DEBOUNCE_MS = 300;

export function useProtectedDraft(input: {
  kind: string;
  subjectKey: string;
  editorId: string;
  initialPayload: Record<string, unknown>;
}) {
  const key = `${input.kind}:${input.subjectKey}`;
  const controller = useMemo(() => createPrivateDraftController({
    kind: input.kind, subjectKey: input.subjectKey, editorId: input.editorId,
    load: async () => {
      const listed = await api.listPrivateDrafts(input.kind, input.subjectKey);
      const active = listed.items.find((item) => item.state === 'editing' || item.state === 'pending_verification');
      return active ? api.getPrivateDraft(active.draftId) : null;
    },
    save: async ({ draft: _draft, ...request }) => (await api.putPrivateDraft(request.draftId, request)).draft
  }), [key]);
  const controllerRef = useRef(controller);
  controllerRef.current = controller;
  const [payload, setPayload] = useState<Record<string, unknown>>(input.initialPayload);
  const [state, setState] = useState(controller.getState());
  const [loaded, setLoaded] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialRef = useRef(input.initialPayload);
  initialRef.current = input.initialPayload;

  const clearTimer = () => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
  };

  const flush = async () => {
    clearTimer();
    await controllerRef.current!.flush();
    const next = controllerRef.current!.getState();
    setState(next);
    return next;
  };

  useEffect(() => {
    let active = true;
    const current = controllerRef.current!;
    setPayload(input.initialPayload);
    setState(current.getState());
    setLoaded(false);
    void current.start(input.initialPayload).then((restored) => {
      if (!active) return;
      setPayload(restored);
      setState(current.getState());
      setLoaded(true);
    });
    return () => {
      active = false;
      clearTimer();
      void controllerRef.current?.flush();
    };
  }, [key]);

  useEffect(() => {
    if (!state.dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    const onPageHide = () => { void controllerRef.current?.flush(); };
    window.addEventListener('beforeunload', warn);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [state.dirty]);

  return {
    payload,
    state,
    loaded,
    update(next: Record<string, unknown>) {
      const current = controllerRef.current!;
      current.update(next);
      setPayload(next);
      const snapshot = current.getState();
      setState(snapshot);
      clearTimer();
      // 输入立即置脏并 300ms 防抖串行落盘，避免刷新丢失。
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void current.flush().then(() => setState(current.getState()));
      }, DEBOUNCE_MS);
    },
    flush,
    onBlur: flush,
    setOperationId(operationId?: string) { controllerRef.current!.setOperationId(operationId); },
    discard: async () => {
      clearTimer();
      if ((await flush()).dirty) return false;
      const current = controllerRef.current!.getState();
      if (current.savedVersion > 0) {
        try {
          await api.settlePrivateDraft(current.draftId, {
            expectedVersion: current.savedVersion, action: 'discarded', confirmed: true, subjectKey: input.subjectKey
          });
        } catch (error) {
          const status = (error as { status?: number }).status;
          if (status !== 404) throw error;
        }
      }
      return true;
    }
  };
}
