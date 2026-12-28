import React, { useEffect, useRef, useState } from 'react';
import type { CaseLogEntry, CollabSyncStatus, TeamLogAction, TeamLogStatus } from '@litigation/shared';
import { api } from '../api';
import { runTeamLogActionWithScopeRecovery, shouldRunTeamLogBackgroundRead } from '../caseLogTeam';
import { TEAM_TODO_SETTINGS_CHANGED_EVENT } from '../teamTodo';

interface Props {
  caseId: string;
  author?: string;
  revision: CaseLogEntry[];
  onRecords: (data: { caseId: string; logs: CaseLogEntry[]; shared: string[] }) => void;
  initialStatus?: TeamLogStatus;
  initialCollabStatus?: CollabSyncStatus;
  collabStatus?: CollabSyncStatus;
  onCollabStatus?: (status: CollabSyncStatus) => void;
  remoteRevision?: number;
  compact?: boolean;
}

const LOCAL_STATUS: CollabSyncStatus = {
  mode: 'local', configured: true, degraded: false, stale: false, pendingCount: 0, conflictCount: 0
};

export function TeamLogControls({
  caseId,
  author,
  revision,
  onRecords,
  initialStatus,
  initialCollabStatus,
  collabStatus: controlledCollabStatus,
  onCollabStatus,
  remoteRevision = 0,
  compact = false
}: Props) {
  const [state, setState] = useState<TeamLogStatus | undefined>(initialStatus);
  const [localCollabStatus, setLocalCollabStatus] = useState<CollabSyncStatus | undefined>(initialCollabStatus);
  const collabStatus = controlledCollabStatus ?? localCollabStatus;
  const remote = collabStatus?.mode === 'remote';
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tokens, setTokens] = useState<string[]>([]);
  const seq = useRef(0);
  const button = 'rounded border border-slate-300 bg-white px-2 py-1 text-slate-700 hover:bg-slate-50 disabled:opacity-50';

  function applyCollabStatus(status: CollabSyncStatus) {
    if (controlledCollabStatus === undefined) setLocalCollabStatus(status);
    onCollabStatus?.(status);
  }

  async function refreshCollabStatus() {
    try {
      applyCollabStatus(await api.getCollabStatus());
    } catch (statusError) {
      // 老后端没有 status 时继续走原坚果云链路；远程已加载后的刷新错误则如实显示。
      if (collabStatus?.mode === 'remote') setError(statusError instanceof Error ? statusError.message : String(statusError));
      else if (controlledCollabStatus === undefined) setLocalCollabStatus(LOCAL_STATUS);
    }
  }

  async function run(action?: Omit<TeamLogAction, 'scope'>) {
    if (!remote && action && state?.degraded) {
      setError('团队目录不可用，当前仅展示离线快照，已禁止共享写入。');
      return;
    }
    const id = ++seq.current;
    if (action) setBusy(true);
    try {
      const res = await runTeamLogActionWithScopeRecovery(
        caseId,
        state?.scope,
        action,
        (id, requestAction) => api.teamLogs(id, requestAction)
      );
      if (seq.current !== id) return;
      setState(res.status);
      onRecords({ caseId, logs: res.logs, shared: res.shared });
      setError(action && res.scopeRecovered ? '原操作未执行，已刷新，请重新核对。' : '');
      setTokens([]);
      if (remote) await refreshCollabStatus();
    } catch (e) {
      if (seq.current === id) setError(e instanceof Error ? e.message : '读取团队日志失败');
      if (remote) await refreshCollabStatus();
    } finally {
      if (seq.current === id) setBusy(false);
    }
  }

  useEffect(() => {
    void refreshCollabStatus();
    // 状态端点只负责选择真实模式；本机坚果云读取保持原行为。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId]);
  useEffect(() => {
    void run();
    return () => { seq.current++; };
    // revision/remoteRevision 是权威输入快照的代际，不能因轮询覆盖更新。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId, revision, remoteRevision]);
  useEffect(() => {
    const refresh = () => {
      if (shouldRunTeamLogBackgroundRead({ hidden: document.hidden, busy, preview: Boolean(state?.preview) })) {
        void run();
        if (remote) void refreshCollabStatus();
      }
    };
    window.addEventListener('focus', refresh);
    window.addEventListener(TEAM_TODO_SETTINGS_CHANGED_EVENT, refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener(TEAM_TODO_SETTINGS_CHANGED_EVENT, refresh);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId, busy, state?.preview, remote]);
  useEffect(() => {
    if (!state && !remote) return;
    const timer = window.setInterval(() => {
      if (shouldRunTeamLogBackgroundRead({ hidden: document.hidden, busy, preview: Boolean(state?.preview) })) {
        void run();
        if (remote) void refreshCollabStatus();
      }
    }, 15000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, busy, remote]);

  if (remote && collabStatus) {
    return <details open className={`shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600 ${compact ? 'mx-3 my-2' : ''}`}>
      <summary className="flex cursor-pointer flex-wrap items-center gap-2 select-none">
        <strong className="text-slate-800">中央团队协作</strong>
        <span>{collabStatus.memberUuid || '成员未确认'} · {collabStatus.degraded ? '降级只读' : collabStatus.stale ? '快照待刷新' : '在线协作'}</span>
      </summary>
      <div className="mt-2 space-y-2 border-t border-slate-200 pt-2">
        <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-[11px]">
          <dt className="text-slate-400">工作区</dt><dd className="break-all font-mono">{collabStatus.workspaceId || '未配置'}</dd>
          <dt className="text-slate-400">当前成员</dt><dd className="break-all font-mono">{collabStatus.memberUuid || '未配置'}</dd>
          <dt className="text-slate-400">最后同步</dt><dd>{collabStatus.lastSyncedAt ? new Date(collabStatus.lastSyncedAt).toLocaleString('zh-CN') : '尚无成功同步'}</dd>
          <dt className="text-slate-400">同步状态</dt><dd>degraded={String(collabStatus.degraded)} · stale={String(collabStatus.stale)}</dd>
        </dl>
        <p>待核实 {collabStatus.pendingCount} 项 · 冲突 {collabStatus.conflictCount} 项{state ? ` · 当前水位 ${state.published}` : ''}</p>
        {collabStatus.message && <p role="alert" className="rounded border border-amber-200 bg-amber-50 p-2 text-amber-800">{collabStatus.message}</p>}
        {(collabStatus.degraded || collabStatus.stale) && <p role="status" className="rounded border border-amber-200 bg-amber-50 p-2 text-amber-800">当前展示中央最近快照；离线、授权过期或降级时禁止团队写入。可尝试重新同步，不会自动重放未决写请求。</p>}
        {!collabStatus.configured && <p role="alert" className="text-amber-800">尚未配置中央协作身份，团队读写不可用；不会自动降级成私有写入。</p>}
        <div className="flex justify-end">
          <button type="button" className={button} disabled={busy || !collabStatus.configured} onClick={() => void run({ action: 'sync' })}>{busy ? '正在同步…' : '同步中央日志'}</button>
        </div>
        {error && <p role="alert" className="text-rose-700">{error}</p>}
      </div>
    </details>;
  }

  // 以下保留原有坚果云控件及迁移流程；中央模式绝不复用这些旧写入口。
  if (!state) return error ? <p role="alert">{error} <button onClick={() => void run()}>重试</button></p> : null;
  return <details open className={`shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600 ${compact ? 'mx-3 my-2' : ''}`}>
    <summary className="flex cursor-pointer flex-wrap items-center gap-2 select-none">
      <strong className="text-slate-800">坚果云协作</strong>
      <span>{state.member ? `${state.member} · ${state.enabled ? state.degraded ? '同步异常' : '本案已开启' : '本案未开启'}` : '尚未配置当前操作人'}</span>
    </summary>
    <div className="mt-2 space-y-2 border-t border-slate-200 pt-2">
      <p className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] leading-5 text-slate-500">此控件沿用原开关，写往原共享目录{state.root ? `：${state.root}` : ''}，与本案文件夹协作记录分开。</p>
      {!state.member ? <p>请先在设置 → 团队任务选择目录和当前操作人</p> : <div className="flex flex-wrap items-center justify-end gap-2">
        <button type="button" className={button} disabled={busy} onClick={() => void run(state.degraded ? undefined : { action: 'sync' })}>立即刷新</button>
        {state.enabled && <button type="button" className={button} disabled={busy || state.degraded} onClick={() => void run({ action: 'preview' })}>预览历史日志</button>}
        <button type="button" className={button} disabled={busy || state.degraded} onClick={() => {
          const message = state.enabled ? '暂停本案收发？已共享文件仍保留，队列将在重新开启后继续发送。' :
            `以「${state.member}」开启本案日志同步？\n\n目录：${state.root}\n\n此后本人署名的本案新增日志、修订和撤回会自动写入该目录。能访问目录的人可读取原文及所有版本。历史日志需另行选取。请先核对共享权限。`;
          if (window.confirm(message)) void run({ action: state.enabled ? 'pause' : 'enable' });
        }}>{state.enabled ? '暂停' : '开启本案同步'}</button>
      </div>}
      {state.enabled && <>
        <p>已写入共享目录 {state.published} 次 · 待发送 {state.pending} 次 · 对方是否收到尚未确认</p>
        {author?.normalize('NFC') !== state.member?.normalize('NFC') && <p className="text-amber-800">当前署名与当前操作人不一致，新增日志不会自动共享。</p>}
        {state.unmapped.length > 0 && <details>
          <summary className="cursor-pointer text-[#a61e3c]">{state.unmapped.length} 个团队案件未匹配，请仅关联本案</summary>
          {state.unmapped.map(item => <div className="my-1 flex items-center justify-between gap-2" key={item.portableCaseId}>
            <span className="break-all">{item.name} {item.number} · {item.portableCaseId}</span>
            <button type="button" className={button} disabled={busy || state.degraded} onClick={() => {
              if (window.confirm(`确认「${item.name} ${item.number}」就是当前案件？关联后将合并展示其团队日志和任务归属。`))
                void run({ action: 'link', portableCaseId: item.portableCaseId });
            }}>关联本案</button>
          </div>)}
        </details>}
        {state.preview && <div className="space-y-2 border-t pt-2">
          <p>本案有 {state.preview.length} 条本人或未署名的本地记录可选。未署名记录将以当前操作人发布。仅勾选可供团队阅读的内容。</p>
          <div className="max-h-60 space-y-1 overflow-auto">
            {state.preview.map(row => <label key={row.id} className="flex items-start gap-2 rounded bg-white p-2">
              <input type="checkbox" className="mt-1" checked={tokens.includes(row.token)} onChange={e => setTokens(e.target.checked ? [...tokens, row.token] : tokens.filter(t => t !== row.token))}/>
              <span className="whitespace-pre-wrap break-all">{row.date}　{row.content}</span>
            </label>)}
          </div>
          <button type="button" className={button} disabled={busy} onClick={() => void run()}>关闭预览</button>{' '}
          <button type="button" className={button} disabled={busy || state.degraded || !tokens.length} onClick={() => {
            if (window.confirm(`确认将选中的 ${tokens.length} 条日志发布至 ${state.root}？共享原文会保留。`)) void run({ action: 'migrate', tokens });
          }}>共享已选 {tokens.length} 条</button>
        </div>}
      </>}
      {state.degraded && <p role="status" className="rounded border border-amber-200 bg-amber-50 p-2 text-amber-800">团队目录当前不可用，正在展示最近一次离线快照；已禁止共享写入，恢复后可立即刷新。</p>}
      {state.issues.length > 0 && <div role="alert" className="max-h-24 overflow-auto text-amber-800">{state.issues.map((s, i) => <p key={i}>{s}</p>)}</div>}
      {error && <p role="alert" className="text-rose-700">{error}</p>}
    </div>
  </details>;
}
