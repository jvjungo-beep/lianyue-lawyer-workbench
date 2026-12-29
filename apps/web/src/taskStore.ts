import type { TaskOverview, TaskRunRecord } from '@litigation/shared';
import { beginRead, createReadState, failRead, succeedRead, type ReadState } from './readState';

const BACKOFF_MS = [5_000, 10_000, 20_000, 30_000];
const SLOW_THRESHOLD_MS = 5_000;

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
  loadOverview: (bucket?: string) => Promise<TaskOverview>;
  now?: () => number;
}) {
  let state: TaskStoreState = {
    itemsByBucket: {},
    activeBucket: 'active',
    readState: createReadState<TaskOverview>('workbench-tasks'),
    readStateByBucket: {},
    slow: false
  };
  let requestSeq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let disposed = false;
  const listeners = new Set<() => void>();
  const emit = () => { for (const listener of listeners) listener(); };
  const setState = (next: TaskStoreState) => { state = next; emit(); };

  const getState = () => state;

  const scheduleNext = (isVisible: () => boolean) => {
    if (disposed) return;
    if (timer) clearTimeout(timer);
    const delay = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)];
    timer = setTimeout(() => {
      timer = undefined;
      if (disposed) return;
      if (isVisible()) void refresh(getState().activeBucket).finally(() => scheduleNext(isVisible));
      else scheduleNext(isVisible);
    }, delay);
  };

  const refresh = async (bucket = getState().activeBucket, _options: { fromPolling?: boolean } = {}) => {
    const targetBucket = bucket || 'active';
    const seq = ++requestSeq;
    const previousBucketState = getState().readStateByBucket[targetBucket] || createReadState<TaskOverview>(`workbench-tasks:${targetBucket}`);
    const nextBucketState = beginRead(previousBucketState, seq);
    const base = getState();
    setState({
      ...base,
      activeBucket: targetBucket,
      readStateByBucket: { ...base.readStateByBucket, [targetBucket]: nextBucketState },
      readState: beginRead(base.readState, seq),
      slow: false
    });
    const slowTimer = setTimeout(() => {
      if (seq === requestSeq) setState({ ...getState(), slow: true });
    }, SLOW_THRESHOLD_MS);
    try {
      const overview = await deps.loadOverview(targetBucket);
      clearTimeout(slowTimer);
      if (seq !== requestSeq) return;
      failures = 0;
      const current = getState();
      const itemsByBucket = { ...current.itemsByBucket, [targetBucket]: overview.items };
      const succeededBucket = succeedRead(nextBucketState, seq, overview, overview.asOf, overview.missingSources);
      const combined: TaskOverview = {
        ...overview,
        items: current.activeBucket === targetBucket ? overview.items : (current.itemsByBucket[current.activeBucket] || [])
      };
      setState({
        ...current,
        overview: combined,
        counts: overview.counts,
        itemsByBucket,
        readStateByBucket: { ...current.readStateByBucket, [targetBucket]: succeededBucket },
        readState: succeedRead(current.readState, seq, combined, overview.asOf, overview.missingSources),
        slow: false
      });
    } catch (error) {
      clearTimeout(slowTimer);
      if (seq !== requestSeq) return;
      failures += 1;
      const current = getState();
      const failedBucket = failRead(nextBucketState, seq, error);
      const failedCombined = failRead(current.readState, seq, error);
      const forbidden = failedCombined.phase === 'forbidden';
      setState({
        ...current,
        overview: forbidden ? undefined : current.overview,
        counts: forbidden ? undefined : current.counts,
        itemsByBucket: forbidden ? {} : current.itemsByBucket,
        readStateByBucket: { ...current.readStateByBucket, [targetBucket]: failedBucket },
        readState: forbidden ? failedCombined : { ...failedCombined, phase: current.readState.data ? 'stale' : 'error' },
        slow: false
      });
    }
  };

  return {
    getState,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refresh,
    setBucket(bucket: string) {
      const current = getState();
      if (current.activeBucket === bucket) return;
      const items = current.itemsByBucket[bucket];
      setState({
        ...current,
        activeBucket: bucket,
        overview: current.overview ? { ...current.overview, items: items || [] } : current.overview
      });
    },
    getBucketItems(bucket: string) {
      const current = getState();
      return current.itemsByBucket[bucket] || (current.activeBucket === bucket ? current.overview?.items || [] : []);
    },
    startPolling(isVisible: () => boolean) {
      if (timer || disposed || !isVisible()) return;
      scheduleNext(isVisible);
    },
    stopPolling() {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
    getTask(taskId: string) { return getState().overview?.items.find((item) => item.id === taskId); }
  };
}

export type WorkbenchTaskStore = ReturnType<typeof createTaskStore>;
