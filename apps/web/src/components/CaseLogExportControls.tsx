import React, { useEffect, useRef, useState } from 'react';
import { Download, FileImage, FileText, HardDriveDownload, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import type { CaseWorkLogExportResult, CollabScope, LogBackupJob, LogExportPreview } from '@litigation/shared';
import { api } from '../api';
import {
  backupStateLabel,
  canShowBackupSuccess,
  newLogOperationId,
  normalizeLogBackupJob
} from '../caseLogRecovery';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatBytes(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '待计算';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / 1024 / 1024).toFixed(1)} MiB`;
}

export interface ClientEntryDraft {
  included: boolean;
  content: string;
  needsReview?: boolean;
}

function PlanDetails({ plan, scope, clientSelection, onClientSelectionChange, personalV2 = false }: {
  plan: LogExportPreview;
  scope: CollabScope;
  clientSelection?: Record<string, ClientEntryDraft>;
  onClientSelectionChange?: (next: Record<string, ClientEntryDraft>) => void;
  personalV2?: boolean;
}) {
  const isBackup = plan.purpose === 'log_backup';
  const formatText = plan.formats?.length
    ? plan.formats.join(' + ')
    : isBackup
      ? '加密日志备份包（.lhb）'
      : '计划未提供格式';
  const dateRangeText = plan.dateRange
    ? `${plan.dateRange.from} 至 ${plan.dateRange.to}`
    : isBackup
      ? '计划未提供日期范围'
      : '无日期';
  return <div className="mt-2 space-y-1 rounded border border-slate-200 bg-white p-2.5 text-[11px] leading-5 text-slate-600">
    <p><strong>案件：</strong>{plan.caseName || '本案'}{plan.caseNumber ? `（${plan.caseNumber}）` : ''}</p>
    <p><strong>范围：</strong>{plan.caseIds.length === 1 ? '本案' : `${plan.caseIds.length} 个案件`} · {plan.shareScopeLabel || (scope === 'team' ? '团队中央授权快照' : '本机私有（仅本机）')} · 落点：{plan.destinationLabel || plan.destinationId}</p>
    <p><strong>来源：</strong>{plan.source === 'remote' ? '团队中央日志' : '本机日志'}；<strong>日期范围：</strong>{dateRangeText}；<strong>格式：</strong>{formatText}{personalV2 && isBackup ? '（仅预览，未生成备份文件）' : ''}</p>
    <p><strong>数量：</strong>有效 {plan.entryCount} 条{plan.versionCount !== undefined ? ` · 历史 ${plan.versionCount} 版` : ''}{plan.deletedCount !== undefined ? ` · 删除 ${plan.deletedCount} 条` : ''} · 预计 {formatBytes(plan.estimatedBytes)}</p>
    {plan.purpose === 'log_backup' && <p><strong>空间：</strong>生成＋验包峰值约 {formatBytes(plan.estimatedPeakBytes)}；目标余量 {plan.availableBytes === null ? '未知' : plan.availableBytes === undefined ? '未知' : formatBytes(plan.availableBytes)}；新旧包并存：{plan.newOldCoexist ? '是（不清理旧包）' : '否/未知'}；同盘风险：本机目录与主机故障可能同时丢失。</p>}
    <p><strong>快照：</strong>{new Date(plan.capturedAt).toLocaleString('zh-CN')} · 计划 {plan.planId}{plan.watermark !== undefined ? ` · H=${plan.watermark}` : ''} · 有效至 {new Date(plan.expiresAt).toLocaleString('zh-CN')}</p>
    {plan.exclusions.length > 0 && <div className="rounded bg-amber-50 p-2 text-amber-900"><strong>排除项：</strong>{plan.exclusions.map((item, index) => <p key={`${item.code}-${index}`}>{item.message}（{item.count}）</p>)}</div>}
    {(plan.suspectedDuplicates || []).length > 0 && <div className="rounded bg-rose-50 p-2 text-rose-800"><strong>疑似重复（导出前请逐条确认）：</strong>{(plan.suspectedDuplicates || []).map((item) => <p key={item.logIds.join(',')}>{item.date} · {item.message}</p>)}</div>}
    {plan.purpose === 'client_report' && <div className="rounded border border-slate-200 bg-slate-50 p-2">
      <div className="font-medium text-slate-700">
        {personalV2
          ? '逐条实际对客文本（V2 默认仅含中央授权的明确可对客内容；不含署名、历史、撤销项与内部批注；疑似重复或用途不明条目默认不选，请逐条确认）：'
          : plan.source === 'remote' || scope === 'team'
            ? '逐条实际对客文本（团队客户版候选按当前读权与导出计划生成，最终须逐条确认；显式内部记录已排除，请核对每一条候选与对客文本）：'
            : '逐条实际对客文本（本机客户版候选：未勾选「不可对客」的日志默认进入候选，显式内部记录已排除；最终仍须逐条确认或修改对客文本）：'}
      </div>
      {(plan.entries || []).length === 0 ? <p className="text-slate-400">没有可对客内容</p> : (
        <div className="mt-1 max-h-56 space-y-1.5 overflow-auto">
          {(plan.entries || []).map((entry) => {
            const draft = clientSelection?.[entry.logId];
            const included = draft ? draft.included : !entry.needsReview;
            return (
              <div key={entry.logId} className={`rounded border p-2 ${entry.needsReview ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-white'}`}>
                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    aria-label={`纳入客户版 ${entry.date}`}
                    checked={included}
                    disabled={!onClientSelectionChange}
                    onChange={(e) => {
                      if (!clientSelection || !onClientSelectionChange) return;
                      onClientSelectionChange({
                        ...clientSelection,
                        [entry.logId]: {
                          included: e.target.checked,
                          content: draft?.content ?? entry.content,
                          needsReview: entry.needsReview
                        }
                      });
                    }}
                  />
                  <span className="font-mono text-slate-500">{entry.date}</span>
                  {entry.needsReview && <span className="rounded bg-amber-100 px-1 text-[10px] text-amber-800">待核实：请逐条确认</span>}
                </div>
                {onClientSelectionChange ? (
                  <textarea
                    aria-label={`对客文本 ${entry.date}`}
                    value={draft?.content ?? entry.content}
                    onChange={(e) => {
                      if (!clientSelection || !onClientSelectionChange) return;
                      onClientSelectionChange({
                        ...clientSelection,
                        [entry.logId]: { included, content: e.target.value, needsReview: entry.needsReview }
                      });
                    }}
                    rows={2}
                    className="mt-1 w-full rounded border border-slate-200 bg-white px-2 py-1 text-slate-700"
                  />
                ) : (
                  <span className="ml-1.5 whitespace-pre-wrap break-words text-slate-700">{entry.content}</span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>}
  </div>;
}

interface Props {
  caseId: string;
  caseName?: string;
  scope: CollabScope;
  hasCustomerLogs: boolean;
  compact?: boolean;
  initialClientPlan?: LogExportPreview | null;
  onInitialClientPlanConsumed?: () => void;
  onDocumentsChanged: () => Promise<void>;
  onPreviewDocument: (docId: string) => void;
  onNotify?: (message: string) => void;
  /** 存在个人空间 V2 分区时，客户版导出改走 V2 中央过滤清单接口。 */
  personalV2ProfileId?: string;
}

export function CaseLogExportControls({
  caseId,
  caseName,
  scope,
  hasCustomerLogs,
  compact = false,
  initialClientPlan,
  onInitialClientPlanConsumed,
  onDocumentsChanged,
  onPreviewDocument,
  onNotify,
  personalV2ProfileId
}: Props) {
  const [clientPlan, setClientPlan] = useState<LogExportPreview | null>(null);
  const [clientSelection, setClientSelection] = useState<Record<string, ClientEntryDraft>>({});
  const [backupPlan, setBackupPlan] = useState<LogExportPreview | null>(null);
  const [exportResult, setExportResult] = useState<CaseWorkLogExportResult | null>(null);
  const [backupJob, setBackupJob] = useState<LogBackupJob | null>(null);
  const [backupPassword, setBackupPassword] = useState('');
  const [busy, setBusy] = useState<'client-plan' | 'client-run' | 'client-timeline' | 'backup-plan' | 'backup-run' | 'backup-query' | null>(null);
  const [error, setError] = useState('');
  const clientOperation = useRef('');
  const backupOperation = useRef('');
  const sequence = useRef(0);

  useEffect(() => {
    sequence.current += 1;
    setClientPlan(null);
    setClientSelection({});
    setBackupPlan(null);
    setExportResult(null);
    setBackupJob(null);
    setBackupPassword('');
    setError('');
    clientOperation.current = '';
    backupOperation.current = '';
  }, [caseId]);

  function applyClientPlan(plan: LogExportPreview) {
    clientOperation.current = newLogOperationId('client-export');
    setClientPlan(plan);
    setClientSelection(Object.fromEntries((plan.entries || []).map((entry) => [entry.logId, {
      included: !entry.needsReview,
      content: entry.content,
      needsReview: entry.needsReview
    }])));
    setBackupPlan(null);
    setExportResult(null);
    setError('');
  }

  // 自然语言命令已经生成预览计划时直接展开核对清单，避免律师在日志页重复点一次预览。
  useEffect(() => {
    if (!initialClientPlan) return;
    sequence.current += 1;
    setBusy(null);
    applyClientPlan(initialClientPlan);
    onInitialClientPlanConsumed?.();
    // 仅在传入新的预览计划时消费一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialClientPlan]);

  useEffect(() => {
    if (!backupJob || ['verified', 'failed'].includes(backupJob.state)) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const next = normalizeLogBackupJob(await api.getLogBackup(backupJob.jobId));
        if (!cancelled) setBackupJob(next);
      } catch (err) {
        if (!cancelled) setError(`备份任务查询失败：${errorText(err)}；保留最后已知状态 ${backupJob.state}，不会报成功。`);
      }
    }, 1000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [backupJob]);

  async function previewClient() {
    if ((!hasCustomerLogs && !personalV2ProfileId) || busy) return;
    const seq = ++sequence.current;
    setBusy('client-plan');
    setError('');
    try {
      const plan = personalV2ProfileId
        ? await api.previewWorkLogV2Export({
          profileId: personalV2ProfileId, purpose: 'client_report',
          caseId, destinationId: `case-client-report:${caseId}`
        }).then((response) => response.plan)
        : await api.createLogExportPreview({
          scope,
          purpose: 'client_report',
          caseIds: [caseId],
          destinationId: `case-client-report:${caseId}`
        });
      if (seq !== sequence.current) return;
      applyClientPlan(plan);
    } catch (err) {
      if (seq === sequence.current) setError(`客户版导出预览失败：${errorText(err)}`);
    } finally {
      if (seq === sequence.current) setBusy(null);
    }
  }

  async function executeClient() {
    if (!clientPlan || busy) return;
    const plan = clientPlan;
    const operationId = clientOperation.current || (clientOperation.current = newLogOperationId('client-export'));
    const seq = ++sequence.current;
    setBusy('client-run');
    setError('');
    try {
      const confirmedEntries = (plan.entries || []).map((entry) => ({
        logId: entry.logId,
        included: clientSelection[entry.logId]?.included ?? !entry.needsReview,
        clientContent: clientSelection[entry.logId]?.content ?? entry.content
      }));
      if (!confirmedEntries.some((entry) => entry.included)) {
        setError('请至少勾选一条对客内容后再生成客户版');
        setBusy(null);
        return;
      }
      const result = personalV2ProfileId
        ? await api.executeWorkLogV2Export(caseId, {
          profileId: personalV2ProfileId, operationId, planId: plan.planId,
          confirmedManifestDigest: plan.manifestDigest, confirmedEntries
        })
        : await api.exportCaseWorkLogs(caseId, {
          operationId,
          planId: plan.planId,
          confirmedManifestDigest: plan.manifestDigest,
          confirmedEntries
        });
      if (seq !== sequence.current) return;
      setExportResult(result);
      try {
        await onDocumentsChanged();
      } catch (refreshError) {
        if (seq === sequence.current) setError(`客户文件已生成（操作 ${operationId}），但案卷列表刷新失败：${errorText(refreshError)}。请勿重复生成，可先按原计划核实文件。`);
        return;
      }
      if (seq !== sequence.current) return;
      onPreviewDocument(result.wordDocument.id);
      onNotify?.('客户版文件已生成；尚未表示已发送给客户');
    } catch (err) {
      if (seq === sequence.current) setError(`客户版导出失败：${errorText(err)}；重试沿用原操作号与已确认计划。`);
    } finally {
      if (seq === sequence.current) setBusy(null);
    }
  }

  /** 只补生成 JPG 时间轴：复用原快照与原 Word，不生成第二份 Word。 */
  async function retryTimeline() {
    if (!exportResult || busy) return;
    const planId = exportResult.planId || clientPlan?.planId;
    const operationId = exportResult.operationId || clientOperation.current;
    if (!planId || !operationId) return;
    const seq = ++sequence.current;
    setBusy('client-timeline');
    setError('');
    try {
      const result = personalV2ProfileId
        ? await api.retryWorkLogV2ExportTimeline(caseId, { profileId: personalV2ProfileId, operationId, planId })
        : await api.retryClientExportTimeline(caseId, { operationId, planId });
      if (seq !== sequence.current) return;
      setExportResult(result);
      await onDocumentsChanged().catch(() => undefined);
      if (result.timelineDocument) onPreviewDocument(result.timelineDocument.id);
      onNotify?.(result.timelineDocument ? '时间轴已单独补生成，Word 未重复生成；尚未发送给客户' : (result.warning || '时间轴仍未生成，请核对原因'));
    } catch (err) {
      if (seq === sequence.current) setError(`补生成时间轴失败：${errorText(err)}；原 Word 与快照保持不变，未重复生成 Word。`);
    } finally {
      if (seq === sequence.current) setBusy(null);
    }
  }

  async function previewBackup() {
    if (busy) return;
    const seq = ++sequence.current;
    setBusy('backup-plan');
    setError('');
    try {
      const plan = personalV2ProfileId
        ? await api.previewWorkLogV2Export({
          profileId: personalV2ProfileId, purpose: 'log_backup',
          caseId, destinationId: `case-log-backup:${caseId}`
        }).then((response) => response.plan)
        : await api.createLogExportPreview({
          scope,
          purpose: 'log_backup',
          caseIds: [caseId],
          destinationId: `case-log-backup:${caseId}`
        });
      if (seq !== sequence.current) return;
      backupOperation.current = newLogOperationId('log-backup');
      setBackupPlan(plan);
      setBackupJob(null);
      setBackupPassword('');
      setClientPlan(null);
    } catch (err) {
      if (seq === sequence.current) setError(`本机备份预览失败：${errorText(err)}${scope === 'team' ? '；团队备份未配置或离线时不会改用旧缓存。' : '；未配置本机备份目录时请先完成后端受控配置。'}`);
    } finally {
      if (seq === sequence.current) setBusy(null);
    }
  }

  async function startBackup() {
    if (personalV2ProfileId) {
      setError('个人空间 V2 加密备份包（.lhb 新格式）生成尚未实施；本轮仅提供权限与洁净清单预览，未生成任何备份文件。');
      return;
    }
    if (!backupPlan || busy || backupPassword.length < 12) return;
    const plan = backupPlan;
    const operationId = backupOperation.current || (backupOperation.current = newLogOperationId('log-backup'));
    const seq = ++sequence.current;
    setBusy('backup-run');
    setError('');
    try {
      const job = normalizeLogBackupJob(await api.createLogBackup({
        operationId,
        planId: plan.planId,
        scope,
        caseIds: [caseId],
        destinationId: plan.destinationId,
        password: backupPassword
      }));
      if (seq === sequence.current) {
        setBackupJob(job);
        setBackupPassword('');
      }
    } catch (err) {
      if (seq === sequence.current) setError(`本机备份创建失败：${errorText(err)}；原操作号 ${operationId} 已保留，未显示成功。`);
    } finally {
      if (seq === sequence.current) setBusy(null);
    }
  }

  async function queryBackup() {
    if (!backupJob || busy) return;
    const expectedJobId = backupJob.jobId;
    const previousState = backupJob.state;
    const seq = ++sequence.current;
    setBusy('backup-query');
    setError('');
    try {
      const next = normalizeLogBackupJob(await api.getLogBackup(expectedJobId));
      if (seq === sequence.current && next.jobId === expectedJobId) setBackupJob(next);
    } catch (err) {
      if (seq === sequence.current) setError(`备份任务查询失败：${errorText(err)}；最后状态仍为 ${previousState}。`);
    } finally {
      if (seq === sequence.current) setBusy(null);
    }
  }

  return <div className={`${compact ? 'mt-2 max-h-[50vh] space-y-2 overflow-y-auto pr-0.5 text-xs thin-scroll' : 'mt-3 space-y-2 text-xs'}`} data-testid="case-log-export-controls">
    <p className="rounded border border-sky-200 bg-sky-50 px-2 py-1 text-[10.5px] leading-4 text-sky-800">
      {personalV2ProfileId
        ? '个人空间 V2 日志默认不对客；内部记录或未获准正文由中央先排除，绝不进入清单或成品。生成与发布分开，不自动发送；已改为不可对客后旧计划立即失效。'
        : scope === 'team'
          ? '团队日志：客户版候选按当前成员读权与导出计划生成，生成前请逐条核对待导出候选；内部记录请明确标记「不可对客」。生成与发布分开，不自动发送。'
          : '本机日志：未勾选「不可对客」的日志会默认进入客户版候选，请逐条核对后再生成；勾选「不可对客」的内部记录不会进入客户版。生成与发布分开，不自动发送。'}
    </p>
    {personalV2ProfileId && <p className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10.5px] leading-4 text-amber-800">V2 客户版导出已接入中央过滤清单；V2 备份当前仅提供权限与洁净清单预览，.lhb 新格式打包尚未实施，不会生成备份文件。</p>}
    <div className="flex flex-wrap items-center gap-1.5">
      <button type="button" disabled={(!hasCustomerLogs && !personalV2ProfileId) || Boolean(busy)} onClick={() => void previewClient()} className="btn-secondary flex items-center gap-1 px-2.5 py-1 text-[11px] cursor-pointer disabled:opacity-45">
        {busy === 'client-plan' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}导出客户版
      </button>
      <button type="button" disabled={Boolean(busy)} onClick={() => void previewBackup()} className="btn-secondary flex items-center gap-1 px-2.5 py-1 text-[11px] cursor-pointer disabled:opacity-45">
        {busy === 'backup-plan' ? <Loader2 className="h-3 w-3 animate-spin" /> : <HardDriveDownload className="h-3 w-3" />}一键导出本机备份
      </button>
      <span className="text-[10px] text-slate-400">{caseName || '本案'} · {scope === 'team' ? '团队来源' : '仅本机'} · 两种导出分别核对</span>
    </div>

    {clientPlan && <section className="rounded-lg border border-slate-200 bg-slate-50 p-2.5" aria-label="客户版导出预览">
      <div className="flex items-center justify-between gap-2"><strong>导出客户版 · 只读计划预览</strong><button type="button" onClick={() => setClientPlan(null)} className="text-slate-400 cursor-pointer">关闭</button></div>
      <PlanDetails plan={clientPlan} scope={scope} personalV2={Boolean(personalV2ProfileId)} clientSelection={clientSelection} onClientSelectionChange={(next) => {
        // 对客清单改选后必须换新操作号；原操作号绑定旧确认清单，二次提交会冲突。
        clientOperation.current = '';
        setClientSelection(next);
      }} />
      <div className="mt-2 flex justify-end"><button type="button" disabled={Boolean(busy)} onClick={() => void executeClient()} className="brand-primary px-3 py-1.5 text-[11px] text-white cursor-pointer disabled:opacity-45">{busy === 'client-run' ? '正在按固定计划生成…' : '确认范围并生成客户版'}</button></div>
    </section>}

    {backupPlan && <section className="rounded-lg border border-slate-200 bg-slate-50 p-2.5" aria-label="本机备份计划">
      <div className="flex items-center justify-between gap-2"><strong>本机备份 · 固定范围后生成并回读</strong><button type="button" onClick={() => { if (!backupJob || ['verified', 'failed'].includes(backupJob.state)) setBackupPlan(null); }} className="text-slate-400 cursor-pointer">关闭</button></div>
      <PlanDetails plan={backupPlan} scope={scope} personalV2={Boolean(personalV2ProfileId)} />
      {!backupJob && <div className="mt-2 space-y-2">
        <label className="block text-[11px] font-medium text-slate-700">独立恢复凭据（至少 12 个字符）<input aria-label="本机备份恢复凭据" type="password" value={backupPassword} onChange={(event) => setBackupPassword(event.target.value)} autoComplete="new-password" placeholder="仅随本机创建请求使用；不写入草稿或本地存储" className="field-control mt-1 w-full px-2.5 py-1.5 text-xs font-normal" /></label>
        <p className="text-[10px] leading-4 text-slate-500">请独立保管；遗失后可能无法解密验包。本机备份不等同于异地灾备。</p>
        <div className="flex justify-end"><button type="button" disabled={Boolean(busy) || backupPassword.length < 12} onClick={() => void startBackup()} className="brand-primary px-3 py-1.5 text-[11px] text-white cursor-pointer disabled:opacity-45">{busy === 'backup-run' ? '正在登记任务…' : '确认计划并开始备份'}</button></div>
      </div>}
    </section>}

    {backupJob && <section role="status" className={`rounded-lg border p-2.5 text-[11px] leading-5 ${backupJob.state === 'failed' ? 'border-rose-200 bg-rose-50 text-rose-800' : canShowBackupSuccess(backupJob) ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
      <div className="flex items-center justify-between gap-2"><strong>{canShowBackupSuccess(backupJob) ? <ShieldCheck className="mr-1 inline h-3.5 w-3.5" /> : null}{backupStateLabel(backupJob.state)}</strong><button type="button" disabled={Boolean(busy)} onClick={() => void queryBackup()} className="flex items-center gap-1 underline cursor-pointer"><RefreshCw className="h-3 w-3" />查询任务</button></div>
      <p>任务 {backupJob.jobId} · 操作 {backupJob.operationId} · 状态 {backupJob.state}</p>
      <p>范围：{backupJob.caseIds?.length ? `${backupJob.caseIds.length} 个案件` : '未委托明确条目'} · 有效 {backupJob.entryCount ?? '待确认'} 条 · 历史 {backupJob.versionCount ?? '待确认'} 版 · 删除 {backupJob.deletedCount ?? '待确认'} 条 · 大小 {formatBytes(backupJob.sizeBytes)}</p>
      {backupJob.location && <p className="break-all">位置：{backupJob.location}</p>}
      {backupJob.error && <p role="alert">失败原因：{backupJob.error}</p>}
      {backupJob.state === 'verified' && !canShowBackupSuccess(backupJob) && <p role="alert">任务缺少可验证的 backupId，不能显示备份成功。</p>}
      {!canShowBackupSuccess(backupJob) && backupJob.state !== 'failed' && <p>尚未完成隔离回读验证，不能视为可恢复备份。</p>}
      {canShowBackupSuccess(backupJob) && <p>备份已验证 · {backupJob.verifiedAt ? new Date(backupJob.verifiedAt).toLocaleString('zh-CN') : new Date(backupJob.updatedAt).toLocaleString('zh-CN')}。这不代表已发送或已完成异地灾备。</p>}
    </section>}

    {exportResult && <section className={`rounded-md border p-3 space-y-1.5 ${exportResult.warning ? 'border-amber-200 bg-amber-50' : 'border-emerald-200 bg-emerald-50/60'}`}>
      <p className={exportResult.warning ? 'text-amber-800' : 'text-emerald-800'}>{exportResult.warning || `客户版已生成 ${exportResult.entryCount} 条工作记录；Word 和可选 JPG 已保存到本案「客户工作日志」目录，尚未发送给客户。`}</p>
      <div className="text-[11px] leading-5 text-slate-600">
        <div>预览：已确认清单 {exportResult.planId || clientPlan?.planId || '—'}</div>
        <div>Word：{exportResult.wordDocument ? `已生成（${exportResult.wordDocument.fileName}）` : '未生成'}</div>
        <div>JPG 时间轴：{exportResult.timelineDocument ? `已生成（${exportResult.timelineDocument.fileName}）` : '未生成；Word 已生成，可单独补时间轴（复用同一快照，不重复生成 Word）'}</div>
        <div>登记：{(exportResult.steps?.registration?.docIds || [exportResult.wordDocument?.id, exportResult.timelineDocument?.id].filter(Boolean)).length} 份文件已登记案卷；不触发微信或邮件发送</div>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" onClick={() => onPreviewDocument(exportResult.wordDocument.id)} className="btn-secondary flex items-center gap-1.5 px-2.5 py-1 cursor-pointer"><FileText className="h-3.5 w-3.5" />打开 Word</button>
        {exportResult.timelineDocument && <button type="button" onClick={() => onPreviewDocument(exportResult.timelineDocument!.id)} className="btn-secondary flex items-center gap-1.5 px-2.5 py-1 cursor-pointer"><FileImage className="h-3.5 w-3.5" />打开 JPG</button>}
        {!exportResult.timelineDocument && (
          <button type="button" disabled={Boolean(busy)} onClick={() => void retryTimeline()} className="btn-secondary flex items-center gap-1.5 px-2.5 py-1 cursor-pointer disabled:opacity-45">
            {busy === 'client-timeline' ? <Loader2 className="h-3 w-3 animate-spin" /> : <FileImage className="h-3 w-3" />}补生成时间轴
          </button>
        )}
      </div>
    </section>}
    {error && <p role="alert" className="rounded border border-rose-200 bg-rose-50 p-2 text-[11px] leading-5 text-rose-700">{error}</p>}
  </div>;
}
