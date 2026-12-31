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
  loadOverview: (bucket?: string, cursor?: string, limit?: number) => Promise<TaskOverview>;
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
  /** 用户已展开的页数（每页 50 条）；轮询时按该深度取足已读范围，不缩回首屏。 */
  const PAGE_SIZE = 50;
  const pageCountByBucket: Record<string, number> = {};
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
      const validate = (response: TaskOverview | undefined) => {
        if (!response?.counts || !Array.isArray(response.items) || !response.asOf) throw new Error('任务快照无效');
        return response;
      };
      const previous = new Map((state.itemsByBucket[bucket] || []).map(item => [item.id, item]));
      let response: TaskOverview;
      if (cursor) {
        const loaded = validate(await deps.loadOverview(bucket, cursor));
        if (!latest()) return;
        const merged = new Map(previous);
        for (const item of loaded.items) {
          const old = previous.get(item.id);
          merged.set(item.id, old && (old.revision || 0) > (item.revision || 0) ? old : item);
        }
        response = { ...loaded, items: [...merged.values()] };
        pageCountByBucket[bucket] = Math.max(1, pageCountByBucket[bucket] || 1) + 1;
      } else {
        const targetPages = Math.max(1, pageCountByBucket[bucket] || 1);
        const initialLimit = Math.min(100, targetPages * PAGE_SIZE);
        let current = validate(await deps.loadOverview(bucket, undefined, initialLimit));
        if (!latest()) return;
        const merged = new Map<string, TaskRunRecord>();
        const addItems = (items: TaskRunRecord[]) => {
          for (const item of items) {
            const prior = previous.get(item.id);
            // 轮询窗口只保留本次服务端返回的 ID（已删/越权任务不滞留），但同 ID 较高 revision 不被旧值回退。
            const candidate = prior && (prior.revision || 0) > (item.revision || 0) ? prior : item;
            const existing = merged.get(item.id);
            if (!existing || (candidate.revision || 0) >= (existing.revision || 0)) merged.set(item.id, candidate);
          }
        };
        addItems(current.items);
        let last = current;
        let fetchedPageUnits = Math.ceil(initialLimit / PAGE_SIZE);
        let nextCursor = current.nextCursor;
        while (nextCursor && fetchedPageUnits < targetPages) {
          if (!latest()) return;
          const remainingLimit = Math.min(100, (targetPages - fetchedPageUnits) * PAGE_SIZE);
          const next = validate(await deps.loadOverview(bucket, nextCursor, remainingLimit));
          if (!latest()) return;
          addItems(next.items);
          last = next;
          fetchedPageUnits += Math.ceil(remainingLimit / PAGE_SIZE);
          nextCursor = next.nextCursor;
        }
        response = { ...last, items: [...merged.values()] };
      }
      const overview = response;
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
        for (const key of Object.keys(pageCountByBucket)) delete pageCountByBucket[key];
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
