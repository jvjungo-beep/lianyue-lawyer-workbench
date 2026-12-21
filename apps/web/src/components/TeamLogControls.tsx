import React, { useEffect, useRef, useState } from 'react';
import type { CaseLogEntry, TeamLogAction, TeamLogStatus } from '@litigation/shared';
import { api } from '../api';
import { runTeamLogActionWithScopeRecovery, shouldRunTeamLogBackgroundRead } from '../caseLogTeam';
import { TEAM_TODO_SETTINGS_CHANGED_EVENT } from '../teamTodo';

interface Props {
  caseId: string;
  author?: string;
  revision: CaseLogEntry[];
  onRecords: (data: { caseId: string; logs: CaseLogEntry[]; shared: string[] }) => void;
  initialStatus?: TeamLogStatus;
  compact?: boolean;
}

export function TeamLogControls({ caseId, author, revision, onRecords, initialStatus, compact = false }: Props) {
  const [state, setState] = useState<TeamLogStatus | undefined>(initialStatus);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tokens, setTokens] = useState<string[]>([]);
  const seq = useRef(0);
  const button = 'rounded border border-slate-300 bg-white px-2 py-1 text-slate-700 hover:bg-slate-50 disabled:opacity-50';
  async function run(action?: Omit<TeamLogAction, 'scope'>) {
    if (action && state?.degraded) {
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
      setError(action && res.scopeRecovered
        ? '原操作未执行，已刷新，请重新核对。'
        : '');
      setTokens([]);
    } catch (e) {
      if (seq.current === id) setError(e instanceof Error ? e.message : '读取团队日志失败');
    } finally {
      if (seq.current === id) setBusy(false);
    }
  }
  useEffect(() => {
    void run();
    return () => { seq.current++; };
  }, [caseId, revision]);
  useEffect(() => {
    const refresh = () => {
      if (shouldRunTeamLogBackgroundRead({
        hidden: document.hidden,
        busy,
        preview: Boolean(state?.preview)
      })) void run();
    };
    window.addEventListener('focus', refresh);
    window.addEventListener(TEAM_TODO_SETTINGS_CHANGED_EVENT, refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener(TEAM_TODO_SETTINGS_CHANGED_EVENT, refresh);
    };
  }, [caseId, busy, state?.preview]);
  useEffect(() => {
    if (!state) return;
    const timer = window.setInterval(() => {
      if (shouldRunTeamLogBackgroundRead({
        hidden: document.hidden,
        busy,
        preview: Boolean(state.preview)
      })) void run();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [state, busy]);

  if (!state) return error ? <p role="alert">{error} <button onClick={() => void run()}>重试</button></p> : null;
  return <details open className={`shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600 ${compact ? 'mx-3 my-2' : ''}`}>
    <summary className="flex cursor-pointer flex-wrap items-center gap-2 select-none">
      <strong className="text-slate-800">坚果云协作</strong>
      <span>{state.member ? `${state.member} · ${state.enabled ? state.degraded ? '同步异常' : '本案已开启' : '本案未开启'}` : '尚未配置团队记录人'}</span>
    </summary>
    <div className="mt-2 space-y-2 border-t border-slate-200 pt-2">
      {!state.member ? <p>请先在设置 → 团队待办选择目录和记录人</p> : <div className="flex flex-wrap items-center justify-end gap-2">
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
        {author?.normalize('NFC') !== state.member?.normalize('NFC') && <p className="text-amber-800">当前署名与团队记录人不一致，新增日志不会自动共享。</p>}
        {state.unmapped.length > 0 && <details>
          <summary className="cursor-pointer text-[#a61e3c]">{state.unmapped.length} 个团队案件未匹配，请仅关联本案</summary>
          {state.unmapped.map(item => <div className="my-1 flex items-center justify-between gap-2" key={item.portableCaseId}>
            <span className="break-all">{item.name} {item.number} · {item.portableCaseId}</span>
            <button type="button" className={button} disabled={busy || state.degraded} onClick={() => {
              if (window.confirm(`确认「${item.name} ${item.number}」就是当前案件？关联后将合并展示其团队日志和待办归属。`))
                void run({ action: 'link', portableCaseId: item.portableCaseId });
            }}>关联本案</button>
          </div>)}
        </details>}
        {state.preview && <div className="space-y-2 border-t pt-2">
          <p>本案有 {state.preview.length} 条本人或未署名的本地记录可选。未署名记录将以当前记录人发布。仅勾选可供团队阅读的内容。</p>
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
