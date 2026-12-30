export interface TaskStatusCounts {
  active: number | null;
  pendingApprovals: number | null;
  unseenDone: number | null;
  failed: number | null;
}

export function compactTaskStatus(counts: TaskStatusCounts) {
  const active = counts.active;
  const otherBuckets = [counts.pendingApprovals, counts.unseenDone, counts.failed].filter(value => (value ?? 0) > 0).length;
  const attentionTotal = [counts.pendingApprovals, counts.unseenDone, counts.failed]
    .reduce<number>((sum, value) => sum + Math.max(0, value ?? 0), 0);
  const idle = active === 0 && otherBuckets === 0;
  return { active, otherBuckets, attentionTotal, idle, label: `AI 工作中 ${active ?? '—'} · 另有 ${otherBuckets} 类状态` };
}
