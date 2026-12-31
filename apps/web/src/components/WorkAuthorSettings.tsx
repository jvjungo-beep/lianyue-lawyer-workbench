import React, { useEffect, useState } from 'react';
import type { LawyerProfile } from '@litigation/shared';
import { api } from '../api';
import { useWorkAuthor } from '../workAuthor';
import { requestWorkAuthorChange } from '../workAuthorSwitch';

export function WorkAuthorSettings({ onNotify }: { onNotify: (message: string) => void }) {
  const author = useWorkAuthor();
  const [lawyers, setLawyers] = useState<LawyerProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pendingSelection, setPendingSelection] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api.listLawyers().then((records) => {
      if (active) setLawyers(records);
    }).catch((err: Error) => {
      if (active) setError(`律师名册读取失败：${err.message}`);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  const selected = lawyers.find((lawyer) => lawyer.id === author?.id) || null;
  const selectValue = pendingSelection ?? selected?.id ?? '';

  const switchAuthor = async (next: { id: string; name: string } | null, pending: string | null) => {
    setPendingSelection(pending);
    try {
      const switched = await requestWorkAuthorChange(next, onNotify);
      setPendingSelection(null);
      return switched;
    } catch (err) {
      setPendingSelection(null);
      onNotify(`切换署名失败：${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };

  return (
    <section className="max-w-xl rounded-lg border border-slate-200 bg-white p-4 space-y-3">
      <div>
        <h4 className="text-sm font-semibold text-slate-900">我的工作署名</h4>
        <p className="mt-1 text-[11px] leading-5 text-slate-500">只用于登记案件工作日志，不涉及账号、密码或权限。当前选择仅保存在本浏览器，不随团队总控目录同步。</p>
      </div>
      <label className="block text-xs font-medium text-slate-700">我是
        <select
          aria-label="我的工作署名"
          value={selectValue}
          disabled={loading || !lawyers.length || pendingSelection !== null}
          onChange={(event) => {
            const lawyer = lawyers.find((item) => item.id === event.target.value);
            if (!lawyer) return;
            void switchAuthor({ id: lawyer.id, name: lawyer.name }, lawyer.id).then((switched) => {
              if (switched) onNotify(`后续工作日志将以「${lawyer.name}」署名`);
            });
          }}
          className="select-control mt-1.5 w-full px-3 py-2 text-xs"
        >
          <option value="">请选择名册中的律师</option>
          {lawyers.map((lawyer) => <option key={lawyer.id} value={lawyer.id}>{lawyer.name}（{lawyer.title} · #{lawyer.id.slice(-6)}）</option>)}
        </select>
      </label>
      {loading && <p className="text-xs text-slate-400">正在读取律师名册…</p>}
      {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
      {!loading && !lawyers.length && <p className="rounded-md bg-amber-50 p-3 text-xs text-amber-800">请先在「委托手续档案」中添加律师，再回来选择。</p>}
      {author && !selected && !loading && <p className="rounded-md bg-amber-50 p-3 text-xs text-amber-800">当前本机署名「{author.name}」已不在名册中，请重新选择后再保存工作日志。</p>}
      {selected && (
        <div className="flex items-center justify-between rounded-md bg-slate-50 px-3 py-2 text-xs">
          <span className="text-slate-600">当前本机署名：<strong className="font-medium text-slate-900">{selected.name}</strong></span>
          <button
            type="button"
            disabled={pendingSelection !== null}
            onClick={() => {
              void switchAuthor(null, '').then((switched) => {
                if (switched) onNotify('已清除本机工作日志署名');
              });
            }}
            className="text-slate-400 hover:text-[#a61e3c] cursor-pointer disabled:opacity-50"
          >
            清除
          </button>
        </div>
      )}
    </section>
  );
}
