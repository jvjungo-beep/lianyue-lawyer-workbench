import type { CriminalReviewOperationView } from '@litigation/shared';

// 续阅沿用原 runId，指令和轮询必须同时核对本次操作，尤其是等待文档列表和刷新之后。
export function reviewRequest(
  request: { isCurrent(): boolean } | null,
  action: { current: number },
  begin = true
) {
  if (!request) return null;
  const attempt = begin ? ++action.current : action.current;
  return { isCurrent: () => attempt === action.current && request.isCurrent() };
}

/** 启动或续阅的 POST 返回前不能拉取上一次的终态。 */
export function pollingReviewId(view: CriminalReviewOperationView) {
  return view.status === 'running' && view.run?.status === 'running' && view.run.runId === view.runId
    ? view.runId : undefined;
}
