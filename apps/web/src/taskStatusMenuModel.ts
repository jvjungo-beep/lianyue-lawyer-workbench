export interface TaskStatusCounts {
  active: number | null;
  pendingApprovals: number | null;
  unseenDone: number | null;
  failed: number | null;
}

export function compactTaskStatus(counts: TaskStatusCounts) {
  const active = counts.active;
  const otherBuckets = [counts.pendingApprovals, counts.unseenDone, counts.failed].filter(value => (value ?? 0) > 0).length;
  return { active, otherBuckets, label: `AI 工作中 ${active ?? '—'} · 另有 ${otherBuckets} 类状态` };
}
