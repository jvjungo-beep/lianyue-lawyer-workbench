import { LendingTrial } from './LendingTrial';
import { DraftAudit } from './DraftAudit';
import { paragraphs } from '../../draftAudit';
import { BatchWorkspace } from './BatchWorkspace';
import type { BatchDoc } from '../../draftBatch';
import { Compare, DraftingVisibility, Presets } from './Revision';
import { RevisionOperationGuard, restartRevisionOperation, revision, runRevisionOperation } from '../../revision';
import { applySuggestion, isDraftingDirty, type Suggestion } from '../../drafting';
import { FileTarget, guardFileDrop } from './FileTarget';
import { PersonalStyle } from './PersonalStyle';
import { ReferenceStyle } from './ReferenceStyle';
import { EvidencePanel, type Memory } from './EvidencePanel';
import { DRAFTING_TEMPLATE_LIMITS as limits, draftingWholePartyRole } from '@litigation/shared';
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, ArrowLeft, Download, Upload, Search } from 'lucide-react';
import type { CaseProfile, DraftingTemplateDocType } from '@litigation/shared';
import { api as workbench, templateCenter as api, draftingApi } from '../../api';
import type { Item } from '../../api/templateCenter';
import { docTypeOf, fieldsFor, readDraftInputs, styleKind, templateLimitIssue } from '../../templateCenter';
import { LetterWorkspace } from './LetterWorkspace';
import './templates.css';
const WordCopy = React.lazy(() => import('./WordCopy'));
const message = (e: unknown) => (e instanceof Error ? e.message : '请检查本机目录和模板');
const caption = (item: Item) =>
  docTypeOf(item) === 'preserve'
    ? '诉中财产保全申请书'
    : docTypeOf(item) === 'withdraw'
      ? '撤诉申请书 · 撤回起诉'
      : item.name;
type ImportDocTypeChoice = DraftingTemplateDocType | 'auto';
export function ImportDocTypeSelect({
  value,
  onChange,
}: {
  value: ImportDocTypeChoice;
  onChange: (value: ImportDocTypeChoice) => void;
}) {
  return (
    <select aria-label="导入文书类型" value={value} onChange={(e) => onChange(e.target.value as ImportDocTypeChoice)}>
      <option value="auto">按官方模板自动识别</option>
      <option value="preserve">诉中财产保全</option>
      <option value="withdraw">撤回起诉</option>
      <option value="other">其他文书</option>
    </select>
  );
}
type Props = { current: CaseProfile | null; close: () => void };
export function TemplateCenter({ current, close }: Props) {
  return <ScopedTemplates key={current?.caseId || ''} current={current} close={close} />;
}
function ScopedTemplates({ current, close }: Props) {
  const storageKey = 'drafting.favoriteTemplates.v1';
  const [onlyStars, filterStars] = useState(false);
  const [stars, updateStars] = useState<string[]>(() => {
    try {
      const ids = JSON.parse(localStorage.getItem(storageKey) || '[]');
      return Array.isArray(ids) ? ids : [];
    } catch {
      return [];
    }
  });
  function star(i: Item) {
    const saved = stars.includes(i.id);
    if (saved && (!confirm('取消收藏「' + i.name + '」？模板仍保留。') || !confirm('确认取消收藏？'))) return;
    const next = saved ? stars.filter((id) => id !== i.id) : [...stars, i.id];
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      updateStars(next);
    } catch {
      notify('无法保存收藏，请检查浏览器存储。');
    }
  }
  const [trial, showTrial] = useState(false);
  const [batch, begin] = useState(false);
  const memory = React.useRef<Memory>({ scope: current?.caseId || '', entries: [] });
  const [library, set] = useState<Item[]>([]),
    [category, choose] = useState(''),
    [query, search] = useState(''),
    [pending, busy] = useState(false),
    [note, notify] = useState(''),
    [letter, openLetter] = useState(false),
    [form, open] = useState<{ item: Item; lines: string[]; current: CaseProfile | null }>(),
    [custom, group] = useState('我的模板'),
    [importDocType, chooseDocType] = useState<ImportDocTypeChoice>('auto');
  async function load() {
    set(
      (await api.list()).sort(
        (a, b) => a.category.localeCompare(b.category, 'zh') || a.name.localeCompare(b.name, 'zh'),
      ),
    );
  }
  useEffect(() => {
    load().catch((e) => notify(message(e)));
  }, []);
  async function select(item: Item) {
    busy(true);
    notify('');
    try {
      const { templates, profile } = await readDraftInputs([item], current, api.read, workbench.getCase);
      open({ ...templates[0], current: profile });
    } catch (e) {
      notify(message(e));
    } finally {
      busy(false);
    }
  }
  async function upload(files: File[]) {
    if (
      !files.length ||
      !confirm(
        '确认将选中的 ' + files.length + ' 份空白 DOCX 保存至本机模板库？请确保已去除案件信息、批注及修订。',
      )
    )
      return;
    busy(true);
    let count = 0;
    const failures: string[] = [];
    try {
      for (const f of files) {
        try {
          if ((await api.add(f, custom.trim() || '我的模板', importDocType === 'auto' ? undefined : importDocType)).added) count++;
        } catch (e) {
          failures.push(f.name + '：' + message(e));
        }
      }
      await load();
      choose('');
      search('');
      notify(
        '新增 ' +
          count +
          ' 份，跳过重复 ' +
          (files.length - count - failures.length) +
          ' 份。' +
          failures.join('；'),
      );
    } catch (e) {
      notify(message(e));
    } finally {
      busy(false);
    }
  }
  if (letter) return <LetterWorkspace current={current} close={() => openLetter(false)} />;
  const normalizedQuery = query.replace(/\s+/g, '');
  const items = library.filter(
    (i) =>
      (!onlyStars || stars.includes(i.id)) &&
      (!category || category === i.category) &&
      (!normalizedQuery || [caption(i), i.name, i.category].some((text) => text.replace(/\s+/g, '').includes(normalizedQuery))),
  );
  const builtinLetterMatches = !onlyStars && !category && Boolean(normalizedQuery) && '律师函起草律师函'.replace(/\s+/g, '').includes(normalizedQuery);
  const categories = [...new Set(library.map((i) => i.category))];
  const card = (i: Item) => (
    <div key={i.id} className="tc-fav-card">
      <button className="tc-card" disabled={pending} onClick={() => select(i)}>
        <FileText />
        <b>{caption(i)}</b>
        <small>
          {i.category} · {i.count} 个填空
        </small>
      </button>
      <button
        className="tc-star"
        aria-label={'收藏 ' + i.name}
        aria-pressed={stars.includes(i.id)}
        onClick={() => star(i)}
      >
        {stars.includes(i.id) ? '★' : '☆'}
      </button>
    </div>
  );
  return createPortal(
    <div role="dialog" onDragOver={guardFileDrop} onDrop={guardFileDrop} aria-label="文书起草" className="tc">
      {trial ? (
        <LendingTrial close={() => showTrial(false)} />
      ) : batch ? (
        <BatchWorkspace
          current={current}
          library={library}
          close={() => begin(false)}
          editor={(doc, save) => (
            <Fill
              key={doc.item.id}
              item={doc.item}
              lines={doc.lines}
              current={current}
              memory={memory.current}
              batch={doc}
              finish={save}
              close={() => begin(false)}
            />
          )}
        />
      ) : form ? (
        <Fill
          key={JSON.stringify([form.item.id, current?.caseId])}
          memory={memory.current}
          {...form}
          close={() => open(undefined)}
        />
      ) : (
        <>
          <header>
            <button onClick={close} disabled={pending}>
              <ArrowLeft />
              返回工作台
            </button>
            <b>法律文书起草</b>
            <button disabled={pending} onClick={() => showTrial(true)}>民间借贷 · 虚拟试填</button>
            <button className="selected" disabled={pending || library.length < 2} onClick={() => begin(true)}>
              一案多文书
            </button>
            <small>{current?.caseName || '临时起草'}　·　本机私有库</small>
          </header>
          <div className="tc-shell">
            <aside>
              <button
                className={onlyStars ? 'selected' : ''}
                onClick={() => {
                  filterStars(!onlyStars);
                  choose('');
                  search('');
                }}
              >
                ★ 我的收藏 <small>{library.filter((i) => stars.includes(i.id)).length}</small>
              </button>
              <h3>模板分类</h3>
              {['', ...categories].map((c) => (
                <button
                  key={c}
                  className={category === c ? 'selected' : ''}
                  onClick={() => {
                    filterStars(false);
                    choose(c);
                  }}
                >
                  {c || '全部模板'}
                  <small>{library.filter((i) => !c || i.category === c).length}</small>
                </button>
              ))}
            </aside>
            <main>
              <div className="tc-tools">
                <Search />
                <input
                  aria-label="搜索模板"
                  placeholder="搜索撤诉、保全、调查令…"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                <input
                  aria-label="导入分类"
                  title="导入分类"
                  value={custom}
                  onChange={(e) => group(e.target.value)}
                  maxLength={80}
                />
                <ImportDocTypeSelect value={importDocType} onChange={chooseDocType} />
                <FileTarget title="批量导入" disabled={pending} accept=".docx" maxMiB={8} onFiles={upload}>
                  <Upload />
                  批量导入
                </FileTarget>
              </div>
              <small>支持带【字段名】或【　】的空白 DOCX，单份不超过 8 MiB。导入前可修改右侧分类名称。搜索自动忽略空白，内置与导入模板统一按名称、类别检索。</small>
              <small role="note" data-testid="batch-import-disabled-reason">{pending ? '批量导入当前禁用：正在读取或保存模板，请等待当前操作完成。' : '批量导入禁用条件：非 DOCX、超过 8 MiB、含案件信息/批注/修订或正在处理其他模板时不可导入。'}</small>
              {(pending || note) && <p role="status">{pending ? '正在读取模板…' : note}</p>}
              {!onlyStars && !query && !category && (
                <>
                  <h3>常用文书</h3>
                  <div className="tc-cards">
                    <button className="tc-card" onClick={() => openLetter(true)}>
                      <FileText />
                      <b>律师函起草</b>
                      <small>材料梳理 · 金额核对 · AI 审阅</small>
                    </button>
                    {library.filter((i) => docTypeOf(i) !== 'other').map(card)}
                  </div>
                </>
              )}
              <h3>
                {onlyStars ? '我的收藏' : category || (normalizedQuery ? '搜索结果' : '模板库')} · {items.length + (builtinLetterMatches ? 1 : 0)}
              </h3>
              <div className="tc-cards">
                {builtinLetterMatches && (
                  <div className="tc-fav-card">
                    <button className="tc-card" disabled={pending} onClick={() => openLetter(true)}>
                      <FileText />
                      <b>律师函起草</b>
                      <small>常用文书（内置） · 材料梳理 · 金额核对 · AI 审阅</small>
                    </button>
                  </div>
                )}
                {items.map(card)}
              </div>
              {!items.length && !builtinLetterMatches && <p>没有匹配模板，请调整搜索条件或导入空白文书。</p>}
            </main>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}
export function Fill({
  item,
  lines,
  current,
  close,
  memory,
  batch,
  finish,
  pending: parentPending = false,
}: Props & {
  batch?: BatchDoc;
  finish?: (doc: BatchDoc) => void;
  memory: Memory;
  item: Item;
  lines: string[];
  pending?: boolean;
}) {
  const [styles, setStyles] = useState<string[]>([]);
  const [personal, setPersonal] = useState<string[]>([]);
  const [evidenceDirty, setEvidenceDirty] = useState(false);
  const [evidenceBusy, setEvidenceBusy] = useState(false);
  const [referenceDirty, setReferenceDirty] = useState(false);
  const [personalDirty, setPersonalDirty] = useState(false);
  const fields = fieldsFor(lines, current);
  const wholeRole = (row: number) =>
    item.fieldOnlyRows?.includes(row) ? '' : draftingWholePartyRole(lines[row] || '');
  const [values, set] = useState(() => batch?.values ?? fields.map((f) => f.value)),
    [ok, confirmScope] = useState(batch?.checked ?? false),
    [err, error] = useState(''),
    [word, show] = useState<File>(),
    [pending, busy] = useState(false),
    [tip, suggest] = useState<Suggestion & { index: number }>();
  const locked = pending || parentPending;
  const operationLocked = locked || evidenceBusy;
  const prose = (v: string[]) =>
    v.filter((_, i) => /理由|事实|依据|经过|事项|说明/.test(fields[i].label)).join('\n');
  const [original, remember] = useState('');
  const [target, aim] = useState<{ index: number; from: number; to: number; base: string }>();
  const [instruction, ask] = useState(''),
    [focus, expand] = useState(false),
    [deepThinking, setDeepThinking] = useState(false);
  const [versions, saveVersions] = useState<
    { values: string[]; parties: Record<string, string[]>; label: string }[]
  >([]);
  const sheet = React.useRef<HTMLDivElement>(null);
  const panel = React.useRef<HTMLElement>(null);
  const operation = React.useRef(new RevisionOperationGuard());
  const mounted = React.useRef(true);
  useEffect(() => {
    mounted.current = true;
    operation.current = restartRevisionOperation(operation.current);
    busy(false);
    return () => {
      mounted.current = false;
      operation.current.dispose();
    };
  }, []);
  function saveVersionsToLocal(entries: { values: string[]; parties: Record<string, string[]>; label: string }[], reason: string): boolean {
    try {
      const payload = {
        exportedAt: new Date().toISOString(),
        reason,
        maxVersions: 20,
        template: item.name,
        versions: entries
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `模板填写版本备份-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      return true;
    } catch {
      return false;
    }
  }
  function snapshot(label: string): boolean {
    if (versions.length >= 20) {
      // R19：第 21 次（含恢复前自动留版）不得静默淘汰旧版；提供本机另存或取消。
      const proceed = window.confirm('本次留版已达到 20 份上限。确定＝先将现有 20 份版本另存到本机文件后继续；取消＝保留原 20 份不变。');
      if (!proceed) {
        error('第 21 次留版已取消：原 20 份版本保持不变。');
        return false;
      }
      if (!saveVersionsToLocal(versions, '第21次留版前备份')) {
        error('本机另存失败，已取消第 21 次留版；原 20 份版本保持不变。');
        return false;
      }
    }
    saveVersions((prev) =>
      prev.length >= 20 ? prev : [{ values, parties, label: label + ' · ' + new Date().toLocaleTimeString() }, ...prev],
    );
    return true;
  }
  function clearReview(invalidateContent = true) {
    if (invalidateContent) operation.current.invalidateContent();
    aim(undefined);
    suggest(undefined);
    error('');
  }
  function selectText(i: number, el: HTMLTextAreaElement) {
    const { selectionStart: a, selectionEnd: b } = el;
    const from = a === b ? 0 : a,
      to = a === b ? values[i].length : b;
    if (!values[i].slice(from, to).trim()) return;
    clearReview(false);
    ask('');
    aim({ index: i, from, to, base: values[i] });
    expand(false);
    panel.current?.scrollTo(0, 0);
  }
  const kind = docTypeOf(item);
  const required = true;
  const [parties, replaceParties] = useState<Record<string, string[]>>(() =>
    Object.fromEntries(
      Object.entries(batch?.parties ?? {}).filter(([row]) => wholeRole(Number(row))),
    ),
  );
  const missing =
    values.filter((x, i) => !parties[fields[i].row] && !x.trim()).length +
    Object.values(parties)
      .flat()
      .filter((v) => !v.trim()).length;
  const limitIssue = templateLimitIssue(values, parties);
  const reviewRequired = (required && !ok) || !!limitIssue;
  const outputLocked = operationLocked || !!tip || reviewRequired;
  function apply(v: string[], ps: Record<string, string[]>) {
    if (!original.trim() && prose(v).trim()) remember(prose(v));
    set(v);
    replaceParties(ps);
    confirmScope(false);
    clearReview();
  }
  function identities(row: number, names: string[]) {
    if (!parties[row]) {
      if (names.some((n) => n.trim().length > limits.party))
        return error('整段填写每位主体最多 ' + limits.party + ' 字，已保留原有逐栏填写。');
      error('');
    }
    const next = { ...parties };
    if (names.length) next[row] = names;
    else delete next[row];
    apply(values, next);
  }
  const change = (i: number, v: string) => {
    set(values.map((x, j) => (i === j ? v : x)));
    confirmScope(false);
    clearReview();
  };
  const draftingDirty = isDraftingDirty({
    values,
    parties,
    versions,
    evidenceDirty,
    personalStyleDirty: personalDirty,
    referenceOptions: referenceDirty ? ['未保存参考'] : [],
    referenceSelected: styles,
  });
  const transientDirty = isDraftingDirty({
    versions,
    evidenceDirty,
    personalStyleDirty: personalDirty,
    referenceOptions: referenceDirty ? ['未保存参考'] : [],
    referenceSelected: styles,
  });
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (draftingDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [draftingDirty]);
  async function perform<T>(request: () => Promise<T>, commit: (value: T) => void, staleMessage: string) {
    if (operation.current.busy || parentPending || evidenceBusy) return;
    busy(true);
    try {
      await runRevisionOperation(operation.current, request, commit, () => {
        if (mounted.current) error(staleMessage);
      });
    } finally {
      if (mounted.current) busy(operation.current.busy);
    }
  }
  async function assist() {
    if (!target) return;
    const { base, from, to, index } = target;
    if (!confirm('将右栏所示原文、修改要求及已选风格发送至配置的模型，可能使用云端。确认已获授权？')) return;
    error('');
    suggest(undefined);
    try {
      await perform(
        () =>
          draftingApi.assist(
            'rewrite',
            base.slice(from, to),
            '只返回修订后的文字，保留事实、金额和日期，不得新增法律依据。' + instruction,
            [...styles, ...personal],
            deepThinking ? 'high' : 'off',
          ),
        (r) => {
          panel.current?.scrollTo(0, 0);
          suggest({ ...revision(base, from, to, r.text), index });
        },
        '正文或选材已变化，旧修订建议已失效，请重新生成。',
      );
    } catch (e) {
      if (mounted.current) error(message(e));
    }
  }
  async function generate(edit: boolean) {
    error('');
    if (
      Object.values(parties)
        .flat()
        .some((n) => !n.trim())
    ) {
      error('请补齐新增的主体信息。');
      return;
    }
    try {
      await perform(
        () => api.word(item, values, parties),
        (file) => {
          if (edit) show(file);
          else {
            const link = document.createElement('a');
            link.href = URL.createObjectURL(file);
            link.download = file.name;
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 30000);
          }
        },
        '填写内容已变化，旧 Word 结果不得排版或下载，请重新生成。',
      );
    } catch (e) {
      if (mounted.current) error(message(e));
    }
  }
  let cursor = 0;
  return (
    <>
      {word && (
        <React.Suspense fallback={<p>加载排版…</p>}>
          <WordCopy file={word} close={() => show(undefined)} />
        </React.Suspense>
      )}
      <header hidden={!!word} style={{ display: word ? 'none' : undefined }}>
        <button
          disabled={operationLocked || !!(batch && tip)}
          onClick={() => {
            if (batch && finish) {
              if (transientDirty && !confirm('保留当前填写返回本组？临时版本和当前选材将关闭。')) return;
              finish({
                ...batch,
                values,
                parties,
                checked:
                  ok &&
                  !limitIssue &&
                  !Object.values(parties)
                    .flat()
                    .some((x) => !x.trim()),
              });
              return;
            }
            if (!draftingDirty || confirm('返回后本次填写、选材和临时版本不会保留，请先下载或保存需要的草稿。确认返回？'))
              close();
          }}
        >
          <ArrowLeft />
          {batch ? '保留填写并返回本组' : '模板库'}
        </button>
        <b>{caption(item)}</b>
        <small>内部草稿 · 尚余 {missing} 项 · 不自动保存</small>
        {limitIssue && <strong role="alert">{limitIssue}已保留输入，请调整后再生成。</strong>}
      </header>
      <DraftingVisibility hidden={!!word}>
        <div className={'tc-shell tc-fill rev-shell' + (focus ? ' rev-focus' : '')}>
        <aside>
          <h3>材料与参考</h3>
          <PersonalStyle
            kind={styleKind(item)}
            draft={prose(values)}
            original={original}
            context={item.name + ' ' + values.join(' ')}
            edits={values.filter((_, i) => /理由|事实/.test(fields[i].label)).join('\n')}
            apply={(next) => {
              operation.current.invalidateContent();
              setPersonal(next);
            }}
            pending={operationLocked}
            onDirtyChange={setPersonalDirty}
          />
          <ReferenceStyle
            selected={styles}
            disabled={operationLocked}
            onDirtyChange={setReferenceDirty}
            onChange={(tags) => {
              operation.current.invalidateContent();
              setStyles(tags);
              suggest(undefined);
            }}
          />
          <EvidencePanel
            key={JSON.stringify([item.id, current?.caseId])}
            fieldOnlyRows={item.fieldOnlyRows}
            styles={[...styles, ...personal]}
            pending={locked}
            onDirtyChange={setEvidenceDirty}
            onBusyChange={setEvidenceBusy}
            {...{
              name: item.name,
              scope: current?.caseId || '',
              lines,
              fields,
              values,
              parties,
              memory,
              apply,
            }}
          />
        </aside>
        <main>
          <div className="rev-toolbar">
            <b>文稿编辑</b>
            <small>{values.join('').length} 字已填</small>
            <button onClick={() => expand(!focus)}>{focus ? '返回三栏' : '专注编辑'}</button>
          </div>
          <div ref={sheet} className="tc-sheet">
            <small>按原文填写 · 表格按单元格顺序显示 · 最终版式请看 Word</small>
            {Array.from(new Set(fields.map(f => f.reuseNote).filter(Boolean))).map(note => (
              <small key={note}>第 {fields.flatMap((f, i) => f.reuseNote === note ? [i + 1] : []).join('、')} 项{note}</small>
            ))}
            {lines.map((line, row) => {
              const role = wholeRole(row);
              const wholeParties = role ? parties[row] : undefined;
              if (wholeParties) {
                cursor += fields.filter((f) => f.row === row).length;
                return (
                  <div className="tc-line" key={row}>
                    {wholeParties.map((n, j) => (
                      <div key={j}>
                        {role} {j + 1} ·{' '}
                        {/公司|中心|企业|事务所|合作社|研究所|银行|学校|医院|协会|集团|组织/.test(n)
                          ? '单位（核对名称、信用代码、住所、负责人）'
                          : '个人或其他主体（请核对类型和身份）'}
                        <textarea
                          rows={2}
                          disabled={locked}
                          aria-invalid={n.trim().length > limits.party}
                          placeholder="填写本主体完整身份信息，不含角色前缀"
                          value={n}
                          onChange={(e) =>
                            identities(
                              row,
                              wholeParties.map((v, k) => (j === k ? e.target.value : v)),
                            )
                          }
                        />
                        <button
                          disabled={locked}
                          onClick={() => {
                            if (
                              confirm('移出本稿中的' + role + (j + 1) + '？') &&
                              confirm('再次确认移出该主体？原材料不变。')
                            )
                              identities(
                                row,
                                wholeParties.filter((_, k) => k !== j),
                              );
                          }}
                        >
                          移出该主体
                        </button>
                      </div>
                    ))}
                    <button
                      disabled={locked || wholeParties.length >= limits.partiesPerRow}
                      onClick={() => identities(row, [...wholeParties, ''])}
                    >
                      ＋ 增加{role}
                    </button>
                    <small>本段 {wholeParties.length} / {limits.partiesPerRow} 位主体，每位最多 {limits.party} 字</small>
                  </div>
                );
              }
              return (
                <div key={row} className="tc-line">
                  {role && (
                    <div>
                      <button
                        disabled={locked}
                        onClick={() => {
                          let i = fields.findIndex((f) => f.row === row);
                          const existing = fields.some((f, k) => f.row === row && values[k]);
                          identities(row, [
                            existing
                              ? line
                                  // 角色头可含制表符，保留首个身份槽起的实际内容。
                                  .slice(line.indexOf('【'))
                                  .replace(/【[^】]*】/g, () => values[i++] || '【待核实】')
                              : '',
                          ]);
                        }}
                      >
                        单位 / 多主体整段填写
                      </button>
                    </div>
                  )}
                  {line.split(/(【[^【】\n]*】)/g).map((part, n) => {
                    if (n % 2 === 0) return part;
                    const i = cursor++,
                      f = fields[i],
                      long = /理由|事实|依据|经过|事项|财产|说明/.test(f.label);
                    const props = {
                      disabled: locked,
                      'aria-label': f.label + ' ' + (i + 1),
                      'aria-invalid': values[i].length > limits.value,
                      placeholder: f.label,
                      value: values[i],
                      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                        change(i, e.target.value),
                    };
                    return long ? (
                      <div key={i}>
                        <textarea rows={3} {...props} />
                        <button
                          disabled={!values[i].trim() || locked}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) =>
                            selectText(i, e.currentTarget.previousElementSibling as HTMLTextAreaElement)
                          }
                        >
                          AI 修订 · 选段或整段
                        </button>
                      </div>
                    ) : (
                      <input
                        key={i}
                        {...props}
                        style={{
                          width:
                            Math.max(5, Math.min(36, Math.max(values[i].length, f.label.length) + 2)) + 'em',
                        }}
                      />
                    );
                  })}
                </div>
              );
            })}
          </div>
        </main>
        <aside ref={panel} className="rev-side">
          <h3>AI 修订</h3>
          {target ? (
            <>
              <small>
                {fields[target.index].label} ·{' '}
                {target.from === 0 && target.to === target.base.length ? '整段' : '选段'}
              </small>
              {tip ? (
                <Compare before={tip.base.slice(tip.from, tip.to)} after={tip.text} />
              ) : (
                <blockquote>{target.base.slice(target.from, target.to)}</blockquote>
              )}
              {tip && (
                <div className="rev-actions">
                  <button
                    className="selected"
                    disabled={locked || values[tip.index] !== tip.base}
                    onClick={() => {
                      const next = applySuggestion(values[tip.index], tip);
                      if (next.length > limits.value)
                        return error('修改后将超过 ' + limits.value + ' 字，已保留原文和建议。');
                      if (!original.trim()) remember(prose(values));
                      snapshot('接受修订前');
                      change(tip.index, next);
                    }}
                  >
                    接受修改
                  </button>
                  <button onClick={() => clearReview()}>拒绝</button>
                </div>
              )}
              <Presets
                disabled={operationLocked}
                choose={(value) => {
                  operation.current.invalidateContent();
                  ask(value);
                }}
              />
              <textarea
                aria-label="修改要求"
                disabled={operationLocked}
                placeholder="输入修改要求，或直接润色"
                rows={3}
                maxLength={1200}
                value={instruction}
                onChange={(e) => {
                  operation.current.invalidateContent();
                  ask(e.target.value);
                }}
              />
              <label className="tc-think-toggle">
                <input
                  type="checkbox"
                  data-testid="template-rewrite-deep-thinking"
                  checked={deepThinking}
                  disabled={operationLocked}
                  onChange={(e) => setDeepThinking(e.target.checked)}
                />{' '}
                开启深度思考（高，复杂修订建议开启）
              </label>
              <button disabled={operationLocked} className="selected" onClick={assist}>
                {locked ? '处理中…' : tip ? '重新生成' : '获取修改建议'}
              </button>
              {!tip && (
                <button disabled={locked} onClick={() => clearReview()}>
                  取消选段
                </button>
              )}
            </>
          ) : (
            <p>在正文的长文本框中选中文字，点击下方「AI 修订」。未选文字时修订整段。</p>
          )}
          {err && <p role="alert">{err}</p>}
          <DraftAudit
            lines={paragraphs(lines, values, parties)}
            disabled={operationLocked || !!tip}
            layoutLocked={reviewRequired}
            word={() => api.word(item, values, parties)}
            locate={({ index }) => {
              const node = sheet.current?.querySelectorAll<HTMLElement>('.tc-line')[index];
              if (!node) return;
              node.scrollIntoView({ block: 'center' });
              node.classList.add('audit-target');
              setTimeout(() => node.classList.remove('audit-target'), 2400);
            }}
          />
          <details className="rev-history" open={versions.length > 0}>
            <summary>本次版本 · {versions.length}</summary>
            <small>会话最多保留 20 份填写内容（退出后清空）；第 21 次含自动留版会先提供本机另存或取消，不静默淘汰。恢复前自动留版。</small>
            <button disabled={locked} onClick={() => snapshot('手动留版')}>
              保存当前版本
            </button>
            {versions.map((v, k) => (
              <button
                key={k}
                disabled={locked}
                onClick={() => {
                  if (confirm('恢复这份填写内容？当前填写会留版，待审建议将关闭。')) {
                    if (!snapshot('恢复前')) return;
                    apply(v.values, v.parties);
                  }
                }}
              >
                {v.label} · 恢复
              </button>
            ))}
          </details>
          <h3>导出前核对</h3>
          <p>{current?.caseName || '临时起草'}</p>
          <p>案号、法院如有预填，请与原件核对。相同字段分别填写。未填内容保留占位符。</p>
          {required && <p>单位或多人请切换整段身份填写，核对角色及证件信息。</p>}
          {kind === 'preserve' && (
            <p>仅限诉中财产保全。逐项核对金额、财产线索和担保。期限须手工确认，排版时删去不适用的措施。</p>
          )}
          {kind === 'withdraw' && (
            <p>仅用于撤回起诉，不适用于撤回反诉或上诉。部分撤诉须另行明确对象和范围。</p>
          )}
          {(required || batch) && (
            <label>
              <input type="checkbox" checked={ok} disabled={locked || !!limitIssue} onChange={(e) => confirmScope(e.target.checked)} />{' '}
              {kind === 'withdraw'
                ? '已核对委托人撤诉意愿、授权和范围'
                : kind === 'preserve'
                  ? '已核对保全对象、金额、措施与期限'
                  : '已核对本份文书的主体、内容及用途'}
            </label>
          )}
          {batch && (
            <p>
              核对后点击顶部“保留填写并返回本组”。请补齐新增主体，先处理待审建议。仅保留当前模板填写，另行排版的内容不回写。
            </p>
          )}
          <p>仅允许生成内部稿。排版页修改请另行下载。</p>
          <button
            className="selected"
            disabled={outputLocked}
            onClick={() => generate(true)}
          >
            Word 排版
          </button>
          <button disabled={outputLocked} onClick={() => generate(false)}>
            <Download />
            下载内部草稿
          </button>
        </aside>
        </div>
      </DraftingVisibility>
    </>
  );
}
