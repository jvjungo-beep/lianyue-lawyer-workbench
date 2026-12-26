import { DraftAudit } from './DraftAudit';
import { Compare, DraftingVisibility, Presets } from './Revision';
import { FileTarget, guardFileDrop } from './FileTarget';
import { extractDraftingSourceMeta, sourceExcerptSummary, sourceExcerptWarning, type DraftingSourceMeta } from '../../sourceExcerpt';
import { PersonalStyle } from './PersonalStyle';
import { ReferenceStyle } from './ReferenceStyle';
import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronLeft,
  FileText,
  Upload,
  History,
  Sparkles,
  Download,
  ShieldCheck,
  ArrowRight,
} from 'lucide-react';
import type { CaseProfile, LawyerProfile } from '@litigation/shared';
import { api, draftingApi as service } from '../../api';
import { ApiError } from '../../api/client';
import {
  blankLetter,
  balance,
  compose,
  applySuggestion,
  protectedAfterEdit,
  mergeLines,
  reviewIssues,
  isDraftingDirty,
  isBlankLetter,
  saveLetterSession,
  type Letter,
  type LetterSaveSession,
  type Suggestion,
} from '../../drafting';
import {
  LatestOperationLock,
  RevisionOperationGuard,
  restartRevisionOperation,
  runRevisionOperation,
} from '../../revision';
import './letter.css';

type Props = { current: CaseProfile | null; close: () => void };
const errorText = (e: unknown) => (e instanceof Error ? e.message : '操作失败');
export function LetterWorkspace({ current, close }: Props) {
  const [scope, setScope] = useState(current?.caseId || '');
  return createPortal(<Editor key={scope} {...{ scope, current, close, setScope }} />, document.body);
}
function Editor({
  scope,
  current,
  close,
  setScope,
}: Props & { scope: string; setScope: (v: string) => void }) {
  const [d, set] = useState(blankLetter),
    [meta, setMeta] = useState<Awaited<ReturnType<typeof service.list>>>(),
    [lawyers, setLawyers] = useState<LawyerProfile[]>([]),
    [busy, loading] = useState(''),
    [err, error] = useState(''),
    [saved, status] = useState('新草稿'),
    [review, showReview] = useState(false),
    [question, ask] = useState(''),
    [suggest, propose] = useState<Suggestion>(),
    [range, select] = useState<[number, number]>(),
    [history, showHistory] = useState(false),
    [focus, expand] = useState(false),
    [verified, verify] = useState(false),
    [preview, previewVersion] = useState<{ data: Letter; version: number; id: string; time: string }>(),
    [analysis, setAnalysis] = useState('');
  const [word, setWord] = useState<File>();
  const [refId, setRefId] = useState(0);
  const [styles, setStyles] = useState<string[]>([]);
  const [original, remember] = useState('');
  const [personal, setPersonal] = useState<string[]>([]);
  const [referenceDirty, setReferenceDirty] = useState(false);
  const [personalDirty, setPersonalDirty] = useState(false);
  const [composeDeepThinking, setComposeDeepThinking] = useState(true);
  const [rewriteDeepThinking, setRewriteDeepThinking] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const saveSession = useRef<LetterSaveSession>({ id: crypto.randomUUID(), version: 0, last: d });
  const queue = useRef(Promise.resolve()),
    latest = useRef(d);
  const inFlightRef = useRef(new LatestOperationLock());
  const aiOperation = useRef(new RevisionOperationGuard());
  const mounted = useRef(true);
  const amount = balance(d.total, d.paid);
  const ready = !!(
    d.sender.trim() &&
    d.recipient.trim() &&
    d.sender.trim() !== d.recipient.trim() &&
    d.facts.trim() &&
    d.lawyer &&
    lawyers.some((l) => l.name === d.lawyer) &&
    d.firm.trim() &&
    d.date.trim() &&
    d.term.trim() &&
    amount &&
    Number(amount) > 0 &&
    d.confirmed
  );
  const issues = reviewIssues(d.body, d.sender, d.recipient, amount || '', d.term);
  const unsaveableDirty = isDraftingDirty({
    referenceOptions: referenceDirty ? ['未保存参考'] : [],
    referenceSelected: styles,
    personalStyleDirty: personalDirty,
  });
  const draftDirty = isDraftingDirty({
    values: d === saveSession.current.last ? [] : ['待保存草稿'],
    referenceOptions: referenceDirty ? ['未保存参考'] : [],
    referenceSelected: styles,
    personalStyleDirty: personalDirty,
  });
  async function refresh() {
    setMeta(await service.list(scope));
  }
  useEffect(() => {
    mounted.current = true;
    inFlightRef.current.invalidate();
    aiOperation.current = restartRevisionOperation(aiOperation.current);
    loading('');
    refresh().catch((e) => error(errorText(e)));
    api
      .listLawyers()
      .then(setLawyers)
      .catch((e) => error(errorText(e)));
    return () => {
      mounted.current = false;
      inFlightRef.current.invalidate();
      aiOperation.current.dispose();
    };
  }, []);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (draftDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [draftDirty]);
  function change(patch: Partial<Letter>) {
    aiOperation.current.invalidateContent();
    const next = { ...latest.current, ...patch };
    if (!('confirmed' in patch) && !('body' in patch)) next.confirmed = false;
    latest.current = next;
    set(next);
    verify(false);
    propose(undefined);
    select(undefined);
    status('等待保存');
  }
  function save() {
    const value = latest.current;
    const session = saveSession.current;
    const draftScope = scope;
    const expectedJson = JSON.stringify(value);
    const task = queue.current.then(async () => {
      try {
        await saveLetterSession(session, value, draftScope, service.save);
      } catch (saveError) {
        if (saveError instanceof ApiError && saveError.status === 409) {
          // 旧窗口版本冲突：不覆盖原稿，把当前稿另存为独立新草稿并读回，两份都保留。
          const newId = crypto.randomUUID();
          try {
            const copied = await service.save(draftScope, newId, 0, value);
            const readback = await service.read(draftScope, newId, copied.version);
            if (JSON.stringify(readback.data) !== expectedJson) throw new Error('另存新稿后回读内容不一致');
            if (saveSession.current === session) {
              saveSession.current = { id: newId, version: copied.version, last: value };
              if (latest.current === value) status('版本冲突：当前稿已另存为新草稿 · 本机已保存 · V' + copied.version);
              error('原稿已被其他窗口更新，未覆盖旧版；已将当前文字另存为新草稿并读回核对，两份均保留。');
            }
            return;
          } catch (copyError) {
            throw new Error('版本冲突且另存新草稿失败：' + errorText(copyError) + '；请先复制或下载当前文字，勿关闭页面。');
          }
        }
        if (saveError instanceof ApiError && (saveError.status === 0 || saveError.status >= 500)) {
          // 保存回包丢失：先按草稿 ID 与版本读回核实，不直接覆盖或伪报失败。
          try {
            const draftList = await service.list(draftScope);
            const latestVersion = draftList.items.find((entry) => entry.id === session.id)?.version;
            if (latestVersion && latestVersion > session.version) {
              const readback = await service.read(draftScope, session.id, latestVersion);
              if (JSON.stringify(readback.data) === expectedJson) {
                session.version = latestVersion;
                session.last = value;
                if (latest.current === value) status('丢包后已按版本读回核实 · 本机已保存 · V' + latestVersion);
                return;
              }
            }
          } catch { /* 无法核实则保持待核实，不伪报 */ }
          error('保存回包丢失，结果待核实：当前文字仍保留；请先在「草稿与版本」按 ID 与版本读回核对，不要直接覆盖。');
          throw saveError;
        }
        throw saveError;
      }
      // 正常回包后，按 ID 与版本重新读回正文摘要，确认一致才显示「本机已保存」。
      try {
        const readback = await service.read(draftScope, session.id, session.version);
        if (JSON.stringify(readback.data) !== expectedJson) {
          if (saveSession.current === session) status('保存后回读不一致，待核实 · V' + session.version);
          error('保存后按 ID 与版本读回内容不一致；当前文字仍保留，请核对草稿历史，不视为已保存。');
          return;
        }
      } catch (readError) {
        if (saveSession.current === session) status('保存后回读失败，待核实 · V' + session.version);
        error('保存后无法按 ID 与版本读回核实：' + errorText(readError) + '；当前文字仍保留，请勿直接覆盖。');
        return;
      }
      if (saveSession.current === session && latest.current === value) status('本机已保存（已读回核对） · V' + session.version);
    });
    queue.current = task.catch(() => {
      if (saveSession.current === session) status('保存结果待核实，请保留当前页面');
    });
    return task;
  }
  useEffect(() => {
    if (d === saveSession.current.last) return;
    const t = setTimeout(() => save().catch((e) => error(errorText(e))), 1200);
    return () => clearTimeout(t);
  }, [d]);
  async function run(label: string, fn: () => Promise<void>) {
    const token = inFlightRef.current.begin();
    if (token === null) return;
    error('');
    loading(label);
    try {
      await fn();
    } catch (e) {
      if (mounted.current) error(errorText(e));
    } finally {
      if (inFlightRef.current.finish(token) && mounted.current) loading('');
    }
  }
  function leave(fn: () => void) {
    run('保存中', async () => {
      await save();
      if (
        unsaveableDirty &&
        !confirm('正文和材料已按现有队列保存。参考模板选择及个人风格未保存工作不会随草稿保存，确认放弃并继续？')
      )
        return;
      fn();
    });
  }
  function reset(value: Letter, existing?: { id: string; version: number }) {
    inFlightRef.current.invalidate();
    aiOperation.current = restartRevisionOperation(aiOperation.current);
    loading('');
    setPersonal([]);
    setReferenceDirty(false);
    setPersonalDirty(false);
    setRefId((x) => x + 1);
    setStyles([]);
    const blank = blankLetter();
    const next = { ...blank, ...value };
    latest.current = next;
    saveSession.current = {
      id: existing?.id || crypto.randomUUID(),
      version: existing?.version || 0,
      last: existing ? next : isBlankLetter(next) ? next : blank,
    };
    set(next);
    remember(next.body);
    status(existing ? '已打开 · V' + existing.version : '新草稿');
    setAnalysis('');
    verify(false);
    showReview(!!next.body);
    propose(undefined);
    select(undefined);
    ask('');
    showHistory(false);
    previewVersion(undefined);
    expand(false);
  }
  function material(name: string, text: string, meta?: DraftingSourceMeta, docId?: string) {
    if (latest.current.sources.length >= 12) throw Error('本次最多选择 12 份材料');
    if (latest.current.sources.some((s) => s.name === name && s.text === text)) throw Error('已选择相同材料');
    setAnalysis('');
    change({ sources: [...latest.current.sources, { name, text, ...(docId ? { docId } : {}), ...(meta ? { meta } : {}) }] });
  }
  function rereadMaterial(index: number, range: 'head' | 'tail') {
    const source = d.sources[index];
    if (!source?.docId || !scope) return;
    run('校验原件', async () => {
      const r = await service.source(scope, source.docId!, {
        range,
        ...(source.meta?.sourceSha256 ? { expectedSourceSha256: source.meta.sourceSha256 } : {})
      });
      const next = d.sources.map((item, i) => i === index
        ? { ...item, text: r.text, meta: extractDraftingSourceMeta(r) }
        : item);
      setAnalysis('');
      change({ sources: next });
    });
  }
  function edit(body: string) {
    change({ body, protectedLines: protectedAfterEdit(d.body, body, d.protectedLines) });
  }
  function requestAI(mode: 'rewrite' | 'compose' | 'extract') {
    const from = range?.[0] ?? 0,
      to = range?.[1] ?? d.body.length;
    const text =
      mode === 'extract'
        ? d.sources.map((s) => s.name + '\n' + s.text).join('\n\n')
        : mode === 'compose'
          ? compose(d) + '\n语气：' + d.tone
          : d.body.slice(from, to);
    if (text.length > 50000) return error('内容超出 5 万字符，请分批处理。');
    if (
      !window.confirm(
        '将把' +
          (mode === 'extract'
            ? '左栏全部已选材料的文字（合计 ' + d.sources.reduce((sum, source) => sum + Array.from(source.text).length, 0) + ' 字）\n' +
              d.sources.map((s) => s.name + '（' + Array.from(s.text).length + '字）· ' + sourceExcerptSummary(s.meta) +
                (sourceExcerptWarning(s.meta) ? ' · 警告：' + sourceExcerptWarning(s.meta) : '')).join('\n') +
              '\n实际请求仅含当前片段正文，不混入范围提示。'
            : mode === 'compose'
              ? '已核对的发函信息及事实'
              : range
                ? '选中文字和修改意见'
                : '全文和修改意见') +
          (mode !== 'extract' && styles.length ? '和所选风格说明' : '') +
          '提交至设置中的文本模型，可能使用云端。请确认已获授权。',
      )
    )
      return;
    run('模型处理中', async () => {
      const effort = mode === 'compose'
        ? (composeDeepThinking ? 'high' : 'off')
        : mode === 'rewrite'
          ? (rewriteDeepThinking ? 'high' : 'off')
          : 'off';
      await runRevisionOperation(
        aiOperation.current,
        () => service.assist(mode, text, mode === 'rewrite' ? question : '', [...styles, ...personal], effort),
        (r) => {
          if (mode === 'extract') {
            setAnalysis(r.text);
            return;
          }
          if (mode === 'compose') {
            remember(r.text);
            change({ body: r.text, protectedLines: [] });
            showReview(true);
            return;
          }
          const next = range ? r.text : mergeLines(d.body, r.text, d.protectedLines);
          if (!next.trim() || next === text) throw Error('无可应用的改动。手改段落请使用选段反馈。');
          propose({ base: d.body, from, to, text: next });
        },
        () => {
          if (mounted.current) error('正文、材料或起草信息已变化，旧 AI 结果已失效，请重新生成。');
        },
      );
    });
  }
  function field(
    key: 'sender' | 'recipient' | 'total' | 'paid' | 'date' | 'firm' | 'term',
    label: string,
    placeholder = '',
  ) {
    return (
      <label>
        {label}
        <input value={d[key]} placeholder={placeholder} onChange={(e) => change({ [key]: e.target.value })} />
      </label>
    );
  }
  function openVersion(key: string, n: number) {
    run('读取中', async () => {
      const v = await service.read(scope, key, n);
      previewVersion({ ...v, id: key, version: n });
    });
  }
  return (
    <>
      {word && (
        <React.Suspense fallback={<div className="letter-work">准备 Word 编辑器…</div>}>
          <WordCopy file={word} close={() => setWord(undefined)} />
        </React.Suspense>
      )}
      <div
        className={'letter-work' + (focus ? ' lw-focus' : '')}
        hidden={!!word}
        style={{ display: word ? 'none' : undefined }}
      role="dialog"
      onDragOver={guardFileDrop}
      onDrop={guardFileDrop}
      aria-label="律师函起草"
    >
      <header>
        <button onClick={() => leave(close)} disabled={!!busy}>
          <ChevronLeft />
          工作台
        </button>
        <strong>律师函起草</strong>
        <span className="lw-tag">内部草稿</span>
        <small>{busy || saved}</small>
        <div style={{ flex: 1 }} />
        <button disabled={!!busy} onClick={() => leave(() => reset(blankLetter()))}>
          新建草稿
        </button>
        <button
          disabled={!!busy}
          onClick={() =>
            run('读取记录', async () => {
              await save();
              await refresh();
              previewVersion(undefined);
              showHistory(!history);
            })
          }
        >
          <History />
          草稿与版本
        </button>
        <button disabled={!!busy} onClick={() => run('保存中', save)}>
          保存
        </button>
      </header>
      {err && (
        <div className="lw-error" role="alert">
          {err}
          <button onClick={() => error('')}>关闭提示</button>
        </div>
      )}
      <DraftingVisibility hidden={!history}>
        <div className="lw-history">
          <button onClick={() => showHistory(false)}>返回起草</button>
          <h2>本事项草稿与版本</h2>
          {!meta?.items.length && <p>还没有草稿</p>}
          {meta?.items.map((item) => (
            <details key={item.id}>
              <summary>
                {item.title} · V{item.version}　{new Date(item.time).toLocaleString()}
              </summary>
              <div className="lw-row">
                {Array.from({ length: item.version }, (_, i) => (
                  <button key={i} disabled={!!busy} onClick={() => openVersion(item.id, item.version - i)}>
                    V{item.version - i}
                  </button>
                ))}
              </div>
            </details>
          ))}
          {preview && (
            <>
              <p>
                {new Date(preview.time).toLocaleString()} · V{preview.version}
              </p>
              <pre>
                {preview.data.body || preview.data.facts || preview.data.recipient || '仅保存了表单资料'}
              </pre>
              <div className="lw-row">
                  <button onClick={() => leave(() => reset({ ...preview.data, confirmed: false }))}>恢复为独立新稿</button>
                {meta?.items.find((a) => a.id === preview.id)?.version === preview.version && (
                  <button className="lw-primary" onClick={() => leave(() => reset(preview.data, preview))}>
                    继续编辑此稿
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </DraftingVisibility>
      <DraftingVisibility hidden={history}>
        <fieldset disabled={!!busy} className="lw-grid">
          <section>
            <h2>
              <FileText />
              起草材料
            </h2>
            <select
              aria-label="起草范围"
              value={scope}
              onChange={(e) => {
                const val = e.target.value;
                leave(() => setScope(val));
              }}
            >
              <option value="">临时起草 · 不建案</option>
              {current && <option value={current.caseId}>{current.caseName}</option>}
            </select>
            <p>{scope ? '仅使用选入下方的本案材料。' : '如需读取已有案件，请从对应案件页打开。'}</p>
            <PersonalStyle
              key={'personal' + refId}
              kind="律师函"
              draft={d.body}
              original={original}
              context={d.facts + ' ' + d.body}
              edits={d.protectedLines.join('\n')}
              apply={(next) => {
                aiOperation.current.invalidateContent();
                setPersonal(next);
              }}
              pending={!!busy}
              onDirtyChange={setPersonalDirty}
            />
            <ReferenceStyle
              key={refId}
              selected={styles}
              disabled={!!busy}
              onDirtyChange={setReferenceDirty}
              onChange={(tags) => {
                aiOperation.current.invalidateContent();
                setStyles(tags);
                propose(undefined);
              }}
            />
            <FileTarget
              className="lw-upload"
              title="选择临时材料"
              onFiles={(files) =>
                run('读取文字', async () => {
                  if (latest.current.sources.length + files.length > 12)
                    throw Error('本次最多选择 12 份材料，请减少文件数量');
                  for (const file of files) {
                    const r = await service.upload(file);
                    material(file.name, r.text, extractDraftingSourceMeta(r));
                  }
                })
              }
            >
              <Upload />
              选择临时材料
            </FileTarget>
            <small>
              DOC（Mac）、DOCX、文字 PDF、TXT、MD · 单份 12 MiB 内。只读文字，不调用 OCR。摘录随草稿保存。
            </small>
            {scope && (
              <select
                value=""
                aria-label="选入案卷"
                onChange={(e) => {
                  const doc = meta?.docs.find((a) => a.id === e.target.value);
                  if (doc)
                    run('读取材料', async () => {
                      const r = await service.source(scope, doc.id);
                      material(doc.name, r.text, extractDraftingSourceMeta(r), doc.id);
                    });
                }}
              >
                <option value="">＋ 从本案选入已解析材料</option>
                {meta?.docs.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            )}
            <h3>已选材料 · {d.sources.length}</h3>
            {d.sources.length > 0 && <p className="lw-material-budget">已选 {d.sources.length} 份材料 · 实际片段合计 {d.sources.reduce((sum, source) => sum + Array.from(source.text).length, 0)} 字；总预算 50,000 字。</p>}
            {d.sources.map((s, i) => (
              <details key={i}>
                <summary>{s.name} · {Array.from(s.text).length} 字 · {s.meta ? (s.meta.range === 'tail' ? '尾段' : '前段') : '旧版无范围信息'}</summary>
                <p>{sourceExcerptSummary(s.meta)}</p>
                {sourceExcerptWarning(s.meta) && <p role="alert">警告：{sourceExcerptWarning(s.meta)}</p>}
                {s.docId && scope && (
                  <button type="button" onClick={() => rereadMaterial(i, s.meta?.range === 'tail' ? 'head' : 'tail')}>
                    {s.meta?.range === 'tail' ? '校验原件摘要并改选前段' : '校验原件摘要并改选尾段'}
                  </button>
                )}
                <pre>{s.text}</pre>
                <button
                  onClick={() => {
                    if (
                      confirm('从此稿移出「' + s.name + '」？原文件和历史版本保留。') &&
                      confirm('再次确认移出「' + s.name + '」？')
                    ) {
                      setAnalysis('');
                      change({ sources: d.sources.filter((_, j) => i !== j) });
                    }
                  }}
                >
                  移出本稿
                </button>
              </details>
            ))}
            <button disabled={!d.sources.length} onClick={() => requestAI('extract')}>
              <Sparkles />
              AI 梳理材料
            </button>
            {analysis && (
              <>
                <h3>待核实摘录</h3>
                <pre>{analysis}</pre>
                <button
                  onClick={() => {
                    change({ facts: [d.facts, analysis].filter(Boolean).join('\n') });
                    showReview(false);
                    setAnalysis('');
                  }}
                >
                  追加到事实区核对
                </button>
              </>
            )}
            <p>无需调用模型也可直接填写。正式发函需另行核验依据和原件。</p>
          </section>
          <section className="lw-page">
            <div className="lw-row">
              <button
                onClick={() => {
                  const t = area.current!;
                  if (t.selectionStart === t.selectionEnd) return error('请先选中中间正文中的文字');
                  t.closest('fieldset')?.querySelector('.lw-review')?.scrollTo(0, 0);
                  select([t.selectionStart, t.selectionEnd]);
                  propose(undefined);
                  showReview(true);
                  expand(false);
                }}
              >
                反馈选段
              </button>
              <button
                disabled={!d.body.trim() || !!suggest}
                onClick={() =>
                  run('加载模板', async () => {
                    await save();
                    setWord(
                      new File([await service.word(d.body)], '律师函-内部草稿.docx', {
                        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                      }),
                    );
                  })
                }
              >
                Word 排版
              </button>
              <button onClick={() => expand(!focus)}>{focus ? '返回三栏' : '专注编辑'}</button>
              <button
                className="lw-primary"
                disabled={!d.body.trim() || !!suggest}
                onClick={() =>
                  run('导出中', async () => {
                    await save();
                    await service.download(d.body);
                  })
                }
              >
                <Download />
                内部 Word
              </button>
            </div>
            <div className="lw-paper">
              <small>内部草稿 · 待核实 · 不得对外发送</small>
              <h1>律 师 函</h1>
              <textarea
                aria-label="律师函正文"
                ref={area}
                value={d.body}
                maxLength={50000}
                onChange={(e) => edit(e.target.value)}
                placeholder="可直接在此输入正文，或核对左侧信息后起草。标题与内部标记由系统添加。"
              />
            </div>
            <div className="lw-row">
              <small>
                {meta?.template ? '本机函头模板' : '通用版式'} · {d.body.length} 字
              </small>
              <small>
                <ShieldCheck />
                {verified ? '已人工复核 · ' : ''}事实库未接入，正式定稿关闭
              </small>
            </div>
          </section>
          <section className="lw-review">
            <div className="lw-row">
              <button className={!review ? 'lw-active' : ''} onClick={() => showReview(false)}>
                信息核对
              </button>
              <button className={review ? 'lw-active' : ''} onClick={() => showReview(true)}>
                审阅与反馈
              </button>
            </div>
            {!review ? (
              <>
                {field('sender', '委托人')}
                {field('recipient', '收函人')}
                <div className="lw-pair">
                  {field('total', '对账余额（元）', '30000')}
                  {field('paid', '对账后抵扣（元）', '无抵扣请填 0')}
                </div>
                <div className="lw-money">
                  拟催收本金 <strong>{amount === null ? '待核对' : '¥ ' + amount}</strong>
                </div>
                <small>仅填写本合同对账后已核实的抵扣合计，勿重复扣款。</small>
                {field('term', '收到本函之日起', '例如 五个工作日')}
                <label>
                  事实与依据
                  <textarea
                    rows={5}
                    value={d.facts}
                    placeholder="填写履行情况、原文出处及付款归属"
                    onChange={(e) => change({ facts: e.target.value })}
                  />
                </label>
                {field('firm', '律所全称')}
                <label>
                  经办律师
                  <select value={d.lawyer} onChange={(e) => change({ lawyer: e.target.value })}>
                    <option value="">选择名册律师</option>
                    {lawyers.map((l) => (
                      <option key={l.id} value={l.name}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>
                {!lawyers.length && (
                  <small>名册暂无律师，可先在中栏手写内部草稿。名册在设置的委托手续档案中维护。</small>
                )}
                {field('date', '落款日期', '年 月 日')}
                <label>
                  语气
                  <select value={d.tone} onChange={(e) => change({ tone: e.target.value })}>
                    <option>正式催告</option>
                    <option>温和协商</option>
                  </select>
                </label>
                <label className="lw-confirm">
                  <input
                    type="checkbox"
                    checked={d.confirmed}
                    onChange={(e) => change({ confirmed: e.target.checked })}
                  />{' '}
                  已核实主体、付款归属、金额及期限
                </label>
                {d.body ? (
                  <p>已保留原稿。修改信息后请核对中栏正文，重新起草可另建草稿。</p>
                ) : (
                  <div className="lw-row">
                    <button
                      className="lw-primary"
                      disabled={!ready}
                      onClick={() => {
                        remember(compose(d));
                        change({ body: compose(d) });
                        showReview(true);
                      }}
                    >
                      本机起草
                      <ArrowRight />
                    </button>
                    <button disabled={!ready} onClick={() => requestAI('compose')}>
                      AI 起草
                    </button>
                  </div>
                )}
                {!d.body && (
                  <label className="lw-confirm">
                    <input
                      type="checkbox"
                      data-testid="letter-compose-deep-thinking"
                      checked={composeDeepThinking}
                      onChange={(e) => setComposeDeepThinking(e.target.checked)}
                    />{' '}
                    AI 起草开启深度思考（高，复杂文书默认开启）
                  </label>
                )}
              </>
            ) : (
              <>
                <h3>反馈给 AI · {range ? '选段' : '全文'}</h3>
                {range && (
                  <>
                    <pre>{d.body.slice(...range)}</pre>
                    <button
                      onClick={() => {
                        select(undefined);
                        propose(undefined);
                      }}
                    >
                      切换全文
                    </button>
                  </>
                )}
                <Presets
                  choose={(v) => {
                    aiOperation.current.invalidateContent();
                    ask(v);
                    propose(undefined);
                  }}
                />
                <textarea
                  rows={4}
                  value={question}
                  onChange={(e) => {
                    aiOperation.current.invalidateContent();
                    ask(e.target.value);
                    propose(undefined);
                  }}
                  placeholder="把催告语气调得温和一些，保留原金额和期限。"
                />
                <label className="lw-confirm">
                  <input
                    type="checkbox"
                    data-testid="letter-rewrite-deep-thinking"
                    checked={rewriteDeepThinking}
                    onChange={(e) => setRewriteDeepThinking(e.target.checked)}
                  />{' '}
                  修改建议开启深度思考（高）
                </label>
                <button
                  className="lw-primary"
                  disabled={!question.trim() || !d.body.trim()}
                  onClick={() => requestAI('rewrite')}
                >
                  <Sparkles />
                  获取修改建议
                </button>
                <p>全文修改保护手改段落。需改动这些内容时，请在中栏选中文字后点「反馈选段」。</p>
                {suggest && (
                  <>
                    <Compare before={suggest.base.slice(suggest.from, suggest.to)} after={suggest.text} />
                    <div className="lw-row">
                      <button
                        onClick={() => {
                          if (!original) remember(d.body);
                          edit(applySuggestion(d.body, suggest));
                          ask('');
                        }}
                      >
                        接受修改
                      </button>
                      <button onClick={() => propose(undefined)}>拒绝</button>
                    </div>
                  </>
                )}
                <DraftAudit
                  lines={d.body.split('\n')}
                  word={() => service.word(d.body)}
                  disabled={!!busy || !!suggest}
                  locate={({ index, quote }) => {
                    const el = area.current;
                    if (!el) return;
                    const lines = d.body.split('\n');
                    const off = lines.slice(0, index).reduce((n, s) => n + s.length + 1, 0);
                    const at = lines[index].indexOf(quote);
                    el.focus();
                    el.setSelectionRange(
                      off + Math.max(at, 0),
                      off + (at < 0 ? lines[index].length : at + quote.length),
                    );
                    el.scrollTop = Math.max(
                      0,
                      (el.scrollHeight * off) / Math.max(1, d.body.length) - el.clientHeight / 2,
                    );
                  }}
                />
                <h3>复核提示</h3>
                <p>
                  {issues.length
                    ? '请核对缺失或表述不同的项目：' + issues.join('、')
                    : '表单关键文字出现在正文中，仍须人工核实。'}
                </p>
                {d.body.includes('【') && <p>稿件含待补充标记。</p>}
                <label className="lw-confirm">
                  <input type="checkbox" checked={verified} onChange={(e) => verify(e.target.checked)} />{' '}
                  我已复核当前文字，仅作内部使用
                </label>
              </>
            )}
          </section>
        </fieldset>
      </DraftingVisibility>
      </div>
    </>
  );
}

const WordCopy = React.lazy(() => import('./WordCopy'));
