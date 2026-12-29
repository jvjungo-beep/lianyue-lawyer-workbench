export interface LeaveGuardRegistration {
  editorId: string;
  caseId: string;
  docId: string;
  mode: string;
  dirty: boolean;
  revision: number;
  save: () => Promise<void>;
  flushDraft?: () => Promise<boolean>;
  /** 明确放弃时结清服务端私有草稿，避免放弃后重开又被恢复。 */
  discard?: () => Promise<void>;
}

export function createLeaveGuard() {
  let current: LeaveGuardRegistration | undefined;
  return {
    register(registration: LeaveGuardRegistration) { current = registration; },
    unregister(editorId: string) { if (current?.editorId === editorId) current = undefined; },
    hasDirtyEditor() { return Boolean(current?.dirty); },
    async requestLeave(strategy: 'save' | 'draft' | 'discard'): Promise<boolean> {
      const target = current;
      if (!target?.dirty) return true;
      if (strategy === 'discard') {
        try { await target.discard?.(); } catch { /* 丢弃失败也要解除当前实例，草稿仍可在下次读取时识别 */ }
        if (current?.editorId === target.editorId) current = undefined;
        return true;
      }
      if (strategy === 'save') {
        await target.save();
        if (current?.editorId !== target.editorId || current.revision !== target.revision) return false;
        current = undefined;
        return true;
      }
      if (!target.flushDraft) return false;
      const saved = await target.flushDraft();
      if (!saved || current?.editorId !== target.editorId || current.revision !== target.revision) return false;
      return true;
    }
  };
}

export const leaveGuard = createLeaveGuard();
