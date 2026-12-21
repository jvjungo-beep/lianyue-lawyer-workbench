/**
 * Ask the server to cancel a task. This helper deliberately has no abort side effect:
 * a missing taskId or failed request must leave the caller's stream untouched.
 */
export async function requestChatCancellation(
  taskId: string | null,
  cancel: (taskId: string) => Promise<unknown>
): Promise<void> {
  if (!taskId) {
    throw new Error('任务尚未登记，停止未被确认，请稍后重试或到任务记录核对');
  }
  const result = await cancel(taskId);
  if (result && typeof result === 'object' && 'status' in result) {
    const status = String((result as { status?: unknown }).status || '');
    if (status === 'done' || status === 'failed') {
      throw new Error('任务已经结束，不得将其改报为本次取消成功');
    }
  }
}
