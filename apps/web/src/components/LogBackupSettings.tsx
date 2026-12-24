import React, { useEffect, useState } from 'react';
import { FileCheck2, HardDrive, Loader2, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import type { CollabSyncStatus, LogBackupJob } from '@litigation/shared';
import { api } from '../api';
import type { LogBackupVerification, VerifiedBackupSource } from '../api/teamCollab';
import { backupStateLabel, controlledBackupFilePath, normalizeLogBackupJob, rememberVerifiedBackupScope } from '../caseLogRecovery';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
  const [filePath, setFilePath] = useState('');
  const [fileName, setFileName] = useState('');
  const [pathApproved, setPathApproved] = useState(false);
  const [password, setPassword] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verification, setVerification] = useState<LogBackupVerification | null>(null);
  const [sources, setSources] = useState<VerifiedBackupSource[]>([]);
  const [error, setError] = useState('');

  async function loadStatus() {
    setStatusError('');
    try { setStatus(await api.getCollabStatus()); }
    catch (err) { setStatusError(`协作状态读取失败：${errorText(err)}`); }
  }
  async function loadSources() {
    try { setSources((await api.listVerifiedBackupSources()).sources); }
    catch { /* 状态读取失败不伪造为空包 */ }
  }
  useEffect(() => { void loadStatus(); void loadSources(); }, []);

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

  function chooseFile(file: File | undefined) {
    setVerification(null);
    setError('');
    setFileName(file?.name || '');
    const path = file ? controlledBackupFilePath(file) : '';
    setFilePath(path);
    setPathApproved(Boolean(path));
    if (file && !path) {
      setError('当前浏览器只提供文件名，不提供受控本机绝对路径。未读取或上传该文件；请由本机桌面适配层提供路径，或在下方核对已有受控路径。');
    }
  }

  async function verify() {
    if (!filePath.trim() || !pathApproved || !password || verifying) return;
    setVerifying(true);
    setVerification(null);
    setError('');
    try {
      const result = await api.verifyLogBackup({ approved: true, filePath: filePath.trim(), password });
      setVerification(result);
      rememberVerifiedBackupScope({
        backupId: result.backupId, caseIds: result.caseIds, unassignedLogIds: result.unassignedLogIds
      });
      await loadSources();
      setPassword('');
      onNotify?.('本机日志包已在隔离环境验证；未上传整包、未写业务库');
    } catch (err) {
      setError(`本机包验证失败：${errorText(err)}；未执行包内指令，也未写入业务数据。`);
    } finally {
      setVerifying(false);
    }
  }

  return <section className="rounded-lg border border-slate-200 bg-white p-4" aria-label="日志备份与恢复">
    <div className="flex items-start justify-between gap-3">
      <div><h4 className="flex items-center gap-2 text-sm font-semibold text-slate-900"><HardDrive className="h-4 w-4 text-[#a61e3c]" />日志备份与恢复</h4><p className="mt-1 text-[11px] leading-5 text-slate-500">这里只查询既有任务并隔离验包；单条恢复仍从该日志的版本历史进入，不提供整案覆盖。验包通过受控本机路径完成，不上传整包到中央。</p></div>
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

    {sources.length > 0 && <div className="mt-3 rounded-md border border-slate-200 p-3 text-[11px]" aria-label="本机验包记录">
      <strong>本机验包记录（不含包内正文）</strong>
      {sources.map(source => <div key={source.backupId} className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
        <span className="break-all font-mono">{source.backupId} · {source.source === 'team' ? '团队' : '仅本机'} · {source.caseIds.length} 案 · {source.requiresReverify ? '需重新验包' : '本会话已验包'}</span>
        <button type="button" className="btn-secondary px-2 py-1 cursor-pointer" onClick={() => {
          setFilePath(source.filePath); setFileName(source.filePath.split('/').pop() || ''); setPathApproved(false); setVerification(null);
        }}>选择记录并复核</button>
      </div>)}
    </div>}

    <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 p-3">
      <div className="flex items-center gap-2 text-xs font-medium text-slate-700"><FileCheck2 className="h-3.5 w-3.5" />选择本机包并隔离验证</div>
      <div className="mt-2 grid gap-2 lg:grid-cols-[auto_1fr]">
        <label className="btn-secondary flex w-fit cursor-pointer items-center px-3 py-1.5 text-[11px]">选择 .lhb 本机包<input type="file" accept=".lhb,application/octet-stream" className="hidden" onChange={(event) => chooseFile(event.target.files?.[0])} /></label>
        <div className="min-w-0"><input aria-label="本机备份包受控路径" value={filePath} onChange={(event) => { setFilePath(event.target.value); setPathApproved(false); setVerification(null); }} placeholder="/absolute/private/path/log-backup-….lhb" className="field-control w-full px-2.5 py-1.5 font-mono text-[11px]" />{fileName && <p className="mt-1 text-[10px] text-slate-500">已选文件：{fileName}；浏览器文件内容未被读取。</p>}</div>
      </div>
      <label className="mt-2 flex items-start gap-2 text-[11px] text-slate-600"><input type="checkbox" checked={pathApproved} onChange={(event) => setPathApproved(event.target.checked)} className="mt-0.5" />我确认这是通过本机受控选择或桌面路径契约取得的文件，仅允许本机后端只读验证。</label>
      <div className="mt-2 flex flex-wrap items-center gap-2"><input aria-label="备份恢复凭据" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="off" placeholder="独立恢复凭据（仅本次验证使用）" className="field-control min-w-56 flex-1 px-2.5 py-1.5 text-xs" /><button type="button" disabled={!filePath.trim() || !pathApproved || !password || verifying} onClick={() => void verify()} className="brand-primary flex items-center gap-1.5 px-3 py-1.5 text-[11px] text-white cursor-pointer disabled:opacity-40">{verifying ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3 w-3" />}{verifying ? '正在隔离验证…' : '验证本机包'}</button></div>
      {verification && <div role="status" className="mt-2 rounded border border-emerald-200 bg-emerald-50 p-2 text-[11px] leading-5 text-emerald-900"><p><strong>隔离验证通过</strong> · backupId {verification.backupId}{verification.verifiedAt ? ` · ${new Date(verification.verifiedAt).toLocaleString('zh-CN')}` : ''}</p><p>范围：{verification.caseIds?.length || 0} 个案件 · 日志 {verification.counts?.logCount ?? verification.entryCount ?? '已核验'} · 版本 {verification.counts?.versionCount ?? '已核验'} · 大小 {verification.fileSize ?? '见清单'} 字节</p><p>仅完成只读核对，未写业务库。如需恢复，请从对应日志版本历史逐条生成预览。</p>{verification.limitations?.map((item, index) => <p key={index}>限制：{item}</p>)}</div>}
    </div>
    {error && <p role="alert" className="mt-2 rounded border border-rose-200 bg-rose-50 p-2 text-[11px] leading-5 text-rose-700">{error}</p>}
  </section>;
}
