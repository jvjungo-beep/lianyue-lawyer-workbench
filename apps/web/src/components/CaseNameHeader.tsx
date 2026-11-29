import React, { useEffect, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import type { CaseProfile } from '@litigation/shared';
import { api } from '../api';

export const CaseNameHeader: React.FC<{
  profile: CaseProfile;
  onUpdated: (profile: CaseProfile) => void;
  onNotify: (message: string) => void;
}> = ({ profile, onUpdated, onNotify }) => {
  const [draft, setDraft] = useState(profile.caseName);
  const [saving, setSaving] = useState(false);

  useEffect(() => setDraft(profile.caseName), [profile.caseId, profile.updatedAt]);

  const save = async () => {
    const caseName = draft.trim();
    if (!caseName || caseName === profile.caseName) return;
    setSaving(true);
    try {
      const result = await api.updateCaseProfile(profile.caseId, { caseName });
      onUpdated(result.profile);
      onNotify('案件真实名称已保存并同步索引；原文件夹名称保持不变');
    } catch (error) {
      onNotify(`案件名称保存失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="shrink-0 border-b border-slate-200 bg-white px-5 py-3">
      <div className="mx-auto flex max-w-5xl items-center gap-3">
        <div className="min-w-0 flex-1">
          <label htmlFor="case-real-name" className="text-[10px] text-slate-400">案件真实名称（人工确认优先）</label>
          <input
            id="case-real-name"
            aria-label="案件真实名称"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void save();
              }
            }}
            className="mt-0.5 w-full rounded-md border border-transparent bg-transparent px-1 py-1 text-[16px] font-semibold text-[#17243a] outline-none hover:border-slate-200 focus:border-[#b42343] focus:bg-white"
          />
        </div>
        <div className="hidden shrink-0 text-right text-[11px] leading-5 text-slate-500 sm:block">
          <div>{profile.stage || '阶段待确认'} · {profile.attorney || '承办人待指定'}</div>
          <div className="text-[10px] text-slate-400">修改名称不会重命名原文件夹</div>
        </div>
        <button
          onClick={() => void save()}
          disabled={saving || !draft.trim() || draft.trim() === profile.caseName}
          className="btn-secondary flex h-8 shrink-0 items-center gap-1 px-2.5 text-[11px] disabled:opacity-40 cursor-pointer"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          保存名称
        </button>
      </div>
    </div>
  );
};
