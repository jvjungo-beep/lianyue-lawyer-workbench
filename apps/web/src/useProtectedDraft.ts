import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { commandDraftOwnerKey } from './commandDraft';
import { createPrivateDraftController } from './privateDrafts';

type Controller = ReturnType<typeof createPrivateDraftController>;
const activeDrafts = new Set<Controller>();

/** 导航先等原实例串行队列，不能在卸载后用新主体补写。 */
export async function flushProtectedDrafts(): Promise<boolean> {
  const targets = [...activeDrafts].filter(d => d.getState().dirty);
  await Promise.all(targets.map(d => d.flush()));
  return targets.every(d => !d.getState().dirty);
}

export function hasDirtyProtectedDrafts(): boolean {
  return [...activeDrafts].some(d => d.getState().dirty);
}

export function useProtectedDraft(input: {
  kind: string;
  subjectKey: string;
  editorId: string;
  initialPayload: Record<string, unknown>;
  enabled?: boolean;
}) {
  const { kind, subjectKey, enabled = true } = input;
  const owner = commandDraftOwnerKey();
  const checkOwner = () => {
    if (owner !== commandDraftOwnerKey()) throw new Error('署名已切换，未写入其他人的草稿');
  };
  const controller = useMemo(() => createPrivateDraftController({
    kind, subjectKey, editorId: input.editorId + ':' + crypto.randomUUID(),
    load: async () => {
      if (!enabled) return null;
      checkOwner();
      const listed = await api.listPrivateDrafts(kind, subjectKey);
      checkOwner();
      const active = listed.items.find(item => item.kind === kind && item.subjectKey === subjectKey &&
        (item.state === 'editing' || item.state === 'pending_verification'));
      if (!active) return null;
      const loaded = await api.getPrivateDraft(active.draftId);
      checkOwner();
      return loaded;
    },
    save: async ({ draft: _draft, draftId, ...request }) => {
      checkOwner();
      if (!enabled) throw new Error('当前草稿尚未就绪');
      return (await api.putPrivateDraft(draftId, request)).draft;
    }
  }), [kind, subjectKey, owner, enabled]);

  const [loadedController, setLoaded] = useState<Controller>();
  const [, render] = useState(0);
  const active = useRef<Controller | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const publish = () => { if (active.current === controller) render(value => value + 1); };
  const clearTimer = () => {
    if (active.current === controller) clearTimeout(timer.current);
  };
  const flush = async () => {
    clearTimer();
    await controller.flush();
    publish();
    return controller.getState();
  };
  useEffect(() => {
    active.current = controller;
    let alive = true;
    if (enabled && kind !== 'document-text') activeDrafts.add(controller);
    void controller.start(input.initialPayload).then(() => { if (alive) setLoaded(controller); });
    const warn = (event: BeforeUnloadEvent) => {
      if (!controller.getState().dirty) return;
      void flush();
      event.preventDefault();
      event.returnValue = '';
    };
    const save = () => { if (controller.getState().dirty) void flush(); };
    window.addEventListener('beforeunload', warn);
    window.addEventListener('pagehide', save);
    return () => {
      alive = false;
      clearTimer();
      active.current = null;
      activeDrafts.delete(controller);
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('pagehide', save);
      if (controller.getState().dirty) void controller.flush();
    };
  }, [controller]);

  const settle = async (action: 'discarded' | 'submitted', revision = controller.getState().localRevision) => {
    clearTimer();
    try {
      return await controller.settle(action, revision, (id, request) => {
        checkOwner();
        return api.settlePrivateDraft(id, request);
      });
    } finally { publish(); }
  };
  const state = controller.getState();
  return {
    payload: loadedController === controller || state.localRevision ? controller.getPayload() : input.initialPayload,
    state, loaded: enabled && loadedController === controller, getState: controller.getState,
    update(next: Record<string, unknown>) {
      if (active.current !== controller || !enabled) return;
      controller.update(next);
      publish();
      clearTimer();
      timer.current = setTimeout(() => void flush(), 300);
    },
    flush, onBlur: flush,
    setOperationId(operationId?: string) { controller.setOperationId(operationId); },
    discard: () => settle('discarded'),
    submitted: (revision: number) => settle('submitted', revision)
  };
}
