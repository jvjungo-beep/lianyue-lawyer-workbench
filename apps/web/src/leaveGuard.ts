import { flushProtectedDrafts, hasDirtyProtectedDrafts } from './useProtectedDraft';
import { registerWorkAuthorDirtyGuard } from './workAuthor';

export interface LeaveGuardRegistration {
  editorId: string;
  caseId: string;
  docId: string;
  fileName?: string;
  mode: string;
  dirty: boolean;
  revision: number;
  saving?: boolean;
  save: () => Promise<void>;
  flushDraft?: () => Promise<boolean>;
  discard?: () => Promise<void>;
}

type Strategy = 'save' | 'draft' | 'discard' | 'stay';

export function createLeaveGuard() {
  let current: LeaveGuardRegistration | undefined;
  let busy = false;
  return {
    register(registration: LeaveGuardRegistration) { current = registration; },
    unregister(editorId: string) { if (current?.editorId === editorId) current = undefined; },
    current: () => current,
    hasDirtyEditor() { return Boolean(current?.dirty || current?.saving); },
    async requestLeave(strategy: Strategy, target = current): Promise<boolean> {
      if (busy || strategy === 'stay' || target?.saving || current !== target) return false;
      if (!target?.dirty) return true;
      busy = true;
      try {
        if (strategy === 'discard') await target.discard?.();
        else if (strategy === 'save') await target.save();
        else if (!target.flushDraft || !await target.flushDraft()) return false;
        return current?.editorId === target.editorId && current.docId === target.docId &&
          current.caseId === target.caseId && current.mode === target.mode && current.revision === target.revision;
      } finally { busy = false; }
    }
  };
}

export const leaveGuard = createLeaveGuard();
registerWorkAuthorDirtyGuard(() => leaveGuard.hasDirtyEditor() || hasDirtyProtectedDrafts());

function choose(target: LeaveGuardRegistration): Promise<Strategy> {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'm-auto max-w-lg rounded-xl border border-slate-200 p-5 text-sm shadow-xl backdrop:bg-black/30';
    dialog.setAttribute('aria-label', '文档有未保存修改');
    const title = document.createElement('p');
    title.textContent = '《' + (target.fileName || '当前文档') + '》有未保存修改';
    dialog.append(title);
    const button = (label: string, action: Strategy) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.textContent = label;
      element.className = 'btn-secondary mt-4 mr-2 px-3 py-2 text-xs cursor-pointer';
      element.onclick = () => dialog.close(action);
      dialog.append(element);
      return element;
    };
    const stay = button('留在这里', 'stay');
    button('保存并继续', 'save');
    if (target.flushDraft) button('保留草稿后离开', 'draft');
    button('放弃修改', 'discard');
    dialog.onclose = () => {
      dialog.remove();
      const value = dialog.returnValue || 'stay';
      if (value === 'discard' && !window.confirm('再次确认放弃《' + (target.fileName || '当前文档') + '》未保存的修改？这些修改将无法恢复，原件不变。')) return resolve('stay');
      resolve(value as Strategy);
    };
    document.body.append(dialog);
    dialog.showModal();
    stay.focus();
  });
}

let navigating = false;
export async function protectDirtyPreview(notify: (message: string) => void): Promise<boolean> {
  if (navigating) return false;
  navigating = true;
  try {
    if (!await flushProtectedDrafts()) {
      notify('草稿仅保留在当前窗口，已留在这里。请检查连接后重试保留。');
      return false;
    }
    const target = leaveGuard.current();
    if (target?.saving) { notify('正在保存，请稍后再离开'); return false; }
    if (!target?.dirty) return true;
    const action = await choose(target);
    const allowed = await leaveGuard.requestLeave(action, target);
    if (!allowed && action !== 'stay') notify('修改尚未完整保存或内容已变化，已留在当前编辑器');
    return allowed;
  } catch (error) {
    notify('文档未关闭，请核实修改。' + (error instanceof Error ? error.message : String(error)));
    return false;
  } finally { navigating = false; }
}
