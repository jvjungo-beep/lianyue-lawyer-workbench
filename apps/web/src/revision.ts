export function changed(before: string, after: string) {
  const a = Array.from(before),
    b = Array.from(after);
  let start = 0,
    end = 0;
  const limit = Math.min(a.length, b.length);
  while (start < limit && a[start] === b[start]) start++;
  while (end < limit - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return [
    a.slice(0, start).join(''),
    a.slice(start, a.length - end).join(''),
    b.slice(start, b.length - end).join(''),
    a.slice(a.length - end).join(''),
  ];
}
export function revision(base: string, from: number, to: number, text: string) {
  if (!text.trim() || text === base.slice(from, to)) throw Error('没有可用的修改，请调整要求后重试。');
  return { base, from, to, text };
}

export class LatestOperationLock {
  private sequence = 0;
  private active: number | null = null;

  get busy(): boolean {
    return this.active !== null;
  }

  begin(): number | null {
    if (this.active !== null) return null;
    this.active = ++this.sequence;
    return this.active;
  }

  finish(token: number): boolean {
    if (this.active !== token) return false;
    this.active = null;
    return true;
  }

  invalidate(): void {
    this.sequence++;
    this.active = null;
  }
}

export type RevisionOperationToken = Readonly<{
  token: number;
  contentRevision: number;
}>;

/**
 * Synchronous ownership for async revision requests.
 * `canFinish` controls unlocking; `canCommit` additionally requires unchanged content.
 */
export class RevisionOperationGuard {
  private active?: RevisionOperationToken;
  private sequence = 0;
  private revision = 0;
  private disposed = false;

  get busy(): boolean {
    return this.active !== undefined;
  }

  get contentRevision(): number {
    return this.revision;
  }

  begin(): RevisionOperationToken | null {
    if (this.disposed || this.active) return null;
    const token = Object.freeze({ token: ++this.sequence, contentRevision: this.revision });
    this.active = token;
    return token;
  }

  canFinish(token: RevisionOperationToken): boolean {
    return !this.disposed && this.active === token;
  }

  canCommit(token: RevisionOperationToken): boolean {
    return this.canFinish(token) && token.contentRevision === this.revision;
  }

  finish(token: RevisionOperationToken): boolean {
    if (!this.canFinish(token)) return false;
    this.active = undefined;
    return true;
  }

  /** Content edits invalidate only result submission, not the current operation's finally. */
  invalidateContent(): void {
    if (!this.disposed) this.revision += 1;
  }

  /** Switching drafts releases ownership immediately without allowing an old finally to unlock a new token. */
  invalidate(): void {
    if (this.disposed) return;
    this.active = undefined;
    this.revision += 1;
  }
  dispose(): void {
    this.invalidate();
    this.disposed = true;
  }
}

export function restartRevisionOperation(guard: RevisionOperationGuard): RevisionOperationGuard {
  guard.dispose();
  return new RevisionOperationGuard();
}

export type RevisionOperationResult = 'committed' | 'stale' | 'busy';

/** Run one guarded request; errors propagate to the caller after releasing only its own token. */
export async function runRevisionOperation<T>(
  guard: RevisionOperationGuard,
  request: () => Promise<T>,
  commit: (value: T) => void,
  stale: () => void,
): Promise<RevisionOperationResult> {
  const token = guard.begin();
  if (!token) return 'busy';
  try {
    const value = await request();
    if (!guard.canCommit(token)) {
      stale();
      return 'stale';
    }
    commit(value);
    return 'committed';
  } finally {
    guard.finish(token);
  }
}
