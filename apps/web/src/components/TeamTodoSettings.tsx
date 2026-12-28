import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, FolderOpen, Link2, Loader2, RefreshCw, Save, Users } from 'lucide-react';
import { FolderPickerDialog } from './FolderPickerDialog';
import { LogBackupSettings } from './LogBackupSettings';
import {
  resolveTeamWorkLogRootSelection,
  sameTeamTodoRootPath,
  setTeamTodoMemberFolderIncluded,
  TEAM_TODO_SETTINGS_CHANGED_EVENT,
  teamTodoMemberName,
  type TeamTodoConfig
} from '../teamTodo';
import { teamTodoApi, type TeamTodoWechatSender } from '../teamTodoApi';

export interface TeamTodoSettingsProps {
  onNotify: (message: string) => void;
  /** 保存目录、当前操作人或绑定后通知外层刷新摘要。 */
  onChanged?: () => void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const TeamTodoSettings: React.FC<TeamTodoSettingsProps> = ({ onNotify, onChanged }) => {
  const [config, setConfig] = useState<TeamTodoConfig | null>(null);
  const [workLogRoot, setWorkLogDirectory] = useState('');
  const [todoRoot, setTodoDirectory] = useState('');
  const [currentOperatorPersonKey, setCurrentPersonKey] = useState('');
  const [excludedFolders, setExcludedFolders] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [folders, setFolders] = useState<string[]>([]);
  const [picker, setPicker] = useState<'workLog' | 'todo' | 'member' | null>(null);
  const loadSequence = useRef(0);

  const [bindingsFromUserId, setBindingsFromUserId] = useState('');
  const [bindingPersonKey, setBindingPersonKey] = useState('');
  const [bindingBusy, setBindingBusy] = useState(false);
  const [senders, setSenders] = useState<TeamTodoWechatSender[]>([]);
  const [sendersLoaded, setSendersLoaded] = useState(false);
  const [sendersLoading, setSendersLoading] = useState(false);
  const [sendersError, setSendersError] = useState('');

  const applyConfig = useCallback((next: TeamTodoConfig) => {
    setConfig(next);
    setFolders(next.memberFolders || []);
    setExcludedFolders([...(next.excludedMemberFolders || [])]);
    setWorkLogDirectory(next.workLogRoot || '');
    setTodoDirectory(next.todoRoot || '');
    const availableCurrent = next.members.find((member) => member.personKey === next.currentOperatorPersonKey && member.available);
    setCurrentPersonKey(availableCurrent?.personKey || '');
    setBindingPersonKey((current) => {
      if (next.members.some((member) => member.personKey === current && member.available)) return current;
      return availableCurrent?.personKey || next.members.find((member) => member.available)?.personKey || '';
    });
  }, []);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError('');
    try {
      const next = await teamTodoApi.getConfig();
      if (sequence === loadSequence.current) applyConfig(next);
    } catch (err) {
      if (sequence === loadSequence.current) setError(`团队任务配置读取失败：${errorText(err)}`);
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [applyConfig]);

  useEffect(() => {
    void load();
    return () => { loadSequence.current += 1; };
  }, [load]);

  async function save() {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      // 当前操作人所在文件夹被排除时自动清空，服务端不会再接受无效操作人。
      const currentOperatorExcluded = Boolean(currentOperatorPersonKey) && excludedFolders.some((name) =>
        candidates.some((candidate) => candidate.name === name && candidate.personKey === currentOperatorPersonKey));
      const next = await teamTodoApi.updateConfig({
        workLogRoot: workLogRoot.trim(), memberFolders: folders,
        excludedMemberFolders: excludedFolders,
        todoRoot: todoRoot.trim(),
        currentOperatorPersonKey: currentOperatorExcluded ? null : currentOperatorPersonKey || null
      });
      applyConfig(next);
      const availableCount = next.members.filter((member) => member.available).length;
      onNotify(next.currentOperatorPersonKey
        ? `团队任务设置已保存，并发现 ${availableCount} 名可用成员`
        : `目录已保存并发现 ${availableCount} 名可用成员；请在当前页面选择当前操作人后再次保存`);
      onChanged?.();
      window.dispatchEvent(new Event(TEAM_TODO_SETTINGS_CHANGED_EVENT));
    } catch (err) {
      const message = `团队任务设置保存失败：${errorText(err)}`;
      setError(message);
      onNotify(message);
    } finally {
      setSaving(false);
    }
  }

  async function loadSenders() {
    if (sendersLoading) return;
    setSendersLoading(true);
    setSendersError('');
    try {
      const recent = await teamTodoApi.getRecentWechatSenders();
      setSenders(recent);
      setSendersLoaded(true);
      if (recent.length === 1 && !bindingsFromUserId) setBindingsFromUserId(recent[0].fromUserId);
    } catch (err) {
      const message = `最近微信发送人读取失败：${errorText(err)}`;
      setSendersError(message);
      onNotify(message);
    } finally {
      setSendersLoading(false);
    }
  }

  async function bind() {
    const fromUserId = bindingsFromUserId.trim();
    if (!fromUserId || !bindingPersonKey || bindingBusy) return;
    setBindingBusy(true);
    setError('');
    try {
      const updated = await teamTodoApi.bindWechatUser({ fromUserId, personKey: bindingPersonKey });
      setConfig(updated);
      setBindingsFromUserId('');
      onNotify(`已将微信发送人 ${fromUserId} 绑定到 ${teamTodoMemberName(config?.members || [], bindingPersonKey)}`);
      onChanged?.();
    } catch (err) {
      const message = `微信发送人绑定失败：${errorText(err)}`;
      setError(message);
      onNotify(message);
    } finally {
      setBindingBusy(false);
    }
  }

  const members = config?.members || [];
  const candidates = config?.memberFolderCandidates || [];
  const bindings = Object.entries(config?.wechatBindings || {}).map(([fromUserId, personKey]) => ({ fromUserId, personKey }));

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-slate-200 bg-white p-4">
        <div className="flex items-start justify-between gap-3">
          <div><h4 className="flex items-center gap-2 text-sm font-semibold text-slate-900"><FolderOpen className="h-4 w-4 text-[#a61e3c]" />团队任务同步目录<span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-normal text-slate-500">共享目录团队任务 · 与本案文件夹分开</span></h4><p className="mt-1 text-[11px] leading-5 text-slate-500">两台电脑请选择同一组坚果云共享文件夹，各自保存本人的当前操作人身份。到案件的「待办与日志」开启本案同步。共享前请核对目录访问权限。</p></div>
          <button type="button" title="重新读取配置并重新发现工作日志目录中的成员" onClick={() => void load()} disabled={loading || saving} className="btn-secondary flex h-8 shrink-0 items-center gap-1 px-2.5 text-xs cursor-pointer disabled:opacity-40"><RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新</button>
        </div>

        {loading && !config ? <p className="mt-4 flex items-center text-xs text-slate-400"><Loader2 className="mr-2 h-4 w-4 animate-spin" />正在读取团队任务配置…</p> : (
          <div className="mt-4 space-y-3">
            <div className="grid gap-3 lg:grid-cols-2">
              <div className="rounded-md border border-slate-200 p-3"><span className="text-xs font-medium text-slate-700">工作日志目录</span><p className="mt-1.5 min-h-8 break-all rounded bg-slate-50 px-2 py-1.5 font-mono text-[11px] text-slate-600">{workLogRoot || '尚未选择'}</p><button type="button" onClick={() => setPicker('workLog')} className="btn-secondary mt-2 px-3 py-1.5 text-xs cursor-pointer">选择工作日志目录</button></div>
              <div className="rounded-md border border-slate-200 p-3"><span className="text-xs font-medium text-slate-700">团队任务目录</span><p className="mt-1.5 min-h-8 break-all rounded bg-slate-50 px-2 py-1.5 font-mono text-[11px] text-slate-600">{todoRoot || '尚未选择'}</p><button type="button" onClick={() => setPicker('todo')} className="btn-secondary mt-2 px-3 py-1.5 text-xs cursor-pointer">选择任务目录</button></div>
            </div>
            {sameTeamTodoRootPath(workLogRoot, todoRoot) && <p className="rounded-md border border-sky-200 bg-sky-50 p-3 text-[11px] leading-5 text-sky-800">「工作日志目录」与「团队任务目录」目前是同一个目录。建议分开设置（工作日志目录放成员文件夹，团队任务目录放 items/events）；即使相同也不阻止保存。</p>}
            <div className="rounded-md border border-slate-200 p-3 text-xs">
              <button type="button" onClick={() => setPicker('member')} className="btn-secondary px-3 py-1.5">添加独立成员目录</button>
              <p className="mt-1 text-slate-500">同事单独共享了个人文件夹时，选择同步到本机的该文件夹。统一目录下的成员无需重复添加。</p>
              {folders.map(f => <div key={f} className="mt-2 flex justify-between gap-2"><span className="break-all">{f}</span>
                <button type="button" className="shrink-0 text-rose-800" onClick={() => {
                  if (window.confirm('确认解除本机目录映射？只影响本机设置，保留全部文件。\n' + f)) setFolders(folders.filter(v => v !== f));
                }}>解除映射</button></div>)}
            </div>
            {(!workLogRoot || !todoRoot) && <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-[11px] text-amber-800">两个目录都配置后，团队任务面板才会读取并展示真实数据；未配置时显示空态，不会创建演示数据。</p>}
          </div>
        )}
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-4">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Users className="h-4 w-4 text-[#a61e3c]" />发现成员与当前操作人</h4>
        <p className="mt-1 text-[11px] text-slate-500">成员由服务端从所选工作日志目录发现。记录自己的任务时，负责人固定为这里选择的当前操作人。</p>
        <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 p-3">
          <span className="text-xs font-medium text-slate-700">成员文件夹</span>
          <p className="mt-1 text-[11px] leading-5 text-slate-500">勾选「作为团队成员」才会纳入成员识别；只影响本机成员识别；不会移动或删除任何文件。取消勾选并保存即可排除，重新勾选并保存即可恢复。</p>
          <div className="mt-2 space-y-1.5">
            {candidates.map((candidate) => {
              const excluded = excludedFolders.includes(candidate.name);
              const isCurrent = Boolean(candidate.personKey && candidate.personKey === currentOperatorPersonKey);
              return (
                <label key={candidate.name} className={`flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-2 text-xs cursor-pointer ${excluded ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-slate-200 bg-white text-slate-700'}`}>
                  <input
                    type="checkbox"
                    checked={!excluded}
                    aria-label={`${candidate.name} 作为团队成员`}
                    onChange={(event) => {
                      const included = event.target.checked;
                      if (!included && candidate.personKey && candidate.personKey === currentOperatorPersonKey) setCurrentPersonKey('');
                      setExcludedFolders((current) => setTeamTodoMemberFolderIncluded(current, candidate.name, included));
                    }}
                    className="h-3.5 w-3.5 accent-[#a61e3c]"
                  />
                  <span className="font-medium">{candidate.name}</span>
                  {candidate.memberName && candidate.memberName !== candidate.name && <span className="text-[11px] text-slate-500">（{candidate.memberName}）</span>}
                  <span className={`rounded-full border px-1.5 py-0.5 text-[10px] ${excluded ? 'border-amber-300 bg-white text-amber-800' : 'border-emerald-200 bg-emerald-50 text-emerald-700'}`}>{excluded ? '已排除' : '已纳入'}</span>
                  {isCurrent && <span className="rounded-full border border-[#d9aeb9] bg-[#fdf4f6] px-1.5 py-0.5 text-[10px] text-[#9f1e3a]">当前操作人</span>}
                  {!candidate.available && <span className="text-[10px] text-slate-400">目录暂不可用</span>}
                </label>
              );
            })}
            {!loading && candidates.length === 0 && <p className="text-xs text-slate-400">尚未发现候选成员文件夹；请先选择并保存工作日志目录。</p>}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {members.map((member) => <span key={member.personKey} data-member-chip={member.name} className={`rounded-full border px-2.5 py-1 text-[11px] ${member.personKey === currentOperatorPersonKey ? 'border-[#d9aeb9] bg-[#fdf4f6] text-[#9f1e3a]' : 'border-slate-200 bg-slate-50 text-slate-600'}`}>{teamTodoMemberName(members, member.personKey)}<span className="ml-1 font-mono text-[9px] opacity-60">{member.personKey}</span>{member.personKey === currentOperatorPersonKey ? ' · 当前' : ''}{!member.available ? ' · 目录不可用' : ''}</span>)}
          {!loading && members.length === 0 && <p className={`text-xs ${config?.workLogRoot && excludedFolders.length > 0 ? 'text-amber-800' : 'text-slate-400'}`}>{config?.workLogRoot && excludedFolders.length > 0 ? '当前工作日志目录下的候选文件夹均已排除，暂无可用成员；请在上方重新勾选「作为团队成员」并保存即可恢复。' : '暂未发现成员，请先核对并保存工作日志目录。'}</p>}
        </div>
        <label className="mt-3 block max-w-md text-xs font-medium text-slate-700">当前操作人
          <select aria-label="当前团队任务操作人" value={currentOperatorPersonKey} disabled={loading || !members.length} onChange={(event) => setCurrentPersonKey(event.target.value)} className="select-control mt-1.5 w-full px-3 py-2 text-xs font-normal"><option value="">请选择成员</option>{members.map((member) => <option key={member.personKey} value={member.personKey} disabled={!member.available}>{teamTodoMemberName(members, member.personKey)}</option>)}</select>
        </label>
        <div className="mt-3 flex justify-end"><button type="button" disabled={saving || loading || !config} onClick={() => void save()} className="brand-primary flex items-center gap-1.5 px-4 py-2 text-xs text-white cursor-pointer disabled:opacity-40">{saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}{saving ? '保存中…' : '保存目录与操作人'}</button></div>
      </section>

      <details className="rounded-lg border border-slate-200 bg-white p-4">
        <summary className="cursor-pointer text-sm font-semibold text-slate-900">高级设置：日志备份与恢复</summary>
        <div className="mt-3">
          <LogBackupSettings onNotify={onNotify} />
        </div>
      </details>

      <details className="rounded-lg border border-slate-200 bg-white p-4">
        <summary className="cursor-pointer text-sm font-semibold text-slate-900">高级设置：微信署名绑定（可选）</summary>
        <section className="mt-3">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Link2 className="h-4 w-4 text-[#a61e3c]" />微信署名绑定（可选）</h4>
        <p className="mt-1 text-[11px] leading-5 text-slate-500">仅在需要把微信任务记到指定成员名下时，才可将 from_user_id 绑定到成员 personKey。不绑定不影响微信问答、查询、下载、任务或创建任务；未绑定任务优先沿用当前操作人，否则归入“微信发送人”栏。这里不显示或保存微信凭据。</p>
        <div className="mt-3 overflow-hidden rounded-md border border-slate-200">
          {bindings.map((binding) => <div key={binding.fromUserId} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 text-xs last:border-0"><span className="font-mono text-slate-600">{binding.fromUserId}</span><span className="text-slate-800">→ {teamTodoMemberName(members, binding.personKey)}</span></div>)}
          {bindings.length === 0 && <p className="px-3 py-4 text-center text-xs text-slate-400">暂无微信发送人绑定</p>}
        </div>

        <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs font-medium text-slate-700">新增或更新绑定</span><button type="button" disabled={sendersLoading} onClick={() => void loadSenders()} className="btn-secondary flex items-center gap-1 px-2.5 py-1 text-[11px] cursor-pointer disabled:opacity-40">{sendersLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}读取最近发送人</button></div>
          {sendersLoaded && <div className="mt-2 flex flex-wrap gap-1.5">{senders.map((sender) => <button type="button" key={sender.fromUserId} onClick={() => setBindingsFromUserId(sender.fromUserId)} className="rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[10px] text-slate-600 hover:border-[#d9aeb9] cursor-pointer">{sender.displayName ? `${sender.displayName} · ` : ''}{sender.fromUserId}</button>)}{senders.length === 0 && <p className="text-[11px] text-slate-500">微信状态尚未提供最近发送人，可让成员先给助理发一条消息，或手动填写 from_user_id。</p>}</div>}
          {sendersError && <p role="alert" className="mt-2 text-[11px] text-rose-700">{sendersError}</p>}
          <div className="mt-3 grid gap-2 lg:grid-cols-[1fr_180px_auto]">
            <input aria-label="微信 from_user_id" value={bindingsFromUserId} onChange={(event) => setBindingsFromUserId(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void bind(); } }} placeholder="from_user_id" autoComplete="off" className="field-control min-w-0 px-3 py-2 font-mono text-xs" />
            <select aria-label="绑定到成员" value={bindingPersonKey} onChange={(event) => setBindingPersonKey(event.target.value)} disabled={!members.length} className="select-control px-2 py-2 text-xs"><option value="">选择成员</option>{members.map((member) => <option key={member.personKey} value={member.personKey} disabled={!member.available}>{teamTodoMemberName(members, member.personKey)}</option>)}</select>
            <button type="button" disabled={bindingBusy || !bindingsFromUserId.trim() || !bindingPersonKey} onClick={() => void bind()} className="brand-primary flex items-center justify-center gap-1 px-3 py-2 text-xs text-white cursor-pointer disabled:opacity-40">{bindingBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{bindingBusy ? '绑定中…' : '保存绑定'}</button>
          </div>
        </div>
        </section>
      </details>

      {config?.discoveryWarning && <p role="alert" className="text-xs text-amber-800">{config.discoveryWarning}</p>}
      {error && <div role="alert" className="flex items-start gap-2 rounded-md border border-rose-200 bg-rose-50 p-3 text-xs leading-5 text-rose-700"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>}

      <FolderPickerDialog
        open={picker !== null}
        mode="single"
        initialPath={picker === 'workLog' ? workLogRoot : todoRoot}
        title={picker === 'member' ? '选择独立成员目录' : picker === 'workLog' ? '选择工作日志目录' : '选择团队任务目录'}
        subtitle="目录仅通过本机 API 保存；确定后还需点击保存目录与操作人"
        confirmLabel="选定此文件夹"
        onClose={() => setPicker(null)}
        onConfirm={(paths) => {
          const selected = paths[0] || '';
          if (picker === 'member' && selected && !folders.includes(selected)) setFolders([...folders, selected]);
          if (picker === 'workLog') {
            const current = { workLogRoot, memberFolders: folders, currentOperatorPersonKey, excludedMemberFolders: excludedFolders };
            const resolved = resolveTeamWorkLogRootSelection(current, selected, (message) => window.confirm(message));
            if (resolved === current) {
              setPicker(null);
              return;
            }
            setCurrentPersonKey(resolved.currentOperatorPersonKey);
            setFolders(resolved.memberFolders);
            setExcludedFolders(resolved.excludedMemberFolders || []);
            setBindingPersonKey('');
            setWorkLogDirectory(resolved.workLogRoot);
          }
          if (picker === 'todo') setTodoDirectory(selected);
          setPicker(null);
        }}
      />
    </div>
  );
};
