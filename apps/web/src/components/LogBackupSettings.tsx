import React, { useCallback, useEffect, useState } from 'react';
import { FileCheck2, HardDrive, Loader2, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import type { CollabSyncStatus, LogBackupInventory, LogBackupJob, LogBackupSelection, LogBackupSelectionCandidate } from '@litigation/shared';
import { api } from '../api';
import type { LogBackupVerification, VerifiedBackupSource } from '../api/teamCollab';
import { backupStateLabel, normalizeLogBackupJob, rememberVerifiedBackupScope } from '../caseLogRecovery';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatBytes(value: number | null | undefined): string {
  if (value === null || value === undefined) return '未知';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / 1024 / 1024).toFixed(2)} MiB`;
}

function JobSummary({ job }: { job: LogBackupJob }) {
  return <div role="status" className={`mt-2 rounded border p-2 text-[11px] leading-5 ${job.state === 'failed' ? 'border-rose-200 bg-rose-50 text-rose-800' : job.state === 'verified' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
    <p><strong>{backupStateLabel(job.state)}</strong> · {job.state} · 任务 {job.jobId}</p>
    <p>范围：{job.caseIds?.length || 0} 个案件 · 有效 {job.entryCount ?? '待确认'} 条 · 历史 {job.versionCount ?? '待确认'} 版 · 删除 {job.deletedCount ?? '待确认'} 条</p>
    {job.location && <p className="break-all">位置：{job.location}</p>}
    {job.error && <p>失败原因：{job.error}</p>}
    {job.state !== 'verified' && <p>未完成 verified 回读前不显示备份成功。</p>}
  </div>;
}

export function LogBackupSettings({ onNotify }: { onNotify?: (message: string) => void }) {
  const [status, setStatus] = useState<CollabSyncStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  const [jobId, setJobId] = useState('');
  const [job, setJob] = useState<LogBackupJob | null>(null);
  const [querying, setQuerying] = useState(false);
  const [candidates, setCandidates] = useState<LogBackupSelectionCandidate[]>([]);
  const [selectionMessage, setSelectionMessage] = useState('');
  const [selection, setSelection] = useState<LogBackupSelection | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [password, setPassword] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verification, setVerification] = useState<LogBackupVerification | null>(null);
  const [sources, setSources] = useState<VerifiedBackupSource[]>([]);
  const [inventory, setInventory] = useState<LogBackupInventory | null>(null);
  const [inventoryLoading, setInventoryLoading] = useState(false);
  const [error, setError] = useState('');

  const loadStatus = useCallback(async () => {
    setStatusError('');
    try { setStatus(await api.getCollabStatus()); }
    catch (err) { setStatusError(`协作状态读取失败：${errorText(err)}`); }
  }, []);
  const loadSources = useCallback(async () => {
    try { setSources((await api.listVerifiedBackupSources()).sources); }
    catch { /* 状态读取失败不伪造为空包 */ }
  }, []);
  const loadCandidates = useCallback(async () => {
    try {
      const result = await api.selectLogBackup({ listOnly: true });
      setCandidates(result.candidates);
      setSelectionMessage(result.message);
    } catch (err) {
      setCandidates([]);
      setError(`读取批准目录候选失败：${errorText(err)}`);
    }
  }, []);
  const loadInventory = useCallback(async () => {
    setInventoryLoading(true);
    try {
      setInventory((await api.getLogBackupInventory()).inventory);
    } catch (err) {
      setError(`容量盘点读取失败：${errorText(err)}`);
    } finally {
      setInventoryLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    void loadSources();
    void loadCandidates();
  }, [loadStatus, loadSources, loadCandidates]);

  async function queryJob() {
    if (!jobId.trim() || querying) return;
    setQuerying(true);
    setError('');
    try {
      setJob(normalizeLogBackupJob(await api.getLogBackup(jobId.trim())));
    } catch (err) {
      setJob(null);
      setError(`既有备份任务查询失败：${errorText(err)}`);
    } finally {
      setQuerying(false);
    }
  }

  async function bindSelection(input: { candidateId?: string; sourceBackupId?: string }) {
    if (selecting) return;
    setSelecting(true);
    setSelection(null);
    setVerification(null);
    setError('');
    try {
      const result = await api.selectLogBackup(input);
      setCandidates(result.candidates);
      setSelectionMessage(result.message);
      if (!result.selection) throw new Error('本机服务未返回有效选包绑定');
      setSelection(result.selection);
    } catch (err) {
      setError(`选择备份包失败：${errorText(err)}`);
      await loadCandidates();
    } finally {
      setSelecting(false);
    }
  }

  async function verify() {
    if (!selection || !password || verifying) return;
    const activeSelection = selection;
    setVerifying(true);
    setVerification(null);
    setError('');
    try {
      // 一次性 selectionId 在服务端消费；不把凭据写入本地存储。
      const result = await api.verifyLogBackup({ selectionId: activeSelection.selectionId, password });
      setVerification(result);
      rememberVerifiedBackupScope({
        backupId: result.backupId, caseIds: result.caseIds, unassignedLogIds: result.unassignedLogIds
      });
      setPassword('');
      setSelection(null);
      await loadSources();
      await loadCandidates();
      await loadInventory();
      onNotify?.('本机日志包已在隔离环境验证；未上传整包、未写业务库');
    } catch (err) {
      setPassword('');
      setSelection(null);
      setError(`本机包验证失败：${errorText(err)}；未执行包内指令，也未写入业务数据。`);
      await loadCandidates();
    } finally {
      setVerifying(false);
    }
  }

  return <section className="rounded-lg border border-slate-200 bg-white p-4" aria-label="日志备份与恢复">
    <div className="flex items-start justify-between gap-3">
      <div><h4 className="flex items-center gap-2 text-sm font-semibold text-slate-900"><HardDrive className="h-4 w-4 text-[#a61e3c]" />日志备份与恢复</h4><p className="mt-1 text-[11px] leading-5 text-slate-500">这里只查询既有任务、隔离验包和只读容量盘点；不执行后台删除，不整包覆盖业务库。单条恢复仍从该日志的版本历史进入。个人空间 V2 备份须同时具备 read、history、view_deleted、log_backup 权限，清单不含凭据、草稿、未决与原始整批；V2 备份清单预览请在该案件「办案工作日志 → 导出/备份」中打开（.lhb 新格式打包尚未实施，本页不声称已生成 V2 备份包）。</p></div>
      <button type="button" title="刷新中央协作状态" onClick={() => void loadStatus()} className="btn-secondary flex h-8 shrink-0 items-center gap-1 px-2.5 text-xs cursor-pointer"><RefreshCw className="h-3.5 w-3.5" />刷新状态</button>
    </div>

    <div className="mt-3 grid gap-3 lg:grid-cols-2">
      <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-[11px] leading-5">
        <strong className="text-slate-700">当前来源与最后同步</strong>
        {status ? <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2"><dt>模式</dt><dd>{status.mode === 'remote' ? '中央团队' : '本机私有（仅本机）'}</dd><dt>工作区</dt><dd className="break-all font-mono">{status.workspaceId || '不适用 / 未配置'}</dd><dt>成员</dt><dd className="break-all font-mono">{status.memberUuid || '未配置'}</dd><dt>最后同步</dt><dd>{status.lastSyncedAt ? new Date(status.lastSyncedAt).toLocaleString('zh-CN') : '尚无'}</dd><dt>状态</dt><dd>degraded={String(status.degraded)} · stale={String(status.stale)} · 待核实 {status.pendingCount} · 冲突 {status.conflictCount}</dd></dl> : <p className="mt-1 text-slate-500">正在读取…</p>}
        {status?.message && <p className="mt-1 text-amber-800">{status.message}</p>}
        {statusError && <p role="alert" className="mt-1 text-rose-700">{statusError}</p>}
      </div>
      <div className="rounded-md border border-slate-200 p-3">
        <label className="text-xs font-medium text-slate-700">查询既有备份任务</label>
        <div className="mt-1.5 flex gap-2"><input aria-label="既有备份任务 ID" value={jobId} onChange={(event) => setJobId(event.target.value)} placeholder="jobId" className="field-control min-w-0 flex-1 px-2.5 py-1.5 font-mono text-[11px]" /><button type="button" disabled={!jobId.trim() || querying} onClick={() => void queryJob()} className="btn-secondary flex items-center gap-1 px-2.5 py-1.5 text-[11px] cursor-pointer disabled:opacity-40">{querying ? <Loader2 className="h-3 w-3 animate-spin" /> : <Search className="h-3 w-3" />}查询</button></div>
        {job && <JobSummary job={job} />}
      </div>
    </div>

    <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium text-slate-700"><FileCheck2 className="h-3.5 w-3.5" />选择本机包并隔离验证</div>
        <button type="button" disabled={selecting} onClick={() => void loadCandidates()} className="btn-secondary flex items-center gap-1 px-2.5 py-1 text-[11px] cursor-pointer disabled:opacity-40"><RefreshCw className="h-3 w-3" />刷新批准目录候选</button>
      </div>
      <p className="mt-1 text-[11px] leading-5 text-slate-500">{selectionMessage || '无需手填路径：由本机服务列出批准私有备份目录候选或复用既有验包记录。'}</p>
      <p className="mt-1 text-[10px] leading-4 text-slate-500">一键备份本机日志与案件日志页共用同一流程：固定范围预览、独立恢复凭据、同盘风险提示、隔离验包；本设置页提供只读盘点与验包，不后台删除。</p>
      {candidates.length > 0 && (
        <div className="mt-2 space-y-1" aria-label="批准目录备份包候选">
          {candidates.map((candidate) => (
            <button
              key={candidate.candidateId}
              type="button"
              disabled={selecting || verifying}
              onClick={() => void bindSelection({ candidateId: candidate.candidateId })}
              className="flex w-full flex-wrap items-center justify-between gap-2 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-left text-[11px] text-slate-700 hover:border-[#d9a7b5] cursor-pointer disabled:opacity-50"
            >
              <span className="min-w-0 break-all font-mono">{candidate.fileName}</span>
              <span className="shrink-0 text-slate-500">{formatBytes(candidate.sizeBytes)} · {new Date(candidate.updatedAt).toLocaleString('zh-CN')}</span>
            </button>
          ))}
        </div>
      )}
      {candidates.length === 0 && <p className="mt-2 text-[11px] text-slate-400">批准私有目录内暂无可选 .lhb 包；空白机可让本机服务复制受控候选后刷新。</p>}

      {selection && (
        <div role="status" className="mt-2 rounded border border-sky-200 bg-sky-50 p-2 text-[11px] leading-5 text-sky-900">
          <p><strong>已绑定本次选择（短时一次性）</strong> · {selection.fileName}</p>
          <p>大小 {formatBytes(selection.sizeBytes)} · 摘要 {selection.sha256.slice(0, 16)}… · 过期 {new Date(selection.expiresAt).toLocaleString('zh-CN')} · 主体 {selection.subjectId}</p>
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input aria-label="备份恢复凭据" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="off" placeholder="独立恢复凭据（仅本次验证使用，不落本地存储）" className="field-control min-w-56 flex-1 px-2.5 py-1.5 text-xs" />
        <button type="button" disabled={!selection || !password || verifying || selecting} onClick={() => void verify()} className="brand-primary flex items-center gap-1.5 px-3 py-1.5 text-[11px] text-white cursor-pointer disabled:opacity-40">
          {verifying ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3 w-3" />}{verifying ? '正在隔离验证…' : '验证已选本机包'}
        </button>
      </div>
      {verification && <div role="status" className="mt-2 rounded border border-emerald-200 bg-emerald-50 p-2 text-[11px] leading-5 text-emerald-900">
        <p><strong>隔离验证通过</strong> · backupId {verification.backupId}{verification.verifiedAt ? ` · ${new Date(verification.verifiedAt).toLocaleString('zh-CN')}` : ''}</p>
        <p>范围：{verification.caseIds?.length || 0} 个案件 · 日志 {verification.counts?.logCount ?? verification.entryCount ?? '已核验'} · 版本 {verification.counts?.versionCount ?? '已核验'} · 大小 {verification.fileSize ?? '见清单'} 字节</p>
        {verification.verificationParts && (
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2">
            <dt>完整性</dt><dd>{verification.verificationParts.integrity.ok ? '通过' : '失败'}：{verification.verificationParts.integrity.message}</dd>
            <dt>来源</dt><dd>{verification.verificationParts.source.ok ? '通过' : '失败'}：{verification.verificationParts.source.message}</dd>
            <dt>版本</dt><dd>{verification.verificationParts.versions.ok ? '通过' : '失败'}：{verification.verificationParts.versions.message}</dd>
            <dt>可恢复性</dt><dd>{verification.verificationParts.recoverability.message}</dd>
          </dl>
        )}
        <p>仅完成只读核对，未写业务库。已验包不等于整机可恢复；仍需恢复原库或重新连接团队。</p>
        {verification.limitations?.map((item, index) => <p key={index}>限制：{item}</p>)}
      </div>}
    </div>

    {sources.length > 0 && <div className="mt-3 rounded-md border border-slate-200 p-3 text-[11px]" aria-label="本机验包记录">
      <strong>本机验包记录（不含包内正文）</strong>
      {sources.map(source => <div key={source.backupId} className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
        <span className="break-all font-mono">{source.backupId} · {source.source === 'team' ? '团队' : '仅本机'} · {source.caseIds.length} 案 · {source.requiresReverify ? '需重新验包' : '本会话已验包'}</span>
        <button type="button" disabled={selecting || verifying} className="btn-secondary px-2 py-1 cursor-pointer disabled:opacity-50" onClick={() => void bindSelection({ sourceBackupId: source.backupId })}>从旧记录重新选择并复核</button>
      </div>)}
    </div>}

    <div className="mt-3 rounded-md border border-slate-200 p-3 text-[11px]" aria-label="只读容量盘点">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-slate-700">只读容量盘点（不删除、不后台清理）</strong>
        <button type="button" disabled={inventoryLoading} onClick={() => void loadInventory()} className="btn-secondary flex items-center gap-1 px-2.5 py-1 cursor-pointer disabled:opacity-40">{inventoryLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}盘点备份空间</button>
      </div>
      {!inventory && !inventoryLoading && <p className="mt-1 text-slate-500">点击“盘点备份空间”查看每个已验证包的保护原因、原生成时间、本次复验时间与预计可释放量；未知项会明确标为未知。</p>}
      {inventory && (
        <div className="mt-2 space-y-2">
          <div className="rounded border border-slate-200 bg-slate-50 p-2 leading-5">
            <p>生成时间：{new Date(inventory.generatedAt).toLocaleString('zh-CN')} · 批准目录：<span className="break-all font-mono">{inventory.backupRoot}</span></p>
            <p>已验证成品 {inventory.totalFiles} 份 · 合计 {formatBytes(inventory.totalBytes)} · 预计可释放：{inventory.estimatedReleasableBytes === null ? '未知' : formatBytes(inventory.estimatedReleasableBytes)} · 未知大小：{inventory.unknownBytes === null ? '未知' : formatBytes(inventory.unknownBytes)}</p>
            <p className="text-slate-600">清理执行：已停用（只读盘点，不提供后台删除）。</p>
          </div>
          <ul className="list-disc pl-4 text-slate-600">
            {inventory.protections.map((item) => <li key={item}>{item}</li>)}
          </ul>
          {inventory.warnings.map((warning) => <p key={warning} role="alert" className="text-amber-800">{warning}</p>)}
          {inventory.groups.map((group) => (
            <div key={group.key} className="rounded border border-slate-200 p-2">
              <div className="font-medium text-slate-700">{group.source === 'team' ? '中央团队' : '仅本机'} · 主体 {group.subjectId} · 目标 {group.destinationId}</div>
              <div className="mt-0.5 break-all text-slate-500">目录：{group.destinationDirectory || '（未记录）'} · 受保护 {group.protectedCount}/{group.files.length} · 预计可释放：{group.estimatedReleasableBytes === null ? '未知' : formatBytes(group.estimatedReleasableBytes)}</div>
              <div className="mt-0.5 text-slate-500">{group.reclaimNote}</div>
              <ul className="mt-1.5 space-y-1">
                {group.files.map((file) => (
                  <li key={file.backupId} className="rounded border border-slate-100 bg-slate-50/60 p-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="break-all font-mono">{file.fileName} · {file.backupId}</span>
                      <span className={`rounded px-1.5 py-0.5 text-[10px] ${file.status === 'available' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}`}>{file.status === 'available' ? '可读' : file.status === 'missing' ? '缺失待核实' : file.status === 'changed' ? '已变化待核实' : '不可读待核实'}</span>
                    </div>
                    <div className="mt-0.5 text-slate-500">大小 {formatBytes(file.sizeBytes)} · 原创建 {new Date(file.createdAt).toLocaleString('zh-CN')} · 本次/末次复验 {new Date(file.lastVerifiedAt).toLocaleString('zh-CN')} · 复用 {file.reusedCount} 次 · 回退引用 {file.restoreReferences} 次</div>
                    <div className="mt-0.5 text-slate-500">可恢复范围：{file.contentRangeKnown && file.contentRange ? `日志 ${file.contentRange.logCount ?? '未知'} 条（历史 ${file.contentRange.versionCount ?? '未知'} 版、删除 ${file.contentRange.deletedCount ?? '未知'} 条）${file.contentRange.snapshotAt ? ` · 快照 ${file.contentRange.snapshotAt}` : ''}` : '未知（台账缺少范围信息）'}</div>
                    <div className="mt-0.5 text-slate-700">保护：{file.protected ? '是' : '否'} · {file.protectionReasons.join('；')}</div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
    {error && <p role="alert" className="mt-2 rounded border border-rose-200 bg-rose-50 p-2 text-[11px] leading-5 text-rose-700">{error}</p>}
  </section>;
}
