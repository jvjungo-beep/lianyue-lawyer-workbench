import React, { useEffect, useRef, useState } from 'react';
import JSZip from 'jszip';
import { draftingApi } from '../../api';
import { checkDraftMark } from '../../drafting';
import { scan, matched, type Finding } from '../../draftAudit';
import './audit.css';

export async function inspectWord(blob: Blob) {
  const zip = await JSZip.loadAsync(blob);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw Error('Word 缺少正文，无法检查。');
  checkDraftMark(xml);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw Error('Word 正文格式异常。');
  const tags = (name: string) => Array.from(doc.getElementsByTagNameNS('*', name));
  const warnings: string[] = [];
  const sizes = tags('pgSz');
  const attr = (e: Element, key: string) => e.getAttribute('w:' + key);
  if (!sizes.length) warnings.push('未明确纸张规格');
  else if (
    sizes.some(
      (e) => Math.abs(Number(attr(e, 'w')) - 11906) > 20 || Math.abs(Number(attr(e, 'h')) - 16838) > 20,
    )
  )
    warnings.push('含非纵向 A4 页面');
  if (tags('ins').length || tags('del').length) warnings.push('存在未处理的修订');
  if (tags('commentRangeStart').length) warnings.push('存在批注');
  if (!tags('pgMar').length) warnings.push('未明确页边距');
  const footer = await Promise.all(zip.file(/^word\/footer\d+\.xml$/).map((f) => f.async('string')));
  if (!footer.some((x) => /\bPAGE\b/i.test(x))) warnings.push('未识别页脚页码域');
  const fonts = new Set(
    tags('rFonts')
      .map((e) => attr(e, 'eastAsia'))
      .filter(Boolean),
  );
  const spacing = new Set(
    tags('spacing')
      .map((e) => attr(e, 'line'))
      .filter(Boolean),
  );
  if (fonts.size > 1) warnings.push('正文区域含多种中文字体，请核对标题与正文');
  if (spacing.size > 1) warnings.push('段落行距不一，请核对');
  if (!fonts.size || !spacing.size) warnings.push('字体或行距可能由样式继承，请在 Word 中复核');
  return warnings;
}

export function DraftAudit({
  lines,
  locate,
  word,
  layoutLocked = false,
  disabled = false,
}: {
  lines: string[];
  locate: (f: Finding) => void;
  word: () => Promise<Blob>;
  layoutLocked?: boolean;
  disabled?: boolean;
}) {
  const [ai, set] = useState<Finding[]>([]),
    [note, notify] = useState(''),
    [busy, wait] = useState(false),
    [layout, report] = useState<string[]>([]);
  const epoch = useRef(0);
  const key = JSON.stringify(lines);
  useEffect(() => {
    epoch.current++;
    set([]);
    notify('');
    report([]);
  }, [key]);
  const local = scan(lines);
  async function run(model: boolean) {
    if (
      model &&
      !confirm('将当前整份文稿文字发送至配置的模型进行审校，可能使用云端。不会附带案卷文件。请确认已获授权。')
    )
      return;
    const id = epoch.current;
    wait(true);
    notify('');
    try {
      if (model) {
        set([]);
        const text = JSON.stringify(lines.map((text, index) => ({ index, text })));
        if (text.length > 50000) throw Error('文稿过长，请分段人工核对。');
        const result = await draftingApi.assist('audit', text, '');
        if (epoch.current !== id) return;
        const rows = matched(result.text, lines);
        set(rows);
        notify('AI 返回 ' + rows.length + ' 条可定位建议，请人工复核。');
      } else {
        report([]);
        const issues = await inspectWord(await word());
        if (epoch.current !== id) return;
        report(issues);
        notify('已检查新生成的 Word 副本，实际分页请在 Word 中复核。');
      }
    } catch (e) {
      if (id === epoch.current) notify(e instanceof Error ? e.message : '审校失败');
    } finally {
      wait(false);
    }
  }
  return (
    <details className="draft-audit">
      <summary>文稿审校 · 本机提示 {local.length} 项</summary>
      <small>本机检查占位、重复用字、标点和日期。点击提示定位原文，正文改动后需重新审校。</small>
      <button disabled={disabled || busy || !lines.join('').trim()} onClick={() => run(true)}>
        AI 全文审校
      </button>
      <button
        disabled={layoutLocked || disabled || busy || !lines.join('').trim()}
        onClick={() => run(false)}
      >
        检查 Word 排版
      </button>
      {layoutLocked && <small>请先完成下方导出前核对。</small>}
      <small role="status">{busy ? '检查中…' : note}</small>
      {layout.map((x) => (
        <p key={x}>{x}</p>
      ))}
      <div className="audit-list">
        {[...ai, ...local].map((r, i) => (
          <button key={i} onClick={() => locate(r)}>
            {i < ai.length ? 'AI' : '本机'} · 第 {r.index + 1} 段 · {r.reason}「{r.quote.slice(0, 48)}」
          </button>
        ))}
      </div>
    </details>
  );
}
