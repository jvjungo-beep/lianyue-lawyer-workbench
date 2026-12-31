import { protectDirtyPreview } from './leaveGuard';
import { readWorkAuthor, writeWorkAuthor, type WorkAuthor } from './workAuthor';

type FlushHook = () => Promise<boolean>;
const flushHooks = new Set<FlushHook>();

/** 页面级未保存草稿（如首页日志输入）在切换署名/清除署名之前先按旧身份落盘。 */
export function registerAuthorChangeFlush(hook: FlushHook): () => void {
  flushHooks.add(hook);
  return () => { flushHooks.delete(hook); };
}

/**
 * 统一受控署名变更入口：点击清除、设置页选择、首页就地选择都必须经过这里。
 * 先按旧身份完成页面草稿与文档编辑保护，全部成功后才真正写入新署名；
 * 任何失败、保存中或用户取消都保持原选项、正文与当前页。
 */
export async function requestWorkAuthorChange(
  next: WorkAuthor | null,
  notify: (message: string) => void
): Promise<boolean> {
  const current = readWorkAuthor();
  if ((current?.id || '') === (next?.id || '') && (current?.name || '') === (next?.name || '')) return true;
  for (const hook of [...flushHooks]) {
    try {
      if (!(await hook())) {
        notify('仍有未保存的草稿尚未落盘，已留在当前署名；请先保存或处理后再切换。');
        return false;
      }
    } catch (error) {
      notify(`切换署名前的草稿保存失败：${error instanceof Error ? error.message : String(error)}；已留在当前署名。`);
      return false;
    }
  }
  if (!(await protectDirtyPreview(notify))) return false;
  writeWorkAuthor(next);
  return true;
}
