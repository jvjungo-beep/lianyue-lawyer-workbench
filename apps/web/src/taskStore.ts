import type { TaskOverview, TaskRunRecord } from '@litigation/shared';
import { beginRead, createReadState, failRead, succeedRead, type ReadState } from './readState';

export const retryDelay = (failures: number) => [5000, 10000, 20000, 30000][Math.min(3, Math.max(0, failures - 1))];

interface TaskStoreState {
  overview?: TaskOverview;
  counts?: TaskOverview['counts'];
  itemsByBucket: Record<string, TaskRunRecord[]>;
  activeBucket: string;
  readState: ReadState<TaskOverview>;
  readStateByBucket: Record<string, ReadState<TaskOverview>>;
  slow: boolean;
}

export function createTaskStore(deps: {
  loadOverview: (bucket?: string, cursor?: string) => Promise<TaskOverview>;
  now?: () => number;
}) {
  let state: TaskStoreState = {
    itemsByBucket: {}, activeBucket: 'active', readState: createReadState('workbench-tasks'),
    readStateByBucket: {}, slow: false
  };
  let requestSeq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let disposed = false;
  let visible: (() => boolean) | undefined;
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const listeners = new Set<() => void>();
  const update = (patch: Partial<TaskStoreState>) => {
    state = { ...state, ...patch };
    listeners.forEach(listener => listener());
  };
  const currentRead = (bucket: string) => state.readStateByBucket[bucket] || createReadState<TaskOverview>('workbench-tasks:' + bucket);
  const scheduleNext = () => {
    clearTimeout(timer);
    timer = undefined;
    if (disposed || !visible?.() || pending.has(state.activeBucket) || state.readState.phase === 'forbidden') return;
    timer = setTimeout(() => {
      timer = undefined;
      if (visible?.()) void refresh();
    }, retryDelay(failures));
  };
  const refresh = async (bucket = state.activeBucket, cursor?: string) => {
    if (disposed) return;
    const seq = ++requestSeq;
    const read = beginRead(currentRead(bucket), seq);
    const latest = () => !disposed && currentRead(bucket).requestSeq === seq;
    const primary = () => bucket === state.activeBucket;
    clearTimeout(pending.get(bucket));
    pending.set(bucket, setTimeout(() => {
      if (latest() && primary()) update({ slow: true });
    }, 5000));
    if (primary()) clearTimeout(timer);
    update({ readStateByBucket: { ...state.readStateByBucket, [bucket]: read },
      readState: beginRead(state.readState, seq), ...(primary() ? { slow: false } : {}) });
    try {
      const response = await deps.loadOverview(bucket, cursor);
      if (!latest()) return;
      if (!response?.counts || !Array.isArray(response.items) || !response.asOf) throw new Error('任务快照无效');
      const previous = new Map((state.itemsByBucket[bucket] || []).map(item => [item.id, item]));
      const merged = cursor ? new Map(previous) : new Map<string, TaskRunRecord>();
      for (const item of response.items) {
        const old = previous.get(item.id);
        merged.set(item.id, old && (old.revision || 0) > (item.revision || 0) ? old : item);
      }
      const overview = { ...response, items: [...merged.values()] };
      const result = succeedRead(read, seq, overview, overview.asOf, overview.missingSources);
      if (primary()) failures = 0;
      update({
        itemsByBucket: { ...state.itemsByBucket, [bucket]: overview.items },
        readStateByBucket: { ...state.readStateByBucket, [bucket]: result },
        ...(primary() ? { overview, slow: false } : {}),
        ...(seq === requestSeq ? { counts: overview.counts, readState: succeedRead(state.readState, seq, overview, overview.asOf, overview.missingSources) } : {})
      });
    } catch (error) {
      if (!latest()) return;
      const failed = failRead(read, seq, error);
      if (primary()) failures++;
      if (failed.phase === 'forbidden') {
        pending.forEach(clearTimeout);
        pending.clear();
        update({ overview: undefined, counts: undefined, itemsByBucket: {}, readState: failed, slow: false, readStateByBucket: { [bucket]: failed } });
      } else {
        update({ readStateByBucket: { ...state.readStateByBucket, [bucket]: failed },
          ...(primary() ? { slow: false } : {}), readState: failRead(state.readState, seq, error) });
      }
    } finally {
      if (latest()) {
        clearTimeout(pending.get(bucket));
        pending.delete(bucket);
        if (state.readState.phase !== 'forbidden' && currentRead(bucket).phase !== 'forbidden' && (primary() || !timer)) {
          scheduleNext();
        }
      }
    }
  };
  const stopPolling = () => { visible = undefined; clearTimeout(timer); timer = undefined; };
  return {
    getState: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    refresh,
    setBucket(bucket: string) {
      if (state.activeBucket === bucket) return;
      failures = 0;
      update({ activeBucket: bucket, overview: currentRead(bucket).data, slow: false });
      scheduleNext();
    },
    getBucketItems: (bucket: string) => state.itemsByBucket[bucket] || [],
    startPolling(isVisible: () => boolean) { visible = isVisible; scheduleNext(); },
    stopPolling,
    dispose() { disposed = true; stopPolling(); pending.forEach(clearTimeout); pending.clear(); listeners.clear(); },
    getTask: (id: string) => Object.values(state.itemsByBucket).flat().find(t => t.id === id)
  };
}

export type WorkbenchTaskStore = ReturnType<typeof createTaskStore>;
