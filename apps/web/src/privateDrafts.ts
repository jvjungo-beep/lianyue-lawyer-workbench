import type { PrivateDraftRecord } from '@litigation/shared';

export function draftSubjectKey(parts: Record<string, string | undefined>): string {
  return JSON.stringify(Object.entries(parts).sort(([left], [right]) => left.localeCompare(right)));
}

interface ControllerDeps {
  kind: string;
  subjectKey: string;
  editorId: string;
  load: () => Promise<{ draft: PrivateDraftRecord } | null>;
  save: (input: { draftId: string; kind: string; subjectKey: string; editorId: string; expectedVersion: number; baseVersion?: string; payload: Record<string, unknown>; state: 'editing' | 'pending_verification'; operationId?: string; draft: PrivateDraftRecord }) => Promise<PrivateDraftRecord>;
}

export function createPrivateDraftController(deps: ControllerDeps) {
  let draftId = `draft-${crypto.randomUUID()}`;
  let payload: Record<string, unknown> = {};
  let localRevision = 0;
  let savedVersion = 0;
  let dirty = false;
  let memoryOnly = false;
  let error = '';
  let writeChain: Promise<void> = Promise.resolve();
  let operationId: string | undefined;

  const saveNow = async () => {
    if (!dirty) return;
    const revision = localRevision;
    const draft: PrivateDraftRecord = {
      draftId, kind: deps.kind, subjectKey: deps.subjectKey, editorId: deps.editorId,
      version: savedVersion + 1, payload, state: 'editing', updatedAt: new Date().toISOString(),
      ...(operationId ? { operationId } : {})
    };
    try {
      const saved = await deps.save({
        draftId, kind: deps.kind, subjectKey: deps.subjectKey, editorId: deps.editorId,
        expectedVersion: savedVersion, payload, state: 'editing', ...(operationId ? { operationId } : {}), draft
      });
      draftId = saved.draftId;
      savedVersion = saved.version;
      if (localRevision === revision) dirty = false;
      memoryOnly = false;
      error = '';
    } catch (cause) {
      memoryOnly = true;
      error = cause instanceof Error ? cause.message : String(cause);
    }
  };

  return {
    async start(initial: Record<string, unknown>) {
      payload = initial;
      try {
        const loaded = await deps.load();
        if (loaded?.draft && localRevision === 0) {
          draftId = loaded.draft.draftId;
          savedVersion = loaded.draft.version;
          payload = loaded.draft.payload;
          operationId = loaded.draft.operationId;
          dirty = false;
        }
      } catch (cause) {
        memoryOnly = true;
        error = cause instanceof Error ? cause.message : String(cause);
      }
      return payload;
    },
    update(next: Record<string, unknown>) {
      localRevision += 1;
      payload = next;
      dirty = true;
    },
    flush() {
      writeChain = writeChain.then(saveNow, saveNow);
      return writeChain;
    },
    setOperationId(next: string | undefined) { operationId = next; dirty = true; },
    getPayload() { return payload; },
    getState() { return { draftId, localRevision, savedVersion, dirty, memoryOnly, error, operationId }; }
  };
}
