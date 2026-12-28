import { FileTarget } from './FileTarget';
import React, { useEffect, useReducer, useRef, useState } from 'react';
import { draftingApi } from '../../api';
import {
  evidence,
  evidenceMaterialKey,
  evidenceReviewReducer,
  isEvidencePanelDirty,
  rank,
  canUseWholePartyLine,
  confirmedFieldKey,
  nameFieldConflict,
  type Source,
  type Hit,
} from '../../templateEvidence';
import { confirmedSourceMatches, sourceScopeMatches, templateLimitIssue, type ConfirmedSource, type fieldsFor } from '../../templateCenter';

import { categories, category } from '../../evidenceReview';
import { EvidenceReview } from './EvidenceReview';
import { extractDraftingSourceMeta, sourceExcerptSummary, sourceExcerptWarning } from '../../sourceExcerpt';
type Input = { kind?: string; name: string; docId?: string; file?: File; selected: boolean; autoListed?: boolean };
export type Memory = { scope: string; entries: ConfirmedSource[] };
type Props = {
  styles: string[];
  name: string;
  scope: string;
  lines: string[];
  fieldOnlyRows?: number[];
  fields: ReturnType<typeof fieldsFor>;
  values: string[];
  parties: Record<string, string[]>;
  memory: Memory;
  apply: (values: string[], parties: Record<string, string[]>) => void;
  pending?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
};
export function EvidencePanel({
  styles,
  name,
  scope,
  lines,
  fieldOnlyRows,
  fields,
  values,
  parties,
  memory,
  apply,
  pending: parentPending = false,
  onDirtyChange,
  onBusyChange,
}: Props) {
  const [ready, reviewed] = useState(false),
    [kind, filterKind] = useState(''),
    [errors, failedFiles] = useState<string[]>([]),
    [inputs, setInputs] = useState<Input[]>([]),
    [manual, write] = useState(''),
    [note, notify] = useState(''),
    [pending, busy] = useState(false),
    [instruction, request] = useState(''),
    [groundsDeepThinking, setGroundsDeepThinking] = useState(true),
    [reasonIndex, choose] = useState(fields.findIndex((f) => /理由|事实经过/.test(f.label)));
  const styleKey = JSON.stringify(styles);
  const [review, dispatch] = useReducer(evidenceReviewReducer, {
    materialKey: evidenceMaterialKey([]),
    sources: [],
    hits: [],
    picks: [],
    reason: '',
    picksRevision: 0,
    styleKey,
  });
  const { sources, hits, picks, reason } = review;
  useEffect(() => {
    dispatch({ type: 'styles/changed', styleKey });
  }, [styleKey]);
  const locked = pending || parentPending;
  const labels = [...fields.map((f) => f.label), '事实摘录（仅作起草依据）'];
  const role = (i: number) => fields[i]?.role || '';
  const identity = (i: number) =>
    role(i) && !fieldOnlyRows?.includes(fields[i].row) &&
    canUseWholePartyLine(lines[fields[i].row] || '') && /姓名|名称/.test(labels[i]);
  const sorted = [...inputs].sort((a, b) => rank(name, b.name) - rank(name, a.name));
  const selected = sorted.filter((x) => x.selected);
  const checked = picks.map((i) => hits[i]);
  const running = useRef(false);
  const dirty = isEvidencePanelDirty({
    manual: [manual, instruction].filter(Boolean).join('\n'),
    materials: inputs.map((input) => ({
      autoListed: input.autoListed,
      selected: input.selected,
      classified: input.kind !== undefined,
    })),
    sources,
    candidateCount: hits.length,
    reason,
  });
  const dirtyCallback = useRef(onDirtyChange);
  dirtyCallback.current = onDirtyChange;
  useEffect(() => {
    dirtyCallback.current?.(dirty);
  }, [dirty]);
  useEffect(() => {
    return () => {
      dirtyCallback.current?.(false);
      onBusyChange?.(false);
    };
  }, []);
  function invalidate() {
    failedFiles([]);
    reviewed(false);
    dispatch({ type: 'materials/changed', materialKey: evidenceMaterialKey([]), sources: [] });
    notify('');
  }
  useEffect(() => {
    let valid = true;
    if (scope)
      draftingApi
        .list(scope)
        .then((r) => {
          if (valid)
            setInputs((prev) => [
              ...prev,
              ...r.docs.map((d) => ({ name: d.name, docId: d.id, selected: false, autoListed: true })),
            ]);
        })
        .catch(() => notify('本案目录读取失败，可手动上传。'));
    return () => {
      valid = false;
    };
  }, [scope]);
  function add(list: File[]) {
    if (!list) return;
    const all = Array.from(list),
      files = all.filter(
        (f) =>
          !/(^|\/)[.~]/.test(f.webkitRelativePath || f.name) &&
          /\.(docx?|pdf|txt|md)$/i.test(f.name) &&
          f.size <= 12 * 1024 * 1024,
      );
    invalidate();
    filterKind('');
    setInputs((prev) => [
      ...prev,
      ...files.map((file) => ({
        file,
        name: file.webkitRelativePath || file.name,
        selected: !file.webkitRelativePath,
      })),
    ]);
    notify(
      '识别 ' +
        files.length +
        ' 份，跳过 ' +
        (all.length - files.length) +
        ' 份。文件夹内材料需勾选后才读取。',
    );
  }
  async function run(fn: () => Promise<void>, failed?: () => void) {
    if (locked || running.current) return;
    running.current = true;
    onBusyChange?.(true);
    busy(true);
    notify('');
    try {
      await fn();
    } catch (e) {
      failed?.();
      notify(e instanceof Error ? e.message : '操作失败');
    } finally {
      running.current = false;
      onBusyChange?.(false);
      busy(false);
    }
  }
  function collect() {
    invalidate();
    run(async () => {
      const next: Source[] = [],
        failed: string[] = [];
      for (const x of selected) {
        try {
          const r = x.docId ? await draftingApi.source(scope, x.docId) : await draftingApi.upload(x.file!);
          next.push({ name: x.name, text: r.text, docId: x.docId, meta: extractDraftingSourceMeta(r) });
        } catch {
          failed.push(x.name);
        }
      }
      if (manual.trim()) next.push({ name: '律师输入', text: manual.trim() });
      dispatch({ type: 'materials/changed', materialKey: evidenceMaterialKey(next), sources: next });
      failedFiles(failed);
      notify(
        '已读取 ' +
          next.length +
          ' 份。' +
          (failed.length
            ? '缺少文字层或读取失败：' + failed.join('、') + '。请先单独识别或改用文字材料。'
            : '') +
          (next.some((item) => sourceExcerptWarning(item.meta))
            ? ' 存在截断或缺文字页，请查看每份材料范围提示并确认是否改选尾段。'
            : ''),
      );
    });
  }
  function extract() {
    const text = JSON.stringify({
      文书: name,
      字段: labels.map((label, index) => ({
        index,
        label,
        context: fields[index]
          ? lines[fields[index].row]
          : '提取与本申请相关的事实原句，每条单列，不直接填表',
      })),
      材料: sources.map((s) => ({ source: s.name, text: s.text })),
    });
    if (text.length > 50000) return notify('所选内容超过模型输入上限，请减少材料或摘录重点段落。');
    const materialChars = sources.reduce((sum, source) => sum + Array.from(source.text).length, 0);
    if (
      !confirm(
        '将发送模板字段及以下文字至已配置的文本模型，可能使用云端。请确认已获授权：\n' +
          sources.map((s) => s.name + '（' + Array.from(s.text).length + '字）' +
            (s.meta ? ' · ' + sourceExcerptSummary(s.meta) : ' · 旧版材料缺少范围信息，须重新确认') +
            (sourceExcerptWarning(s.meta) ? ' · 警告：' + sourceExcerptWarning(s.meta) : '')
          ).join('\n') +
          '\n本次材料合计 ' + materialChars + ' 字；实际请求正文仅包含当前所选片段，不混入范围提示。',
      )
    )
      return;
    const requestMaterialKey = review.materialKey;
    const requestSources = review.sources;
    run(async () => {
      const result = await draftingApi.assist('fields', text, '');
      const found = evidence(result.text, requestSources, labels, fields, i => !!identity(i))
        .filter(hit => sourceScopeMatches(fields[hit.index], requestSources[hit.source].text, hit));
      dispatch({ type: 'extract/succeeded', materialKey: requestMaterialKey, hits: found });
      reviewed(true);
      notify('通过原文匹配 ' + found.length + ' 项。异案或角色不符的内容请手工核对。姓名含独立栏位时仅可整段核对，其他情况请逐栏填写。');
    }, () => dispatch({ type: 'extract/failed' }));
  }
  function reuse() {
    run(async () => {
      const next: Source[] = [],
        rows: Hit[] = [];
      const fresh = new Map<string, string | undefined>();
      const valid: { old: ConfirmedSource; index: number }[] = [];
      for (const old of memory.entries) {
        if (!old.key || !scope || memory.scope !== scope) continue;
        const index = fields.findIndex(f => f.reuseKey === old.key);
        if (index < 0 || parties[fields[index].row]) continue;
        if (!fresh.has(old.docId)) {
          const source = await draftingApi.source(scope, old.docId).catch(() => undefined);
          fresh.set(old.docId, source?.text);
        }
        const text = fresh.get(old.docId);
        if (text && confirmedSourceMatches(old, text, fields, index)) valid.push({ old, index });
      }
      for (const { old, index } of valid) {
        if (valid.some(e => e.index === index && e.old.value !== old.value)) continue;
        const source = next.push({ docId: old.docId, text: old.text, name: old.location }) - 1;
        rows.push({ index, source, value: old.value, quote: old.quote, location: old.location });
      }
      const materialKey = evidenceMaterialKey(next);
      dispatch({ type: 'materials/changed', materialKey, sources: next });
      dispatch({ type: 'extract/succeeded', materialKey, hits: rows });
      failedFiles([]);
      reviewed(true);
      notify('重新核对已登记文字后找到 ' + rows.length + ' 项。' +
        (rows.length < memory.entries.length
          ? '已跳过来源不可核、角色或案别不符、多人或内容冲突的项目。请重新选择材料并提取核对。' : ''));
    });
  }
  function fill() {
    const v = [...values],
      ps = { ...parties };
    for (const h of checked.filter((h) => h.index < fields.length)) {
      const i = h.index,
        row = fields[i].row;
      const conflict = nameFieldConflict(fields, i, h.value);
      if (
        identity(i) &&
        (conflict || checked.filter((x) => x.index === i).length > 1 ||
          ps[row] ||
          /公司|企业|中心|事务所|研究所|协会|医院|学校|合作社|银行|[，,]/.test(h.value))
      ) {
        if (fields.some((f, j) => f.row === row && (values[j].trim() || v[j].trim())))
          return notify('身份段已有手填内容，请先核对；未覆盖。');
        ps[row] = Array.from(new Set([...(ps[row] || []), h.value]));
      } else {
        if (conflict)
          return notify('第 ' + (i + 1) + ' 项含“' + conflict + '”栏，不能作为单一姓名或名称填入。请对照原文逐栏填写，取消勾选该项后可填入其他项。');
        if (ps[row]) return notify('该身份段已改为整段填写，请只选择完整主体描述。');
        if (v[i] && v[i] !== h.value)
          return notify('“' + labels[i] + '”有多个值或已填写。请核对后仅选一个，原稿未改变。');
        v[i] = h.value;
      }
    }
    const issue = templateLimitIssue(v, ps);
    if (issue) return notify(issue + '原稿和勾选已保留。');
    for (const h of checked.filter((h) => h.index < fields.length)) {
      const s = sources[h.source];
      const reuseKey = confirmedFieldKey(fields, h.index, ps, h.value);
      if (
        scope &&
        s.docId &&
        memory.scope === scope &&
        reuseKey &&
        !memory.entries.some((e) => e.key === reuseKey && e.docId === s.docId && e.value === h.value &&
          e.text === s.text && e.quote === h.quote && confirmedSourceMatches(e, s.text, fields, h.index))
      ) {
        memory.entries.push({
          key: reuseKey,
          docId: s.docId,
          text: s.text,
          value: h.value,
          quote: h.quote,
          location: h.location,
          origin: { lines, index: h.index },
        });
      }
    }
    apply(v, ps);
    notify('仅模板对应字段已填入，请检查右边模板。已登记案件的通用字段可在本次模板中心内复用。');
  }
  function grounds() {
    if (!confirm('将本次指示、已选风格说明及勾选的引文发送至配置的模型，请确认授权。')) return;
    const requestMaterialKey = review.materialKey;
    const requestRevision = review.picksRevision;
    const requestStyleKey = styleKey;
    run(async () => {
      const r = await draftingApi.assist(
        'grounds',
        JSON.stringify({ 文书: name, 段落: labels[reasonIndex], 引文: checked.map((h) => h.quote) }),
        instruction,
        styles,
        groundsDeepThinking ? 'high' : 'off',
      );
      dispatch({
        type: 'reason/succeeded',
        materialKey: requestMaterialKey,
        picksRevision: requestRevision,
        styleKey: requestStyleKey,
        reason: r.text,
      });
    }, () => dispatch({ type: 'reason/failed' }));
  }
  function rereadSource(index: number, range: 'head' | 'tail') {
    const source = sources[index];
    if (!source?.docId) return;
    run(async () => {
      const r = await draftingApi.source(scope, source.docId!, {
        range,
        ...(source.meta?.sourceSha256 ? { expectedSourceSha256: source.meta.sourceSha256 } : {})
      });
      const next = sources.map((item, i) => i === index
        ? { ...item, text: r.text, meta: extractDraftingSourceMeta(r) }
        : item);
      dispatch({ type: 'materials/changed', materialKey: evidenceMaterialKey(next), sources: next });
      notify('已按原件摘要校验并改选' + (range === 'tail' ? '尾段' : '前段') + '；请核对范围与遗漏页。');
    });
  }
  return (
    <details className="tc-evidence" open>
      <summary>从材料智能填写</summary>
      <fieldset disabled={locked}>
        <div className="tc-actions">
          <label>
            选择文件夹
            <input
              type="file"
              hidden
              multiple
              {...{ webkitdirectory: '' }}
              onChange={(e) => {
                add(Array.from(e.target.files || []));
                e.target.value = '';
              }}
            />
          </label>
          <FileTarget title="上传材料" onFiles={add}>
            上传材料
          </FileTarget>
        </div>
        <small>
          本案文件自动列出。文件夹含子目录，仅识别文字 PDF、DOC（Mac）、DOCX、MD、TXT，单份 ≤12
          MiB。按名称推荐。
        </small>
        {inputs.length > 0 && (
          <>
            <button
              onClick={() => {
                invalidate();
                filterKind('');
                setInputs(sorted.map((x) => ({ ...x, selected: !!rank(name, x.name) })));
              }}
            >
              勾选推荐材料
            </button>
            <select aria-label="筛选材料类别" value={kind} onChange={(e) => filterKind(e.target.value)}>
              <option value="">全部材料 · 按文件名初分，可调整</option>
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
            <div className="tc-files">
              {sorted.map((x, i) =>
                !kind || kind === (x.kind ?? category(x.name)) ? (
                  <div className="ev-file" key={i}>
                    <label>
                      <input
                        type="checkbox"
                        title={x.name}
                        checked={x.selected}
                        onChange={() => {
                          invalidate();
                          setInputs(inputs.map((a) => (a === x ? { ...a, selected: !a.selected } : a)));
                        }}
                      />
                      {rank(name, x.name) > 0 ? ' ★ ' : ''}
                      {x.name}
                    </label>
                    <select
                      aria-label={'调整分类 ' + x.name}
                      value={x.kind ?? category(x.name)}
                      onChange={(e) =>
                        setInputs(inputs.map((a) => (a === x ? { ...a, kind: e.target.value } : a)))
                      }
                    >
                      {categories.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </div>
                ) : null,
              )}
            </div>
          </>
        )}
        <textarea
          rows={3}
          placeholder="也可粘贴案情或材料摘录"
          value={manual}
          maxLength={30000}
          onChange={(e) => {
            invalidate();
            write(e.target.value);
          }}
        />
        <button disabled={(!selected.length && !manual.trim()) || selected.length > 12} onClick={collect}>
          本机读取 · 已选 {selected.length} / 12{kind ? '（含隐藏项）' : ''}
        </button>
        {scope && memory.scope === scope && memory.entries.length > 0 && (
          <button onClick={reuse}>复用本案已确认信息</button>
        )}
        {sources.length > 0 && <p role="status" className="ev-source-budget">已选 {sources.length} 份材料 · 实际片段合计 {sources.reduce((sum, item) => sum + Array.from(item.text).length, 0)} 字；每份范围、缺文字页与截断提示分列如下。</p>}
        {sources.map((s, i) => (
          <details key={i}>
            <summary>
              {s.name} · {Array.from(s.text).length} 字 · {s.meta ? (s.meta.range === 'tail' ? '尾段' : '前段') : '旧版无范围信息'}
            </summary>
            <p className="ev-source-meta">{sourceExcerptSummary(s.meta)}</p>
            {sourceExcerptWarning(s.meta) && <p role="alert" className="ev-source-warning">警告：{sourceExcerptWarning(s.meta)}</p>}
            {s.docId && scope && (
              <button type="button" onClick={() => rereadSource(i, s.meta?.range === 'tail' ? 'head' : 'tail')}>
                {s.meta?.range === 'tail' ? '校验原件摘要并改选前段' : '校验原件摘要并改选尾段'}
              </button>
            )}
            <pre>{s.text}</pre>
          </details>
        ))}
        {sources.length > 0 && (
          <button className="selected" onClick={extract}>
            AI 提取字段
          </button>
        )}
        {errors.length > 0 && <p role="alert">未纳入核对 · 读取失败或无文字层：{errors.join('、')}</p>}
        {ready && (
          <EvidenceReview
            labels={labels.map((label, i) =>
              i === fields.length ? label : role(i) + ' ' + label + ' · 第 ' + (i + 1) + ' 项',
            )}
            values={fields.map((f, i) => parties[f.row]?.join('、') || values[i] || '')}
            multiple={(i) => !!identity(i)}
            whole={fields.map((f) => !!parties[f.row])}
            {...{ hits, sources, picks }}
            toggle={(i) => {
              dispatch({
                type: 'picks/changed',
                picks: picks.includes(i) ? picks.filter((k) => k !== i) : [...picks, i],
              });
            }}
          />
        )}
        {!!hits.length && (
          <>
            <button disabled={!checked.some((h) => h.index < fields.length)} onClick={fill}>
              核对并填入勾选项
            </button>
            {reasonIndex >= 0 && (
              <>
                <select
                  value={reasonIndex}
                  onChange={(e) => {
                    choose(+e.target.value);
                    dispatch({ type: 'picks/changed', picks });
                  }}
                >
                  {fields.map(
                    (f, i) =>
                      /理由|事实经过/.test(f.label) && (
                        <option key={i} value={i}>
                          {f.label}
                        </option>
                      ),
                  )}
                </select>
                <textarea
                  placeholder="律师指示（如撤诉原因）"
                  value={instruction}
                  onChange={(e) => {
                    request(e.target.value);
                    dispatch({ type: 'picks/changed', picks });
                  }}
                />
                <label className="ev-think-toggle">
                  <input
                    type="checkbox"
                    data-testid="grounds-deep-thinking"
                    checked={groundsDeepThinking}
                    onChange={(e) => setGroundsDeepThinking(e.target.checked)}
                  />{' '}
                  深度思考（高，起草复杂事实与理由默认开启）
                </label>
                <button disabled={!checked.length || !instruction.trim()} onClick={grounds}>
                  据勾选原文起草理由
                </button>
                {reason && (
                  <>
                    <pre>{reason}</pre>
                    <button
                      onClick={() => {
                        const v = [...values];
                        v[reasonIndex] = [v[reasonIndex], reason].filter(Boolean).join('\n');
                        const issue = templateLimitIssue(v, parties);
                        if (issue) return notify(issue + '已保留原文和待追加的理由。');
                        apply(v, parties);
                        notify('已追加至理由栏，请核对。');
                        dispatch({ type: 'picks/changed', picks });
                      }}
                    >
                      追加至理由栏
                    </button>
                  </>
                )}
              </>
            )}
          </>
        )}
      </fieldset>
      <p role="status">{locked ? '处理中…' : note}</p>
    </details>
  );
}
