import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { LawyerProfile, LawyerTitle } from '@litigation/shared';
import { api } from '../api';

interface LawyerRosterPanelProps {
  onNotify?: (message: string) => void;
}

const emptyDraft = { name: '', phone: '', title: '律师' as LawyerTitle, isDefault: false };

// 用户等待新增响应时可以继续填写下一人。只清理发出请求的那一版草稿。
export function afterLawyerCreated(current: typeof emptyDraft, sent: typeof emptyDraft) {
  return current === sent ? emptyDraft : current;
}

type LawyerEdit = Pick<LawyerProfile, 'name' | 'phone' | 'title'>;

export function changedLawyerFields(original: LawyerEdit, edited: LawyerEdit): Partial<LawyerEdit> {
  const patch: Partial<LawyerEdit> = {};
  if (edited.name.trim() !== original.name) patch.name = edited.name.trim();
  if (edited.phone.trim() !== original.phone) patch.phone = edited.phone.trim();
  if (edited.title !== original.title) patch.title = edited.title;
  return patch;
}

/** 委托手续档案：律师名册（姓名/手机号/职务），供一键生成委托手续复用 */
export const LawyerRosterPanel: React.FC<LawyerRosterPanelProps> = ({ onNotify }) => {
  const [lawyers, setLawyers] = useState<LawyerProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState(emptyDraft);
  const pendingSave = useRef(false);
  const [editing, setEditing] = useState<LawyerProfile | null>(null);
  const editingId = editing?.id;
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editTitle, setEditTitle] = useState<LawyerTitle>('律师');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setLawyers(await api.listLawyers());
    } catch (err) {
      onNotify?.(`加载律师名册失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => { void refresh(); }, [refresh]);

  const addLawyer = async () => {
    if (busy || pendingSave.current) return;
    if (!draft.name.trim()) { onNotify?.('请填写律师姓名'); return; }
    pendingSave.current = true;
    setBusy(true);
    try {
      await api.createLawyer({ ...draft, name: draft.name.trim(), phone: draft.phone.trim() });
      setDraft((current) => afterLawyerCreated(current, draft));
      await refresh();
      onNotify?.('已添加律师');
    } catch (err) {
      onNotify?.(`添加失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { pendingSave.current = false; setBusy(false); }
  };

  const saveEdit = async () => {
    if (!editing || busy || pendingSave.current) return;
    pendingSave.current = true;
    const patch = changedLawyerFields(editing, { name: editName, phone: editPhone, title: editTitle });
    const changed = Object.keys(patch).length > 0;
    setBusy(true);
    try {
      if (changed) await api.updateLawyer(editing.id, patch);
      setEditing(null);
      await refresh();
      onNotify?.(changed ? '已保存' : '未修改律师资料');
    } catch (err) {
      onNotify?.(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { pendingSave.current = false; setBusy(false); }
  };

  const removeLawyer = async (lawyer: LawyerProfile) => {
    setBusy(true);
    try {
      await api.deleteLawyer(lawyer.id);
      setConfirmDeleteId((prev) => (prev === lawyer.id ? null : prev));
      await refresh();
      onNotify?.(`已删除 ${lawyer.name}`);
    } catch (err) {
      onNotify?.(`删除失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusy(false); }
  };

  const setDefault = async (id: string) => {
    setBusy(true);
    try {
      await api.updateLawyer(id, { isDefault: true });
      await refresh();
      onNotify?.('已设为默认主办律师');
    } catch (err) {
      onNotify?.(`设置失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <p className="text-[11px] leading-5 text-slate-500">
        律师姓名与手机号将自动填入委托手续（授权委托书、律师事务所函、会见信等）；职务支持「律师／实习律师」。工作单位固定为广东连越（深圳）律师事务所（模板内置，无需填写）。
      </p>

      <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_140px_110px_auto] sm:items-end">
          <label className="text-[11px] font-medium text-slate-600">姓名
            <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="如：张三" className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs" />
          </label>
          <label className="text-[11px] font-medium text-slate-600">手机号
            <input value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} placeholder="13800000000" className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs" />
          </label>
          <label className="text-[11px] font-medium text-slate-600">职务
            <select value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value as LawyerTitle })} className="select-control mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs">
              <option value="律师">律师</option>
              <option value="实习律师">实习律师</option>
            </select>
          </label>
          <button type="button" disabled={busy} onClick={() => void addLawyer()} className="brand-primary h-[30px] rounded-md px-3 text-xs font-medium text-white cursor-pointer disabled:opacity-50">新增律师</button>
        </div>
        <label className="mt-2 flex items-center gap-1.5 text-[11px] text-slate-600">
          <input type="checkbox" checked={draft.isDefault} onChange={(e) => setDraft({ ...draft, isDefault: e.target.checked })} /> 设为默认主办律师（新建案件时默认勾选）
        </label>
      </div>

      {loading ? (
        <div className="text-xs text-slate-400">加载中…</div>
      ) : lawyers.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 px-4 py-6 text-center text-xs text-slate-400">还没有律师档案，先在上方新增</div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-slate-200">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-3 py-2 text-left font-medium">姓名</th>
                <th className="px-3 py-2 text-left font-medium">手机号</th>
                <th className="px-3 py-2 text-left font-medium">职务</th>
                <th className="px-3 py-2 text-left font-medium">默认主办</th>
                <th className="px-3 py-2 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {lawyers.map((lawyer) => (
                <tr key={lawyer.id} className="border-t border-slate-100">
                  <td className="px-3 py-2">
                    {editingId === lawyer.id ? (
                      <input disabled={busy} value={editName} onChange={(e) => setEditName(e.target.value)} className="w-28 rounded border border-slate-300 px-1.5 py-1" />
                    ) : (
                      <span className="font-medium text-slate-800">{lawyer.name}</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {editingId === lawyer.id ? (
                      <input disabled={busy} value={editPhone} onChange={(e) => setEditPhone(e.target.value)} className="w-32 rounded border border-slate-300 px-1.5 py-1" />
                    ) : (
                      <span className="text-slate-600">{lawyer.phone || '—'}</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {editingId === lawyer.id ? (
                      <select disabled={busy} value={editTitle} onChange={(e) => setEditTitle(e.target.value as LawyerTitle)} className="select-control rounded border border-slate-300 px-1.5 py-1">
                        <option value="律师">律师</option>
                        <option value="实习律师">实习律师</option>
                      </select>
                    ) : (
                      <span className={lawyer.title === '实习律师' ? 'text-amber-600' : 'text-slate-600'}>{lawyer.title}</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {lawyer.isDefault ? (
                      <span className="rounded bg-[#f7e8eb] px-1.5 py-0.5 text-[10px] text-[#a61e3c]">默认主办</span>
                    ) : (
                      <button type="button" disabled={busy} onClick={() => void setDefault(lawyer.id)} className="text-[11px] text-slate-400 hover:text-[#a61e3c] cursor-pointer">设为默认</button>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {editingId === lawyer.id ? (
                      <span className="space-x-2">
                        <button type="button" disabled={busy} onClick={() => void saveEdit()} className="text-[11px] text-[#a61e3c] hover:underline cursor-pointer">保存</button>
                        <button type="button" disabled={busy} onClick={() => setEditing(null)} className="text-[11px] text-slate-400 hover:underline cursor-pointer">取消</button>
                      </span>
                    ) : (
                      <span className="space-x-2">
                        <button type="button" disabled={busy} onClick={() => { setConfirmDeleteId(null); setEditing(lawyer); setEditName(lawyer.name); setEditPhone(lawyer.phone); setEditTitle(lawyer.title); }} className="text-[11px] text-slate-500 hover:text-[#a61e3c] cursor-pointer">编辑</button>
                        {confirmDeleteId === lawyer.id ? (
                          <>
                            <button type="button" disabled={busy} onClick={() => void removeLawyer(lawyer)} className="text-[11px] font-medium text-rose-700 hover:underline cursor-pointer">确认删除</button>
                            <button type="button" disabled={busy} onClick={() => setConfirmDeleteId(null)} className="text-[11px] text-slate-400 hover:underline cursor-pointer">取消</button>
                          </>
                        ) : (
                          <button type="button" disabled={busy} onClick={() => setConfirmDeleteId(lawyer.id)} className="text-[11px] text-slate-400 hover:text-red-500 cursor-pointer">删除</button>
                        )}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
