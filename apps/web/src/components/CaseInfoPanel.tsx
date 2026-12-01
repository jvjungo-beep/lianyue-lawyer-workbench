import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Save, Sparkles } from 'lucide-react';
import { api } from '../api';
import type { CaseProfile, CaseWorkStatus, DeadlineRecord, PartyInfo, PartyPosition } from '@litigation/shared';

const FIELD_LABELS: Record<string, string> = {
  caseNumber: '案号', court: '法院', causeOfAction: '案由', ourParties: '我方当事人', opponentParties: '对方当事人', thirdParties: '第三人'
};
const STATUS_LABELS: Record<CaseWorkStatus, string> = { active: '在办', preparing: '准备立案', pending_archive: '结案待归档', archived: '已归档' };
const INPUT_CLASS = 'field-control mt-1 w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 text-[13px] text-slate-800 focus:border-slate-400 focus:outline-none';

function partyText(profile: CaseProfile, key: 'ourParties' | 'opponentParties'): string {
  return profile[key].map((party) => party.name).join('、');
}
function parseParties(value: string, current: PartyInfo[]): PartyInfo[] {
  return value.split('、').map((name) => name.trim()).filter(Boolean)
    .map((name) => current.find((party) => party.name === name) || { name, aliases: [] });
}
function makeDraft(profile: CaseProfile) {
  return {
    caseName: profile.caseName,
    caseNumber: profile.caseNumber,
    court: profile.court,
    closedDate: profile.closedDate || '',
    causeOfAction: profile.causeOfAction,
    stage: profile.stage,
    attorney: profile.attorney || '',
    ourPosition: profile.ourPosition || 'plaintiff',
    ourParties: partyText(profile, 'ourParties'),
    opponentParties: partyText(profile, 'opponentParties'),
    notes: profile.notes || ''
  };
}

export const CaseInfoPanel: React.FC<{
  profile: CaseProfile;
  rootPath: string;
  documentCount: number;
  onProfileUpdated: (profile: CaseProfile) => void;
  onStatusChange: (status: CaseWorkStatus) => Promise<void>;
  /** 人工确认「这不是案件」：移出平台登记，物理文件夹零改动 */
  onDismissCase: () => Promise<void>;
  onOpenFiling: () => void;
  embedded?: boolean;
}> = ({ profile, rootPath, documentCount, onProfileUpdated, onStatusChange, onDismissCase, onOpenFiling, embedded = false }) => {
  const [items, setItems] = useState<DeadlineRecord[]>([]);
  const [copied, setCopied] = useState('');
  const [error, setError] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [extractionMessage, setExtractionMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [statusSaving, setStatusSaving] = useState(false);
  const [dismissOpen, setDismissOpen] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editMessage, setEditMessage] = useState('');
  const [draft, setDraft] = useState(() => makeDraft(profile));
  const activeCaseId = useRef(profile.caseId);
  activeCaseId.current = profile.caseId;

  useEffect(() => {
    setDraft(makeDraft(profile));
    setEditMessage('');
  }, [profile.caseId, profile.updatedAt]);

  useEffect(() => {
    let active = true;
    setCopied(''); setItems([]); setError(false);
    api.listDeadlines(profile.caseId).then((result) => { if (active) setItems(result.deadlines); }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [profile.caseId]);

  const runExtraction = useCallback(async () => {
    if (extracting) return;
    const requestCaseId = profile.caseId;
    setExtracting(true);
    setExtractionMessage('正在读取案卷并核对概况字段，原有人工填写内容不会被覆盖…');
    try {
      const result = await api.extractCaseProfile(requestCaseId);
      if (activeCaseId.current !== requestCaseId) return;
      onProfileUpdated(result.profile);
      const changed = result.updatedFields.map((field) => FIELD_LABELS[field] || field).join('、');
      setExtractionMessage(`${result.message}${changed ? `：${changed}` : ''}（读取 ${result.sourceDocumentCount} 份，本地补读 ${result.diskReadCount} 份）`);
    } catch (err) {
      if (activeCaseId.current === requestCaseId) setExtractionMessage(`自动提取失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (activeCaseId.current === requestCaseId) setExtracting(false);
    }
  }, [extracting, onProfileUpdated, profile.caseId]);

  const saveProfile = async () => {
    if (!draft.caseName.trim()) {
      setEditMessage('案件名称不能为空');
      return;
    }
    setSaving(true); setEditMessage('');
    try {
      const result = await api.updateCaseProfile(profile.caseId, {
        caseName: draft.caseName.trim(),
        caseNumber: draft.caseNumber.trim(), court: draft.court.trim(), causeOfAction: draft.causeOfAction.trim(),
        stage: draft.stage.trim() || profile.stage, attorney: draft.attorney.trim(),
        ourPosition: draft.ourPosition,
        ourParties: parseParties(draft.ourParties, profile.ourParties),
        opponentParties: parseParties(draft.opponentParties, profile.opponentParties),
        closedDate: draft.closedDate || (profile.closedDate ? '' : undefined),
        notes: draft.notes
      });
      onProfileUpdated(result.profile);
      setEditing(false);
      setEditMessage('已保存，并同步到案件目录的 _案件摘要.md；原文件夹名称保持不变');
    } catch (err) {
      setEditMessage(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setSaving(false); }
  };

  const changeStatus = async (choice: CaseWorkStatus) => {
    setStatusSaving(true); setEditMessage('');
    try {
      await onStatusChange(choice);
      setEditMessage(`状态已更新为「${STATUS_LABELS[choice]}」，摘要与索引已同步，目录位置保持不变`);
    } catch (err) {
      setEditMessage(`状态更新失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setStatusSaving(false); }
  };

  const confirmDismiss = async () => {
    setDismissing(true);
    try {
      await onDismissCase();
      setDismissOpen(false);
    } catch (err) {
      setEditMessage(`移出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setDismissing(false); }
  };

  const last = items.filter((deadline) => deadline.status === 'done').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const next = items.find((deadline) => deadline.status === 'pending' && deadline.eventDate);

  return (
    <main className={embedded ? 'bg-[#f7f8fa] px-5 py-5' : 'flex-1 min-w-[380px] overflow-y-auto thin-scroll bg-[#f7f8fa] p-5'}>
      <div className="mx-auto max-w-3xl space-y-4">
        <section className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#17243a]">基本资料</h2>
              <p className="mt-1 text-xs text-slate-400">默认查看；需要修改时再进入编辑</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={onOpenFiling} className="rounded-md border border-[#e7c9d2] bg-white px-3 py-2 text-xs font-medium text-[#a61e3c] hover:bg-[#fdf5f7] cursor-pointer">金助理立案 / 继续办理</button>
              <button
                type="button"
                onClick={() => {
                  if (editing) {
                    setDraft(makeDraft(profile));
                    setEditMessage('');
                    setEditing(false);
                  } else {
                    setEditing(true);
                  }
                }}
                className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:border-[#a61e3c] hover:text-[#a61e3c] cursor-pointer"
              >
                {editing ? '取消编辑' : '编辑资料'}
              </button>
            </div>
          </div>

          <dl className="mt-5 grid grid-cols-1 gap-x-6 gap-y-4 text-[13px] sm:grid-cols-2">
            {[
              ['委托人', partyText(profile, 'ourParties')],
              ['对方当事人', partyText(profile, 'opponentParties')],
              ['案号', profile.caseNumber],
              ['案由', profile.causeOfAction],
              ['办理机关', profile.court],
              ['承办人', profile.attorney || ''],
              ['阶段', profile.stage],
              ['结案时间', profile.closedDate || ''],
              ['已入库材料', `${documentCount} 份`]
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-slate-400">{label}</dt>
                <dd className="mt-1 whitespace-pre-wrap break-words font-medium text-slate-800">{value || '未填写'}</dd>
              </div>
            ))}
          </dl>

          {editing && (
            <div className="mt-6 border-t border-slate-100 pt-5">
              <div className="flex flex-wrap items-center gap-2">
                <select aria-label="案件状态" value={profile.workStatus || 'active'} disabled={statusSaving} onChange={(event) => void changeStatus(event.target.value as CaseWorkStatus)} className="select-control rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-700">
                  {Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
                <button type="button" onClick={() => void saveProfile()} disabled={saving} className="brand-primary flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white disabled:opacity-50 cursor-pointer">
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}保存并同步摘要
                </button>
                <button type="button" onClick={() => void runExtraction()} disabled={extracting} className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:border-[#a61e3c] hover:text-[#a61e3c] disabled:opacity-50 cursor-pointer">
                  {extracting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}{extracting ? '正在提取' : '从案卷更新概况'}
                </button>
              </div>

              <div className="mt-5 grid grid-cols-1 gap-4 text-xs sm:grid-cols-2">
                <label className="sm:col-span-2"><span className="text-slate-500">案件真实名称</span><input aria-label="案件真实名称" className={INPUT_CLASS} value={draft.caseName} onChange={(event) => setDraft({ ...draft, caseName: event.target.value })} /></label>
                <label><span className="text-slate-500">案号</span><input aria-label="案号" className={INPUT_CLASS} value={draft.caseNumber} onChange={(event) => setDraft({ ...draft, caseNumber: event.target.value })} placeholder="未填写" /></label>
                <label><span className="text-slate-500">办理机关</span><input aria-label="办理机关" className={INPUT_CLASS} value={draft.court} onChange={(event) => setDraft({ ...draft, court: event.target.value })} placeholder="未填写" /></label>
                <label><span className="text-slate-500">结案时间</span><input aria-label="结案时间" type="date" className={INPUT_CLASS} value={draft.closedDate} onChange={(event) => setDraft({ ...draft, closedDate: event.target.value })} /></label>
                <label><span className="text-slate-500">案由</span><input aria-label="案由" className={INPUT_CLASS} value={draft.causeOfAction} onChange={(event) => setDraft({ ...draft, causeOfAction: event.target.value })} placeholder="未填写" /></label>
                <label><span className="text-slate-500">阶段</span><input aria-label="阶段" className={INPUT_CLASS} value={draft.stage} onChange={(event) => setDraft({ ...draft, stage: event.target.value })} /></label>
                <label><span className="text-slate-500">我方诉讼地位</span><select aria-label="我方诉讼地位" className={INPUT_CLASS} value={draft.ourPosition} onChange={(event) => setDraft({ ...draft, ourPosition: event.target.value as PartyPosition })}><option value="plaintiff">原告</option><option value="defendant">被告</option><option value="appellant">上诉人</option><option value="appellee">被上诉人</option><option value="third_party">第三人</option></select></label>
                <label><span className="text-slate-500">承办人</span><input aria-label="承办人" className={INPUT_CLASS} value={draft.attorney} onChange={(event) => setDraft({ ...draft, attorney: event.target.value })} placeholder="未指定" /></label>
              </div>
              <div className="mt-4 space-y-3 text-xs">
                <label className="block"><span className="text-slate-500">委托人（多人用顿号分隔）</span><input aria-label="委托人" className={INPUT_CLASS} value={draft.ourParties} onChange={(event) => setDraft({ ...draft, ourParties: event.target.value })} placeholder="未填写" /></label>
                <label className="block"><span className="text-slate-500">对方当事人（多人用顿号分隔）</span><input aria-label="对方当事人" className={INPUT_CLASS} value={draft.opponentParties} onChange={(event) => setDraft({ ...draft, opponentParties: event.target.value })} placeholder="未填写" /></label>
                <label className="block"><span className="text-slate-500">办案备注</span><textarea aria-label="办案备注" rows={3} className={INPUT_CLASS} value={draft.notes} onChange={(event) => setDraft({ ...draft, notes: event.target.value })} placeholder="补充核心案情、诉请要点或特别提示" /></label>
                <div><span className="text-slate-500">本地案卷</span><div className="mt-1 break-all font-mono text-xs leading-5 text-slate-500">{rootPath}</div></div>
              </div>
            </div>
          )}

          {(editMessage || extractionMessage) && (
            <div className="mt-4 space-y-1 rounded-md bg-stone-50 px-3 py-2 text-xs leading-5 text-slate-500">
              {editMessage && <p role="status">{editMessage}</p>}
              {extractionMessage && <p>{extractionMessage}</p>}
            </div>
          )}
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5 text-[13px] text-slate-700">
          <h2 className="text-sm font-semibold text-[#17243a]">办案进展</h2>
          {error ? <p className="mt-3 text-slate-500">节点读取失败，请在待办页刷新</p> : (
            <div className="mt-3 space-y-2 leading-6">
              <p><span className="text-slate-400">上次办结</span> · {last ? (last.result || `${last.title}（已办结）`) : '尚无已办结记录'}</p>
              <p><span className="text-slate-400">待办节点</span> · {next ? `${next.eventDate} ${next.title}` : '暂无'}</p>
              {last && <button type="button" className="text-xs font-medium text-[#9f1e3a] hover:underline cursor-pointer" onClick={async () => {
                const content = [profile.caseName + '办理进展', last.result || `${last.title}（已完成）`, next && `下一步：${next.eventDate} ${next.title}`].filter(Boolean).join('\n');
                try { await navigator.clipboard.writeText(content); setCopied('已复制'); } catch { setCopied(content); }
              }}>复制客户进展说明</button>}
              {copied && <p className="select-all whitespace-pre-line text-xs text-slate-500">{copied}</p>}
            </div>
          )}
        </section>

        <section className="rounded-lg border border-[#e3bac4] bg-[#fdf5f7] p-5 text-[13px] text-slate-700">
          <h2 className="text-sm font-semibold text-[#9f1e3a]">这不是案件？</h2>
          <p className="mt-2 text-xs leading-6 text-slate-600">
            如果本目录只是某个案件里的参考资料或子文件夹，可以把本案件从平台移出。平台只会删除本案件的登记、材料索引、待办与日志，
            <b className="text-slate-800">不会删除、移动或改写电脑上的任何文件夹与文件</b>，并会记住该目录，以后扫描不再收回平台。
          </p>
          <button
            type="button"
            onClick={() => setDismissOpen(true)}
            className="mt-3 rounded-md border border-[#c98899] bg-white px-3 py-2 text-xs font-medium text-[#9f1e3a] cursor-pointer hover:bg-[#f7e8eb]"
          >
            这不是案件，移出平台
          </button>
        </section>
      </div>

      {dismissOpen && (
        <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 shadow-2xl">
            <h3 className="text-sm font-semibold text-[#9f1e3a]">确认「这不是案件」并移出平台</h3>
            <div className="mt-3 space-y-2 rounded-md bg-stone-50 p-3 text-xs leading-6 text-slate-600">
              <p><span className="text-slate-400">案件</span> · {profile.caseName}</p>
              <p className="break-all"><span className="text-slate-400">文件夹</span> · {rootPath}</p>
              <p><span className="text-slate-400">平台内材料索引</span> · {documentCount} 份（随登记一并清理）</p>
            </div>
            <div className="mt-3 space-y-1 text-xs leading-6">
              <p className="text-slate-700">将删除：平台登记、材料索引、待办/开庭节点、办案日志、办案会话、台账索引条目。</p>
              <p className="font-medium text-emerald-700">完全不动：电脑上的文件夹与其中所有文件（不删除、不移动、不写入标记）。</p>
              <p className="text-slate-500">移出后该目录进入「已排除目录」，以后扫描不会再收回平台；可在设置中恢复。</p>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setDismissOpen(false)} disabled={dismissing} className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-600 cursor-pointer disabled:opacity-50">取消</button>
              <button type="button" onClick={() => void confirmDismiss()} disabled={dismissing} className="rounded-md bg-[#9f1e3a] px-3 py-2 text-xs font-medium text-white cursor-pointer disabled:opacity-50">
                {dismissing ? '正在移出…' : '确认移出平台'}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
