import React, { useState } from 'react';
import { review } from '../../evidenceReview';
import type { Source, Hit } from '../../templateEvidence';

export function EvidenceReview({
  labels,
  values,
  hits,
  sources,
  picks,
  toggle,
  multiple,
  whole,
}: {
  labels: string[];
  values: string[];
  hits: Hit[];
  sources: Source[];
  picks: number[];
  toggle: (i: number) => void;
  whole: boolean[];
  multiple: (i: number) => boolean;
}) {
  const [focus, filter] = useState(false);
  const rows = review(values, hits, multiple, whole);
  const differences = rows.filter((r) => r.priority === 0).length;
  const missing = rows.filter((r) => r.priority === 1).length;
  return (
    <section className="ev-review">
      <h3>案件信息核对</h3>
      <strong>
        有差异 {differences} · 待补充 {missing}
      </strong>
      <small>仅比较匹配到原文的候选和当前填写。不同写法也可能产生差异，请核对原文。</small>
      <label>
        <input type="checkbox" checked={focus} onChange={(e) => filter(e.target.checked)} />
        只看差异和缺项
      </label>
      {focus && !differences && !missing && <p>当前没有差异或缺项</p>}
      {rows
        .filter((r) => !focus || r.priority < 2)
        .map((r) => (
          <article key={r.index} data-state={r.state}>
            <header>
              <b>{labels[r.index]}</b>
              <span>{r.state}</span>
            </header>
            {r.current && <small>当前填写 · {r.current}</small>}
            {r.options.map(([value, ids]) => (
              <div key={value}>
                <label>
                  <input type="checkbox" checked={picks.includes(ids[0])} onChange={() => toggle(ids[0])} />{' '}
                  {value}
                </label>
                <details>
                  <summary>查看原文 · {ids.length} 条出处</summary>
                  {ids.map((id) => {
                    const h = hits[id],
                      text = sources[h.source].text,
                      start = text.indexOf(h.quote),
                      end = start + h.quote.length;
                    return (
                      <div key={id}>
                        <small>{h.location}</small>
                        <pre>
                          {text.slice(Math.max(0, start - 75), start)}
                          <mark>{h.quote}</mark>
                          {text.slice(end, end + 75)}
                        </pre>
                      </div>
                    );
                  })}
                </details>
              </div>
            ))}
          </article>
        ))}
      {!!picks.length && <small>已勾选 {picks.length} 项（含筛选隐藏项）。同值多来源采用首条引文。</small>}
    </section>
  );
}
