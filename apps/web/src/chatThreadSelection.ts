import type { ChatMessageChannel, ChatMessageRecord } from '@litigation/shared';

export interface ThreadSelectionToken {
  caseId: string;
  threadId: string;
  channel: ChatMessageChannel;
  epoch: number;
}

export function normalizeThreadId(threadId?: string | null): string {
  return threadId?.trim() || 'default';
}

export function resolveThreadRename(threadId: string, draft: string): { threadId: string; title: string } {
  const title = draft.trim();
  if (!title) throw new Error('对话标题不能为空');
  return { threadId, title };
}

export function filterThreadMessages(
  messages: ChatMessageRecord[],
  caseId: string,
  channel: ChatMessageChannel,
  threadId: string
): ChatMessageRecord[] {
  const expectedThreadId = normalizeThreadId(threadId);
  return messages.filter((message) =>
    message.caseId === caseId &&
    (message.channel ?? 'assistant') === channel &&
    normalizeThreadId(message.threadId) === expectedThreadId
  );
}

/** Monotonic selection intent; comparing only threadId would accept stale ABA responses. */
export class ThreadSelectionEpoch {
  private sequence = 0;
  private active?: { caseId: string; threadId: string; channel: ChatMessageChannel };

  select(caseId: string, threadId: string, channel: ChatMessageChannel = 'assistant'): ThreadSelectionToken {
    const normalized = normalizeThreadId(threadId);
    this.active = { caseId, threadId: normalized, channel };
    return { caseId, threadId: normalized, channel, epoch: ++this.sequence };
  }

  current(caseId: string, threadId: string, channel: ChatMessageChannel = 'assistant'): ThreadSelectionToken {
    const normalized = normalizeThreadId(threadId);
    const mismatched = this.active && (
      this.active.caseId !== caseId || this.active.threadId !== normalized || this.active.channel !== channel
    );
    return { caseId, threadId: normalized, channel, epoch: mismatched ? -1 : this.sequence };
  }

  isCurrent(token: ThreadSelectionToken): boolean {
    if (token.epoch !== this.sequence) return false;
    if (!this.active) return true;
    return this.active.caseId === token.caseId && this.active.threadId === token.threadId && this.active.channel === token.channel;
  }

  invalidate(): void {
    this.sequence += 1;
    this.active = undefined;
  }
}

/** Latest authoritative read wins, including two reads for the same thread. */
export class MessageReadEpoch {
  private sequence = 0;

  begin(): number {
    return ++this.sequence;
  }

  isCurrent(token: number): boolean {
    return token === this.sequence;
  }

  invalidate(): void {
    this.sequence += 1;
  }
}
