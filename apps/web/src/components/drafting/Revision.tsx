import React from 'react';
import { changed } from '../../revision';
import './revision.css';
export function Compare({ before, after }: { before: string; after: string }) {
  const [left, remove, add, right] = changed(before, after);
  return (
    <div className="rev-compare">
      <small>原文 · {before.length} 字</small>
      <div>
        {left}
        <del>{remove}</del>
        {right}
      </div>
      <small>建议稿 · {after.length} 字</small>
      <div>
        {left}
        <ins>{add}</ins>
        {right}
      </div>
    </div>
  );
}
export function Presets({ choose, disabled = false }: { choose: (instruction: string) => void; disabled?: boolean }) {
  return (
    <div className="rev-actions">
      {['精简表述', '调整为正式法律用语', '语气更克制'].map((label) => (
        <button key={label} disabled={disabled} onClick={() => choose(label + '，保留原意、主体、金额、日期和期限。')}>
          {label}
        </button>
      ))}
    </div>
  );
}
