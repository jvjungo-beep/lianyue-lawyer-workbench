import { useEffect, useRef } from 'react';

let modalSeq = 0;
const modalStack: number[] = [];

export interface ModalDialogOptions {
  /** 执行中/保存中时阻止 Escape 直接关闭，避免中断写入。 */
  busy?: boolean;
  /** 跳过自动聚焦容器（由组件自行处理精确焦点，例如聚焦指定审批条目）。 */
  skipAutoFocus?: boolean;
  /** 跳过关闭后的焦点回送（由组件自行管理触发器焦点）。 */
  skipRestoreFocus?: boolean;
  /** 返回 true 时让该 Escape 交给组件内部的更内层控件（如核对 alertdialog）处理。 */
  shouldIgnoreEscape?: (event: KeyboardEvent) => boolean;
}

/**
 * 同层桌面弹窗的统一键盘/焦点行为：
 * - 打开时聚焦弹窗容器（或 [data-modal-autofocus]），关闭后焦点回送触发元素；
 * - 仅最上层弹窗消费 Escape，嵌套目录选择等内层先关闭，不会连带关闭外层；
 * - 执行中/保存中（busy）先阻止 Escape 直接关闭，避免中断进行中的写入；
 * - 原生顶层 <dialog open> 始终优先，不被 React 弹窗层抢占。
 */
export function useModalDialog<T extends HTMLElement = HTMLDivElement>(open: boolean, onClose: () => void, options: ModalDialogOptions = {}) {
  const dialogRef = useRef<T | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    if (!open) return;
    const id = ++modalSeq;
    modalStack.push(id);
    const previous = !optionsRef.current.skipRestoreFocus && typeof document !== 'undefined'
      ? document.activeElement as HTMLElement | null
      : null;
    const focusTimer = !optionsRef.current.skipAutoFocus && typeof window !== 'undefined'
      ? window.setTimeout(() => {
        const root = dialogRef.current;
        if (!root) return;
        const preferred = root.querySelector<HTMLElement>('[data-modal-autofocus]');
        (preferred || root).focus?.();
      }, 0)
      : undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // 原生顶层 <dialog> 由浏览器自行处理 Escape（如离开守卫确认框），不能被 React 弹窗层抢先消费。
      if (typeof document !== 'undefined' && document.querySelector('dialog[open]')) return;
      if (modalStack[modalStack.length - 1] !== id) return;
      if (optionsRef.current.shouldIgnoreEscape?.(event)) return;
      if (optionsRef.current.busy) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      closeRef.current();
    };
    if (typeof window !== 'undefined') window.addEventListener('keydown', onKeyDown, false);
    return () => {
      if (typeof window !== 'undefined') {
        if (focusTimer !== undefined) window.clearTimeout(focusTimer);
        window.removeEventListener('keydown', onKeyDown, false);
      }
      const index = modalStack.lastIndexOf(id);
      if (index >= 0) modalStack.splice(index, 1);
      if (previous && previous.isConnected && typeof previous.focus === 'function') {
        window.setTimeout(() => {
          if (previous.isConnected) {
            try { previous.focus({ preventScroll: true }); } catch { previous.focus(); }
          }
        }, 0);
      }
    };
  }, [open]);

  return dialogRef;
}
