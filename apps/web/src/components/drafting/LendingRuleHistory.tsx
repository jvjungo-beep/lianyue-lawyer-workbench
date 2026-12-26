import { lazy, Suspense, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { recordRuleVersion, type RuleDownload, type RuleVersion } from '../../lendingRuleVersions';
import './lendingRuleHistory.css';

const WordCopy = lazy(() => import('./WordCopy'));

function download(file: File) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

export function LendingRuleHistory({ latest }: { latest?: RuleDownload }) {
  const [versions, setVersions] = useState<readonly RuleVersion[]>([]);
  const [editing, edit] = useState<RuleVersion>();
  useEffect(() => {
    if (latest) setVersions(old => recordRuleVersion(old, latest));
  }, [latest]);
  if (!versions.length) return null;
  return <>
    <details className="rule-history">
      <summary>本次试填版本（{versions.length}）</summary>
      <p>仅在本页暂存。退出第五轮或刷新后，已下载的文件仍在下载目录。</p>
      {versions.map(v => <div key={v.id} className="rule-history-row">
        <div>
          <b>V{v.id}　{v.parent ? 'V' + v.parent + ' 的人工副本 · 未复核' : '虚拟原稿'}</b>
          <small>截至 {v.input.cutoff} · {v.input.secured ? '有保证' : '无担保'} · {v.input.rounding === 'segment' ? '逐段取分' : '汇总取分'}</small>
        </div>
        <button type="button" onClick={() => download(v.file)}>再次下载</button>
        <button type="button" onClick={() => edit(v)}>排版另存</button>
      </div>)}
    </details>
    {editing && createPortal(<Suspense fallback={<p role="status">正在加载排版工具…</p>}>
      <WordCopy file={editing.file} close={() => edit(undefined)}
        onTrialCopy={file => setVersions(old => recordRuleVersion(old, { parent: editing.id, file }))} />
    </Suspense>, document.body)}
  </>;
}
