import type { ChatMessageRecord } from '@litigation/shared';
import {
  filterThreadMessages,
  MessageReadEpoch,
  ThreadSelectionEpoch,
  type ThreadSelectionToken
} from './chatThreadSelection';

/** Coordinates thread selection intent and authoritative message reads for one workspace. */
export class ThreadMessageCoordinator {
  private readonly selection = new ThreadSelectionEpoch();
  private readonly reads = new MessageReadEpoch();

  select(caseId: string, threadId: string): ThreadSelectionToken {
    return this.selection.select(caseId, threadId);
  }

  current(caseId: string, threadId: string): ThreadSelectionToken {
    return this.selection.current(caseId, threadId);
  }

  invalidate(): void {
    this.selection.invalidate();
    this.reads.invalidate();
  }

  async read(
    selection: ThreadSelectionToken,
    load: (selection: ThreadSelectionToken) => Promise<ChatMessageRecord[]>,
    isCaseCurrent: () => boolean,
    commit: (messages: ChatMessageRecord[]) => void
  ): Promise<boolean> {
    const readToken = this.reads.begin();
    const result = await load(selection);
    if (!this.selection.isCurrent(selection) || !this.reads.isCurrent(readToken) || !isCaseCurrent()) return false;
    commit(filterThreadMessages(result, selection.caseId, selection.channel, selection.threadId));
    return true;
  }
}
