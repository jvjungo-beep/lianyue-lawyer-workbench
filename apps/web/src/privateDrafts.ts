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
  let loading: Promise<void> | undefined;
  let restoredAt: string | undefined;
  let locked = false;
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const next = writeChain.then(work, work);
    writeChain = next.then(() => {}, () => {});
    return next;
  };

  const saveNow = async () => {
    if (!dirty) return;
    await loading;
    if (locked) {
      memoryOnly = true;
      error = '原操作待核实，未覆盖冻结草稿';
      return;
    }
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
      if (saved.kind !== deps.kind || saved.subjectKey !== deps.subjectKey || saved.draftId !== draftId || saved.version <= savedVersion) {
        throw new Error('草稿回执不匹配');
      }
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
      if (!loading) {
        if (!localRevision) payload = initial;
        loading = deps.load().then(loaded => {
          const draft = loaded?.draft;
          if (!draft || localRevision) return;
          if (draft.kind !== deps.kind || draft.subjectKey !== deps.subjectKey ||
            !['editing', 'pending_verification'].includes(draft.state)) throw new Error('草稿归属已变，请重新读取');
          draftId = draft.draftId;
          savedVersion = draft.version;
          payload = draft.payload;
          operationId = draft.operationId;
          restoredAt = draft.updatedAt;
          locked = draft.state === 'pending_verification';
        }).catch(cause => {
          memoryOnly = true;
          error = cause instanceof Error ? cause.message : String(cause);
        });
      }
      await loading;
      return payload;
    },
    update(next: Record<string, unknown>) {
      localRevision += 1;
      payload = next;
      dirty = true;
    },
    flush() { return serialize(saveNow); },
    setOperationId(next: string | undefined) { operationId = next; dirty = true; },
    settle(action: 'submitted' | 'discarded', expectedRevision: number, settle: (draftId: string, input: Record<string, unknown>) => Promise<{ state: string; version: number }>) {
      return serialize(async () => {
        await loading;
        if (localRevision !== expectedRevision || (locked && action === 'discarded')) return false;
        if (action === 'submitted') await saveNow();
        if (localRevision !== expectedRevision || (action === 'submitted' && dirty)) return false;
        if (savedVersion) {
          const result = await settle(draftId, {
            action, expectedVersion: savedVersion, subjectKey: deps.subjectKey,
            ...(action === 'discarded' ? { confirmed: true } : { operationId })
          });
          savedVersion = result.version;
          if (result.state !== action) {
            locked = true;
            error = '原操作待核实，草稿仍保留';
            return false;
          }
        }
        // 结清请求飞行期间继续输入时，新稿必须使用新 ID，不能写回终态记录。
        savedVersion = 0;
        restoredAt = undefined;
        draftId = `draft-${crypto.randomUUID()}`;
        operationId = undefined;
        locked = false;
        if (localRevision !== expectedRevision) { dirty = true; return false; }
        payload = {};
        dirty = false;
        memoryOnly = false;
        error = '';
        return true;
      });
    },
    getPayload() { return payload; },
    getState() { return { draftId, localRevision, savedVersion, dirty, memoryOnly, error, operationId, restoredAt, locked }; }
  };
}
