import { useEffect, useRef } from 'react';

let modalSeq = 0;
const modalStack: number[] = [];

/**
 * 同层桌面弹窗的统一键盘/焦点行为：
 * - 打开时聚焦弹窗容器（或 [data-modal-autofocus]），关闭后焦点回送触发元素；
 * - 仅最上层弹窗消费 Escape，嵌套目录选择等内层先关闭，不会连带关闭外层；
 * - 执行中/保存中（busy）先阻止 Escape 直接关闭，避免中断进行中的写入。
 */
export function useModalDialog<T extends HTMLElement = HTMLDivElement>(open: boolean, onClose: () => void, options: { busy?: boolean } = {}) {
  const dialogRef = useRef<T | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const busyRef = useRef(Boolean(options.busy));
  busyRef.current = Boolean(options.busy);

  useEffect(() => {
    if (!open) return;
    const id = ++modalSeq;
    modalStack.push(id);
    const previous = typeof document !== 'undefined' ? document.activeElement as HTMLElement | null : null;
    const focusTimer = typeof window !== 'undefined'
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
      if (busyRef.current) {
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
