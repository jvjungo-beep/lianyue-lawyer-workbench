import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarClock, CheckCircle2, FileSpreadsheet, Loader2, RefreshCw, ShieldAlert, X } from 'lucide-react';
import type { BusinessControlSourceInfo, BusinessControlSyncResult, CaseSummary } from '@litigation/shared';
import { api } from '../api';
import { ApiError } from '../api/client';
import { SearchableCaseSelect } from './SearchableCaseSelect';
import { businessControlRequestKey, normalizeBusinessControlOverrides, shouldAcceptBusinessControlPreview } from '../businessControlPreview';

type PreviewResult = BusinessControlSyncResult & { previewFingerprint?: string; sourceSha256?: string };

interface BusinessControlSyncModalProps {
  open: boolean;
  cases: CaseSummary[];
  onClose: () => void;
  onSynced: (message: string) => Promise<void> | void;
}

export const BusinessControlSyncModal: React.FC<BusinessControlSyncModalProps> = ({
  open,
  cases,
  onClose,
  onSynced
}) => {
  const [sources, setSources] = useState<BusinessControlSourceInfo[]>([]);
  const [selectedPath, setSelectedPath] = useState('');
  const [includePast, setIncludePast] = useState(false);
  const [caseOverrides, setCaseOverrides] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewKey, setPreviewKey] = useState('');
  const previewSequence = useRef(0);
  const sourcesSequence = useRef(0);
  const [loadingSources, setLoadingSources] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const activeRequestKey = businessControlRequestKey({ sourcePath: selectedPath, caseOverrides, includePast });
  const latestPreviewKeyRef = useRef('');
  const selectedPathRef = useRef(selectedPath);
  const includePastRef = useRef(includePast);
  selectedPathRef.current = selectedPath;
  includePastRef.current = includePast;

  const runPreview = useCallback(
    async (pathToUse: string, overrides: Record<string, string>, past: boolean) => {
      if (!pathToUse.trim()) return;
      const sequence = ++previewSequence.current;
      const request = { sourcePath: pathToUse.trim(), caseOverrides: normalizeBusinessControlOverrides(overrides), includePast: past };
      const requestKey = businessControlRequestKey(request);
      latestPreviewKeyRef.current = requestKey;
      setPreview(null);
      setPreviewKey('');
      setPreviewing(true);
      setError('');
      try {
        const res = await api.previewBusinessControlSync(request) as PreviewResult;
        if (!shouldAcceptBusinessControlPreview({
          responseSequence: sequence, activeSequence: previewSequence.current,
          responseKey: requestKey, activeKey: latestPreviewKeyRef.current
        })) return;
        setPreview(res);
        setPreviewKey(requestKey);
      } catch (err) {
        if (sequence !== previewSequence.current) return;
        setPreview(null);
        setPreviewKey('');
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (sequence === previewSequence.current) setPreviewing(false);
      }
    },
    []
  );

  const loadSources = useCallback(async () => {
    const sequence = ++sourcesSequence.current;
    setLoadingSources(true);
    setError('');
    try {
      const res = await api.listBusinessControlSources();
      if (sequence !== sourcesSequence.current) return;
      setSources(res.sources);
      if (res.sources.length > 0 && !selectedPathRef.current) {
        const firstPath = res.sources[0].path;
        setSelectedPath(firstPath);
        await runPreview(firstPath, {}, includePastRef.current);
      }
    } catch (err) {
      if (sequence === sourcesSequence.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (sequence === sourcesSequence.current) setLoadingSources(false);
    }
  }, [runPreview]);

  useEffect(() => {
    previewSequence.current += 1;
    sourcesSequence.current += 1;
    setPreview(null);
    setPreviewKey('');
    latestPreviewKeyRef.current = '';
    setPreviewing(false);
    if (!open) return;
    setCaseOverrides({});
    void loadSources();
    // 只在打开/关闭时初始化；路径和选项变化由各自处理器精确触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const invalidatePreview = () => {
    previewSequence.current += 1;
    setPreview(null);
    setPreviewKey('');
    latestPreviewKeyRef.current = '';
    setPreviewing(false);
  };

  const handleSelectSource = (nextPath: string) => {
    sourcesSequence.current += 1;
    setLoadingSources(false);
    setSelectedPath(nextPath);
    setCaseOverrides({});
    void runPreview(nextPath, {}, includePast);
  };

  const handleOverrideCase = (recordKey: string, nextCaseId: string) => {
    if (!nextCaseId || nextCaseId === '__NONE__') return;
    const updated = { ...caseOverrides, [recordKey]: nextCaseId };
    setCaseOverrides(updated);
    void runPreview(selectedPath, updated, includePast);
  };

  const handleApply = async () => {
    if (!selectedPath.trim() || applying || !preview) return;
    if (!preview.previewFingerprint || previewKey !== activeRequestKey) {
      setError('当前路径、案件映射或选项已变化，请重新预演核对后再同步');
      return;
    }
    setApplying(true);
    setError('');
    try {
      const applyPayload = {
        sourcePath: selectedPath.trim(),
        caseOverrides: normalizeBusinessControlOverrides(caseOverrides),
        includePast,
        previewFingerprint: preview.previewFingerprint
      };
      const result = await api.applyBusinessControlSync(applyPayload);
      await onSynced(
        `已完成只读备份并同步：新增 ${result.createdCount} 条、更新 ${result.updatedCount} 条、已存在跳过 ${result.existingCount} 条`
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      if (err instanceof ApiError && (err.status === 409 || err.code === 'BUSINESS_CONTROL_PREVIEW_STALE')) {
        // 指纹失效后立即回到逐行预演，列出最新目标与差异，禁止沿用旧确认写入。
        invalidatePreview();
        if (selectedPath.trim()) void runPreview(selectedPath, caseOverrides, includePast);
      }
    } finally {
      setApplying(false);
    }
  };

  const candidateLabel = (ids: string[] | undefined) => {
    if (!ids || ids.length === 0) return '';
    return ids.map((id) => {
      const found = cases.find((item) => item.id === id);
      return found ? `${found.name}${found.caseNumber ? `（${found.caseNumber}）` : ''}` : id;
    }).join('、');
  };

  const valueDiffLines = (item: BusinessControlSyncResult['items'][number]) => {
    const previous = item.previousValues;
    const next = item.nextValues;
    if (!previous && !next) return [];
    const fields: Array<{ key: keyof NonNullable<typeof next>; label: string }> = [
      { key: 'eventType', label: '类型' },
      { key: 'title', label: '标题' },
      { key: 'eventDate', label: '日期' },
      { key: 'eventTime', label: '时间' },
      { key: 'place', label: '地点' },
      { key: 'notes', label: '备注' },
      { key: 'preservationCourt', label: '保全法院' },
      { key: 'propertySummary', label: '财产/标的' },
      { key: 'remindBeforeDays', label: '提醒' }
    ];
    const format = (value: unknown) => {
      if (Array.isArray(value)) return value.length ? `${value.join('/')}天` : '（无）';
      return value === undefined || value === null || value === '' ? '（空）' : String(value);
    };
    const lines: string[] = [];
    for (const field of fields) {
      const before = previous ? previous[field.key] : undefined;
      const after = next ? next[field.key] : undefined;
      if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) continue;
      lines.push(`${field.label}：${format(before)} → ${format(after)}`);
    }
    return lines;
  };

  const actionLabel = (action: string) => {
    if (action === 'created' || action === 'register-and-create') return '将新增';
    if (action === 'updated') return '将更新';
    if (action === 'existing') return '已存在';
    return '跳过';
  };

  const actionClass = (action: string) => {
    if (action === 'created' || action === 'register-and-create') return 'bg-emerald-100 text-emerald-800';
    if (action === 'updated') return 'bg-sky-100 text-sky-800';
    if (action === 'existing') return 'bg-slate-100 text-slate-600';
    return 'bg-amber-100 text-amber-800';
  };

  const actionableCount = (preview?.createdCount || 0) + (preview?.updatedCount || 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[#dce1e8] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[#17243a]">
              <FileSpreadsheet className="h-4 w-4 text-[#a61e3c]" />
              同步案件总控排期表格（开庭 / 财产保全到期）
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              全程仅读取总控文件副本，写入前自动用 <code className="rounded bg-slate-100 px-1">VACUUM INTO</code> 备份本地台账；绝不改写源文件、不推算法定保全期限。
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto thin-scroll p-5 space-y-4">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
              {error}
            </div>
          )}

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-[#17243a]">1. 选择总控排期文件（自动发现）</h3>
              <button
                type="button"
                onClick={() => void loadSources()}
                disabled={loadingSources}
                className="flex items-center gap-1 text-[11px] text-slate-500 hover:text-[#17243a] cursor-pointer"
              >
                <RefreshCw className={`h-3 w-3 ${loadingSources ? 'animate-spin' : ''}`} />重新发现
              </button>
            </div>
            {sources.length > 0 && (
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                {sources.map((src) => {
                  const active = selectedPath === src.path;
                  return (
                    <button
                      key={src.path}
                      type="button"
                      onClick={() => handleSelectSource(src.path)}
                      className={`rounded-lg border px-3 py-2.5 text-left transition cursor-pointer ${active ? 'border-[#a61e3c] bg-[#fff8fa]' : 'border-slate-200 bg-white hover:bg-slate-50'}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium text-slate-800">{src.name}</span>
                        <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">{src.label}</span>
                      </div>
                      <div className="mt-1 truncate font-mono text-[10px] text-slate-400" title={src.path}>
                        {src.path}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <input
                value={selectedPath}
                onChange={(e) => {
                  sourcesSequence.current += 1;
                  setLoadingSources(false);
                  setSelectedPath(e.target.value);
                  setCaseOverrides({});
                  invalidatePreview();
                }}
                placeholder="或粘贴本地 .xlsx / .csv / deadlines.json 排期文件完整路径"
                className="field-control h-9 min-w-[260px] flex-1 px-3 text-xs font-mono"
              />
              <label className="flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includePast}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setIncludePast(checked);
                    if (selectedPath.trim()) void runPreview(selectedPath, caseOverrides, checked);
                  }}
                />
                包含历史已过日期
              </label>
              <button
                type="button"
                disabled={!selectedPath.trim() || previewing}
                onClick={() => void runPreview(selectedPath, caseOverrides, includePast)}
                className="btn-secondary h-9 px-3 text-xs cursor-pointer disabled:opacity-50"
              >
                {previewing ? '预览核对中…' : '预演比对'}
              </button>
            </div>
          </section>

          {preview && (
            <section className="space-y-3">
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
                <span className="font-medium text-slate-800">预演比对结果：共 {preview.total} 条</span>
                <span className="text-emerald-700">可新增 {preview.createdCount}</span>
                <span className="text-sky-700">可更新 {preview.updatedCount}</span>
                <span className="text-slate-500">已存在去重 {preview.existingCount}</span>
                <span className="text-amber-700">跳过 {preview.skippedCount}</span>
              </div>

              <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200">
                {preview.items.map((item) => (
                  <div key={item.recordKey} className="space-y-2 px-3.5 py-3 text-xs">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="inline-flex items-center gap-1 font-medium text-slate-900">
                            {item.eventType.includes('保全') ? (
                              <ShieldAlert className="h-3.5 w-3.5 text-amber-600" />
                            ) : (
                              <CalendarClock className="h-3.5 w-3.5 text-[#a61e3c]" />
                            )}
                            {item.caseName}
                          </span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">{item.eventType}</span>
                          {item.eventDate && (
                            <span className="font-mono text-[11px] text-slate-700">
                              {item.eventDate}{item.eventTime ? ` ${item.eventTime}` : ''}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 text-[11px] text-slate-500">
                          {item.caseno ? `${item.caseno} · ` : ''}
                          {item.place || item.preservationCourt || ''}
                          {item.propertySummary ? ` · ${item.propertySummary}` : ''}
                        </div>
                        <div className="mt-1 text-[11px] text-slate-500">
                          来源：{item.sourceLabel || '总控'} · 行号 #{String(item.recordId)}
                          {item.sourceCasePath ? ` · ${item.sourceCasePath}` : ''}
                        </div>
                        <div className="mt-1 text-[11px] text-slate-600">
                          {item.targetCaseName
                            ? `最终目标：${item.targetCaseName}（${item.reason}）`
                            : item.reason}
                        </div>
                        {candidateLabel(item.candidateCaseIds) && (
                          <div className="mt-1 text-[11px] text-slate-500">
                            候选：{candidateLabel(item.candidateCaseIds)}
                          </div>
                        )}
                        {valueDiffLines(item).length > 0 && (
                          <div className="mt-1 space-y-0.5 rounded border border-slate-100 bg-slate-50/70 px-2 py-1 text-[10px] text-slate-600">
                            {valueDiffLines(item).map((line) => <div key={line}>{line}</div>)}
                          </div>
                        )}
                      </div>
                      <span className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-medium ${actionClass(item.action)}`}>
                        {actionLabel(item.action)}
                      </span>
                    </div>

                    {item.needsCaseSelection && (
                      <div className="rounded border border-amber-200 bg-amber-50/60 p-2">
                        <div className="mb-1 text-[10px] font-medium text-amber-900">请人工指定已有在册案件（不重复建案）：</div>
                        <SearchableCaseSelect
                          cases={
                            item.candidateCaseIds?.length
                              ? cases.filter((c) => item.candidateCaseIds!.includes(c.id))
                              : cases
                          }
                          value={caseOverrides[item.recordKey] || ''}
                          createValue="__NONE__"
                          onChange={(val) => handleOverrideCase(item.recordKey, val)}
                        />
                      </div>
                    )}
                  </div>
                ))}
                {preview.items.length === 0 && (
                  <div className="px-4 py-6 text-center text-xs text-slate-400">
                    该文件中没有识别到符合条件的开庭或保全到期排期记录。
                  </div>
                )}
              </div>
            </section>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="text-[11px] text-slate-500">
            按 <code className="rounded bg-white px-1">business-control:</code> 去重；未明确保全到期日仅跳过，绝不推算。
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="btn-secondary px-3 py-1.5 text-xs cursor-pointer">
              取消
            </button>
            <button
              type="button"
              disabled={applying || previewing || !preview || !preview.previewFingerprint || previewKey !== activeRequestKey || actionableCount === 0}
              onClick={() => void handleApply()}
              className="brand-primary flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white cursor-pointer disabled:opacity-45"
            >
              {applying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              {applying ? '正在备份并同步…' : `备份台账并同步（${actionableCount} 条）`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
