import React, { useCallback, useState } from 'react';
import { AlertCircle, Check, Loader2, Quote, RotateCcw, X } from 'lucide-react';
import { api } from '../api';
import type { ProfileCandidate } from '@litigation/shared';
import {
  MANUAL_OVERWRITE_CONFIRM,
  countReviewEntries,
  type CandidateReviewGroup,
  type CandidateReviewEntry
} from '../profileCandidateReview';

/**
 * v0.145 案件概况「待确认」区（纯展示组件）。
 *
 * 渲染规则（契约）：
 * - 只在「自动提取」结果下挂载；无候选/无冲突时返回 null，不占版面；
 * - 按字段分组，每条显示 value、quote 与出处（文书类型 · 来源材料 · 页码）；
 * - 冲突的两条并排（grid 双列）且不预选：没有 radio/checked，律师只能点「采纳」；
 * - 采纳命后端 409 手填保护时，在该条内展开「该字段你手动改过，确认覆盖？」二次确认；
 * - 失败信息由 errorMessage 传入并 role="alert" 显示，不在组件里吞掉。
 */

export interface CandidateOverwritePrompt {
  candidateId: string;
  /** 冲突字段中文名，便于提示「案号」而不是只显示一句话。 */
  fieldLabel?: string;
  /** 服务端 409 的原始 message，作为补充说明展示。 */
  backendMessage?: string;
}

const ENTRY_BUTTON = 'flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium cursor-pointer disabled:opacity-50';
const ACCEPT_BUTTON = `${ENTRY_BUTTON} border-[#c98899] bg-white text-[#9f1e3a] hover:bg-[#fdf5f7]`;
const REJECT_BUTTON = `${ENTRY_BUTTON} border-slate-300 bg-white text-slate-600 hover:border-slate-400`;
const OVERWRITE_BUTTON = `${ENTRY_BUTTON} border-transparent bg-[#9f1e3a] text-white`;

const entryQuote = (entry: CandidateReviewEntry): string => `「${entry.quote}」`;

/**
 * 已忽略候选的恢复入口（v0.146）。
 *
 * 驳回会按 (字段, 归一值) 长期抑制该取值，所以必须给一条撤销路径——否则误驳一次就再也看不到这条候选。
 * 自包含：首次展开才拉取，恢复成功后回调父级重新拉 pending。
 */
export const RejectedCandidatesToggle: React.FC<{ caseId: string; onRestored?: () => void }> = ({ caseId, onRestored }) => {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ProfileCandidate[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api.listProfileCandidates(caseId, { status: 'rejected' });
      setItems(result.candidates);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoaded(true);
    }
  }, [caseId]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !loaded) void load();
  };

  const reopen = async (id: string) => {
    setBusyId(id);
    setError('');
    try {
      await api.reopenProfileCandidate(caseId, id);
      setItems((current) => current.filter((item) => item.id !== id));
      onRestored?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mt-3 text-[11px] text-slate-500">
      <button type="button" onClick={toggle} className="cursor-pointer text-[#9f1e3a] hover:underline">
        {open ? '收起已忽略' : `已忽略候选${loaded ? `（${items.length} 条）` : ''} · 可恢复`}
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          {error && <p role="alert" className="text-rose-700">{error}</p>}
          {!error && loaded && items.length === 0 && <p>没有已忽略的候选。</p>}
          {items.map((item) => (
            <div key={item.id} data-testid={`rejected-entry-${item.id}`} className="flex items-start gap-2 rounded-md border border-slate-200 bg-white px-2 py-1.5">
              <span className="min-w-0 flex-1 break-all text-slate-700">{item.value}</span>
              <button
                type="button"
                disabled={busyId === item.id}
                onClick={() => void reopen(item.id)}
                className="flex shrink-0 items-center gap-1 rounded border border-slate-300 px-2 py-0.5 cursor-pointer disabled:opacity-50"
              >
                {busyId === item.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}恢复
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const ProfileCandidateReview: React.FC<{
  groups: CandidateReviewGroup[];
  busyId?: string | null;
  errorMessage?: string;
  overwritePrompt?: CandidateOverwritePrompt | null;
  onAccept: (entryId: string) => void;
  onReject: (entryId: string) => void;
  onConfirmOverwrite: (entryId: string) => void;
  onCancelOverwrite: () => void;
}> = ({ groups, busyId = null, errorMessage = '', overwritePrompt = null, onAccept, onReject, onConfirmOverwrite, onCancelOverwrite }) => {
  if (groups.length === 0) return null;
  const total = countReviewEntries(groups);

  return (
    <section
      data-testid="profile-candidate-review"
      aria-label="待确认（自动抽取）"
      className="mt-4 rounded-lg border border-[#e7c9d2] bg-[#fffafc] p-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-xs font-semibold text-[#9f1e3a]">待确认 · 自动抽取候选（{total} 条）</h3>
        <p className="text-[11px] leading-5 text-slate-500">符合条件的空项可自动补入。以下候选需点「采纳」才写入概况，冲突不预选。</p>
      </div>

      {errorMessage && (
        <p role="alert" data-testid="candidate-review-error" className="mt-2 flex items-start gap-1.5 rounded-md bg-rose-50 px-2.5 py-2 text-[11px] leading-5 text-rose-700">
          <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />{errorMessage}
        </p>
      )}

      <div className="mt-3 space-y-3">
        {groups.map((group) => {
          const parallel = Boolean(group.conflictId) && group.entries.length > 1;
          return (
            <div key={group.field} data-testid={`candidate-group-${group.field}`}>
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-xs font-medium text-slate-700">{group.label}</span>
                {group.message && <span data-testid="candidate-conflict-message" className="text-[11px] text-amber-700">{group.message}</span>}
              </div>
              <div
                data-testid={`candidate-entries-${group.field}`}
                data-layout={parallel ? 'side-by-side' : 'stacked'}
                className={parallel ? 'mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-2' : 'mt-1.5 space-y-2'}
              >
                {group.entries.map((entry) => {
                  const busy = busyId === entry.id;
                  const prompting = overwritePrompt?.candidateId === entry.id;
                  return (
                    <article
                      key={entry.id}
                      data-candidate-id={entry.id}
                      data-testid={`candidate-entry-${entry.id}`}
                      className="rounded-md border border-slate-200 bg-white px-3 py-2"
                    >
                      <p className="break-all text-[13px] font-medium text-slate-800">{entry.value}</p>
                      <blockquote className="mt-1 flex items-start gap-1 text-[11px] leading-5 text-slate-500">
                        <Quote className="mt-1 h-3 w-3 shrink-0 text-slate-300" />
                        <span className="break-all">{entry.quote ? entryQuote(entry) : '（抽取层未给出原文引用）'}</span>
                      </blockquote>
                      {!entry.sourceChanged && !entry.quoteVerified && <p className="mt-1 text-[11px] text-amber-700">引文未逐字命中原文，请人工核对</p>}
                      <p data-testid="candidate-locator" className="mt-1 break-all text-[11px] text-slate-400">出处：{entry.locator}</p>
                      {entry.reason && <p className="mt-1 break-all text-[11px] text-slate-500">待确认原因：{entry.reason}</p>}

                      {prompting ? (
                        <div data-testid="candidate-overwrite-prompt" className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2">
                          <p className="text-[11px] font-medium leading-5 text-amber-800">
                            {group.label}｜{MANUAL_OVERWRITE_CONFIRM}
                          </p>
                          {overwritePrompt?.backendMessage && (
                            <p className="mt-0.5 break-all text-[11px] leading-5 text-amber-700">服务端说明：{overwritePrompt.backendMessage}</p>
                          )}
                          <div className="mt-2 flex flex-wrap gap-2">
                            <button
                              type="button"
                              data-testid="candidate-overwrite-confirm"
                              disabled={busy || entry.sourceChanged}
                              onClick={() => onConfirmOverwrite(entry.id)}
                              className={OVERWRITE_BUTTON}
                            >
                              {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}确认覆盖
                            </button>
                            <button
                              type="button"
                              data-testid="candidate-overwrite-cancel"
                              disabled={busy}
                              onClick={onCancelOverwrite}
                              className={REJECT_BUTTON}
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button
                            type="button"
                            data-testid={`candidate-accept-${entry.id}`}
                            disabled={busy || entry.sourceChanged}
                            onClick={() => onAccept(entry.id)}
                            className={ACCEPT_BUTTON}
                          >
                            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}采纳
                          </button>
                          <button
                            type="button"
                            data-testid={`candidate-reject-${entry.id}`}
                            disabled={busy}
                            onClick={() => onReject(entry.id)}
                            className={REJECT_BUTTON}
                          >
                            <X className="h-3 w-3" />忽略
                          </button>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
