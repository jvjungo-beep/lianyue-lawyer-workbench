import React from 'react';

const ACTION_LABEL: Record<string, string> = {
  replace: '拟替换条款', delete: '拟删除条款', append: '拟新增条款',
  advice_only: '仅提示/待确认', no_change: '无需修改'
};

export function reviewActionLabel(action: string): string {
  return ACTION_LABEL[action] || action;
}

/** An edit's target can differ from the finding's supporting quote. */
export const ContractReviewEdit: React.FC<{ edit: Record<string, unknown> }> = ({ edit }) => {
  const action = String(edit.action || '');
  return (
    <div className="rounded-md border border-slate-200 bg-white px-3 py-2">
      <div className="text-[11px] text-slate-500">
        {reviewActionLabel(action)} · 发现 {String(edit.finding_id || '—')}
        {edit.block_id ? ' · ' + String(edit.block_id) : ''}
      </div>
      {(action === 'delete' || action === 'replace') && (
        <div className="mt-1 whitespace-pre-wrap break-words text-slate-700">
          <b>{action === 'delete' ? '待删除原文' : '待替换原文'}</b>　{String(edit.target_quote || '原文未载明，请核对底稿')}
        </div>
      )}
      {action !== 'delete' && (
        <div className="mt-1 whitespace-pre-wrap break-words text-slate-800">
          <b>{action === 'append' ? '新增内容' : '替换为'}</b>　{String(edit.revised || '')}
        </div>
      )}
      {edit.reason ? <div className="mt-1 text-[11px] text-slate-500">修订理由（内部）　{String(edit.reason)}</div> : null}
    </div>
  );
};
