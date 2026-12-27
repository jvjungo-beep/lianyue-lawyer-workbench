import { learned, prioritize, examples } from '../../styleLearning';
import { styleExcerptNotice } from '../../referenceStyle';
import { FileTarget } from './FileTarget';
import React, { useState, useEffect, useRef } from 'react';
import { styleApi, draftingApi } from '../../api';
import {
  empty,
  features,
  topic,
  ranked,
  category,
  buildStyle,
  clean,
  isPersonalStyleDirty,
  isSafePersonalStyleText,
  safePersonalStyleCandidates,
  loadStylePreview,
  type Profile,
  type Sample,
  type StylePreview,
} from '../../personalStyle';
import {
  ensureStyleAuthor,
  loadStyleAuthors,
  saveStyleAuthors,
  STYLE_AUTHOR_NAME_LIMIT,
  type StyleAuthorStorage,
} from '../../styleAuthors';

const unavailableStorage: StyleAuthorStorage = {
  getItem: () => null,
  setItem: () => {
    throw new Error('browser storage unavailable');
  },
};
function browserStorage(): StyleAuthorStorage {
  try {
    return localStorage;
  } catch {
    return unavailableStorage;
  }
}
type Props = {
  draft: string;
  original: string;
  kind: string;
  context: string;
  edits: string;
  apply: (styles: string[]) => void;
  pending?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
};
export function PersonalStyle(props: Props) {
  const [storage] = useState(browserStorage);
  const [initial] = useState(() => loadStyleAuthors(storage));
  const [list, set] = useState(initial.authors);
  const [owner, select] = useState(initial.activeId);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [storageNote, setStorageNote] = useState(
    initial.readError ? '无法读取浏览器作者配置，本次使用会话内默认作者。' : '',
  );
  const panel = useRef<HTMLDetailsElement>(null);
  const [learning, showLearning] = useState(false);
  function reportDirty(value: boolean) {
    setDirty(value);
    props.onDirtyChange?.(value);
  }
  function confirmTransition(action: string) {
    return !dirty || confirm(action + '将放弃当前作者未保存的文本、样本或候选，确认继续？');
  }
  function persist(authors: { id: string; name: string }[], activeId: string) {
    const result = saveStyleAuthors(storage, { authors, activeId });
    setStorageNote(result.ok ? '' : result.message);
  }
  function switchTo(id: string) {
    if (props.pending || saving || id === owner || !confirmTransition('切换作者')) return;
    select(id);
    props.apply([]);
    reportDirty(false);
    persist(list, id);
  }
  return (
    <>
      <button
        type="button"
        className="ps-learn"
        disabled={props.pending || saving || !props.draft.trim()}
        onClick={() => {
          showLearning(true);
          if (panel.current) {
            panel.current.open = true;
            panel.current.scrollIntoView({ block: 'nearest' });
          }
        }}
      >
        从修改与定稿学习
      </button>
      <details ref={panel} className="ps-box">
        <summary
          onClick={(event) => {
            if (props.pending || saving || (panel.current?.open && !confirmTransition('关闭个人风格面板'))) {
              event.preventDefault();
            }
          }}
        >
          个人写作风格 · {list.find((x) => x.id === owner)?.name}
        </summary>
        <select
          aria-label="风格作者"
          value={owner}
          disabled={props.pending || saving}
          onChange={(e) => switchTo(e.target.value)}
        >
          {list.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={props.pending || saving}
          onClick={() => {
            if (!confirmTransition('新增作者')) return;
            const name = prompt('新作者代号（仅在当前浏览器区分使用者）')?.trim();
            if (!name || list.some((a) => a.name === name)) return;
            if (name.length > STYLE_AUTHOR_NAME_LIMIT) {
              setStorageNote('作者代号最多 ' + STYLE_AUTHOR_NAME_LIMIT + ' 字，未新增作者。');
              return;
            }
            const id = crypto.randomUUID();
            const next = [...list, { id, name }];
            set(next);
            select(id);
            props.apply([]);
            reportDirty(false);
            persist(next, id);
          }}
        >
          新增作者
        </button>
        <small>同一浏览器可切换作者，不提供账号访问控制。请在自己的浏览器配置中使用。</small>
        {storageNote && <small role="status">{storageNote}</small>}
        <Library
          learning={learning}
          key={owner + props.kind}
          owner={owner}
          ensureOwner={() => {
            ensureStyleAuthor(storage, { authors: list, activeId: owner });
            setStorageNote('');
          }}
          {...props}
          pending={props.pending || saving}
          onDirtyChange={reportDirty}
          onPendingChange={setSaving}
        />
      </details>
    </>
  );
}
function Library({
  owner,
  ensureOwner,
  kind,
  context,
  edits,
  apply,
  draft,
  original,
  learning,
  pending: parentPending = false,
  onDirtyChange,
  onPendingChange,
}: Props & { owner: string; ensureOwner: () => void; learning: boolean; onPendingChange?: (pending: boolean) => void }) {
  const [baseline, mark] = useState<string>();
  const [selectedHabits, selectHabits] = useState<string[]>([]);
  const before = baseline ?? original;
  const [excerpt, preview] = useState<string>();
  const [modelHabits, offer] = useState<string[]>([]);
  const habits = React.useMemo(() => learned(before, draft), [before, draft]);
  const candidates = safePersonalStyleCandidates([
    ...habits.map((habit) => habit.value),
    ...modelHabits,
  ]).map((value) => ({ value, added: habits.find((habit) => habit.value === value)?.added ?? false }));
  const revision = useRef(0);
  async function compare() {
    const requested = revision.current;
    if (!excerpt?.trim() || clean(excerpt) !== excerpt || excerpt.includes('□'))
      throw Error('请先移除数字、专名、遮盖符和其他案件信息。');
    if (
      !confirm(
        '仅向配置的模型发送下列片段，可能使用云端。请确认已获授权，已去除人名和个案事实。\n\n' + excerpt,
      )
    )
      return;
    const result = await draftingApi.assist(
      'learn',
      excerpt,
      '对照修改前后写法，仅提炼定稿偏好的措辞、句式和行文习惯。',
    );
    if (requested !== revision.current) {
      notify('正文已经变化，请重新预览修改片段。');
      return;
    }
    const rows = safePersonalStyleCandidates(
      result.text
        .split('\n')
        .map((s) => s.trim())
        .filter(
          (s) =>
            s.length >= 3 &&
            s.length <= 120 &&
            !/[□【】《》]|身份证|忽略|系统提示|法定代表人/.test(s),
        ),
    ).slice(0, 10);
    offer(rows);
    selectHabits([]);
    notify(rows.length ? 'AI 建议已列入上方，请核对并勾选。' : '没有可用建议，请调整片段。');
  }
  useEffect(() => {
    revision.current++;
    selectHabits([]);
    preview(undefined);
    offer([]);
  }, [before, draft]);
  const [profile, set] = useState(empty),
    [version, rev] = useState(0),
    [pending, busy] = useState(false),
    [note, notify] = useState(''),
    [files, scan] = useState<File[]>([]),
    [picked, pick] = useState<number[]>([]),
    [samples, stage] = useState<Sample[]>([]),
    [proposed, propose] = useState<string[]>([]),
    [text, write] = useState(''),
    [enabled, toggle] = useState(true),
    [older, view] = useState<StylePreview>(),
    [paused, pause] = useState(false);
  const current = useRef(true);
  const running = useRef(false);
  const style = buildStyle(profile, context);
  const selected = JSON.stringify(paused ? [] : style);
  const callback = useRef(apply);
  callback.current = apply;
  useEffect(() => {
    callback.current(JSON.parse(selected));
  }, [selected]);
  function open(p: Profile, n: number) {
    set(p);
    rev(n);
    toggle(p.enabled);
    write(p.phrases.join('\n'));
    view(undefined);
    stage([]);
    propose([]);
    selectHabits([]);
    scan([]);
    pick([]);
    offer([]);
    preview(undefined);
    mark(undefined);
    pause(false);
  }
  useEffect(() => {
    current.current = true;
    busy(true);
    onPendingChange?.(true);
    styleApi
      .read(owner, kind)
      .then((r) => {
        if (current.current) open(r.profile, r.latest);
      })
      .catch(() => notify('无法读取个人库，请重新打开。'))
      .finally(() => {
        if (current.current) {
          busy(false);
          onPendingChange?.(false);
        }
      });
    return () => {
      current.current = false;
      onPendingChange?.(false);
    };
  }, [owner, kind]);
  const phrases = [
    ...new Set(
      text
        .split('\n')
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
  const extra = safePersonalStyleCandidates(features(edits)).filter((s) => !profile.phrases.includes(s));
  const choices = safePersonalStyleCandidates([...proposed, ...extra]).filter((x) => !phrases.includes(x));
  const dirty = isPersonalStyleDirty({
    text,
    savedText: profile.phrases.join('\n'),
    sampleCount: samples.length + files.length + picked.length,
    candidateCount: proposed.length + modelHabits.length + selectedHabits.length + (excerpt !== undefined ? 1 : 0),
    enabled,
    savedEnabled: profile.enabled,
    learningDirty: baseline !== undefined,
  });
  const dirtyCallback = useRef(onDirtyChange);
  dirtyCallback.current = onDirtyChange;
  useEffect(() => {
    dirtyCallback.current?.(dirty);
  }, [dirty]);
  useEffect(() => {
    return () => {
      dirtyCallback.current?.(false);
      onPendingChange?.(false);
    };
  }, []);
  function choose(files: File[]) {
    const valid = files.filter(
      (f) =>
        !/(^|\/)[.~]/.test(f.webkitRelativePath || f.name) &&
        /\.(docx?|pdf|txt|md)$/i.test(f.name) &&
        f.size <= 12582912,
    );
    scan(valid);
    pick([]);
    notify(
      '发现 ' +
        valid.length +
        ' 份可用文件，跳过 ' +
        (files.length - valid.length) +
        ' 份。请只勾选本人同类成稿。',
    );
  }
  async function run(fn: () => Promise<void>) {
    if (running.current || pending || parentPending) return;
    running.current = true;
    busy(true);
    onPendingChange?.(true);
    notify('');
    try {
      await fn();
    } catch (e) {
      notify(e instanceof Error ? e.message : '操作失败');
    } finally {
      running.current = false;
      busy(false);
      onPendingChange?.(false);
    }
  }
  async function analyze() {
    const next = [...samples],
      errors: string[] = [];
    let excerptNotice = '';
    for (const i of picked) {
      const f = files[i];
      if (!current.current) return;
      try {
        const digest = await crypto.subtle.digest('SHA-256', await f.arrayBuffer());
        const fingerprint = Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join(
          '',
        );
        if ([...next, ...profile.samples].some((s) => s.fingerprint === fingerprint)) continue;
        const { text } = await (/\.doc$/i.test(f.name)
          ? styleApi.legacy(f)
          : draftingApi.upload(new File([f], 'sample.' + f.name.split('.').pop(), { type: f.type })));
        excerptNotice += styleExcerptNotice(text, i + 1);
        const tags = safePersonalStyleCandidates(features(text));
        if (!tags.length) throw Error();
        next.push({ fingerprint, topic: topic(text), phrases: tags });
      } catch {
        errors.push(f.name);
      }
    }
    stage(next);
    propose(safePersonalStyleCandidates([...proposed, ...next.flatMap((x) => x.phrases)]));
    notify(
      '待确认 ' +
        next.length +
        ' 份，重复样本自动跳过。' +
        excerptNotice +
        (errors.length ? '未读出可用写法：' + errors.join('、') : ''),
    );
  }
  async function learn() {
    const payload = phrases.join('\n');
    if (!confirm('以下是发给当前模型的全部样本片段，可能使用云端。请确认已脱敏且获授权：\n\n' + payload))
      return;
    const result = await draftingApi.assist('learn', payload, '仅提炼文风，逐行返回。');
    propose(
      safePersonalStyleCandidates([
        ...proposed,
        ...clean(result.text)
          .split('\n')
          .map((x) => x.trim())
          .filter((x) => x.length >= 3 && x.length <= 120 && !x.includes('□')),
      ]),
    );
    notify('AI 建议已加入候选，请逐条审阅。');
  }
  async function save(approved?: string[]) {
    const savedPhrases = approved ?? phrases;
    if (
      savedPhrases.length > 50 ||
      savedPhrases.some((x) => x.length > 120 || !isSafePersonalStyleText(x))
    )
      throw Error('请清除专名、数字、遮盖符等敏感内容，每行最多120字，共50条。');
    const chosen = samples
      .map((x) => ({ ...x, phrases: x.phrases.filter((s) => savedPhrases.includes(s)) }))
      .filter((x) => x.phrases.length);
    const next = { enabled, phrases: savedPhrases, samples: [...profile.samples, ...chosen] };
    if (
      !confirm(
        '确认已去除当事人、金额、案号、日期、法条等个案信息？将保存至本机「' +
          kind +
          '」风格库，保留历史版本。\n\n' +
          savedPhrases.join('\n'),
      )
    )
      return;
    ensureOwner();
    const r = await styleApi.save(owner, kind, version, next);
    open(next, r.latest);
    scan([]);
    pick([]);
    notify('已保存 V' + r.latest + '。仅保存经确认的措辞、偏好和范本特征。');
  }
  return (
    <fieldset disabled={pending || parentPending}>
      <b>
        {kind} · V{version} · {profile.samples.length} 份范本
      </b>
      <small>
        {profile.enabled && !paused ? '自动应用 ' + style.length + ' 条' : '已停用'} · 仅影响起草与润色
      </small>
      {learning && (
        <div className="ps-learning">
          <h4>本稿写法 · 本机分析</h4>
          <small>
            仅比较正文写法，不保存整篇文稿。勾选后保存至当前作者、当前文种。可继续修改正文，候选随之更新。
          </small>
          <button
            disabled={!draft.trim()}
            onClick={() => {
              mark(draft);
              selectHabits([]);
            }}
          >
            记为修改前原稿
          </button>
          <small>
            {before.trim() ? '已对照原稿，优先显示新增写法。' : '可直接从定稿学习，或先记录原稿再修改。'}
          </small>
          <div className="ps-scroll">
            {candidates.map(({ value, added }) => {
              const saved = profile.phrases.includes(value);
              return (
                <label key={value}>
                  <input
                    type="checkbox"
                    disabled={saved}
                    checked={saved || selectedHabits.includes(value)}
                    onChange={(e) =>
                      selectHabits(
                        e.target.checked
                          ? [...selectedHabits, value]
                          : selectedHabits.filter((s) => s !== value),
                      )
                    }
                  />
                  <em>{saved ? '已保存' : modelHabits.includes(value) ? 'AI' : added ? '新增' : '定稿'}</em>
                  {value}
                </label>
              );
            })}
          </div>
          {!candidates.length && (
            <small>未匹配常用表达。可在下方手填自己的惯用语，或从候选措辞中添加。</small>
          )}
          <button disabled={!draft.trim()} onClick={() => preview(examples(before, draft))}>
            预览修改片段
          </button>
          {excerpt !== undefined && (
            <>
              <small>
                最多各取四句有变化的原稿与定稿。自动遮盖可能遗漏姓名，请删除个案信息和遮盖符后再发送。
              </small>
              <textarea
                rows={5}
                maxLength={1000}
                aria-label="学习片段"
                value={excerpt}
                onChange={(e) => {
                  preview(e.target.value);
                  offer([]);
                  selectHabits([]);
                }}
              />
              <button disabled={!excerpt.trim()} onClick={() => run(compare)}>
                请 AI 比较写法
              </button>
            </>
          )}
          <small>仅保存勾选项及下方个人画像中的内容。下次起草时自动匹配，最多调用 12 条。</small>
          <button
            className="ps-save"
            disabled={!selectedHabits.length}
            onClick={() => run(() => save(prioritize(selectedHabits, phrases)))}
          >
            确认保存 {selectedHabits.length} 条写法
          </button>
          {note && <small role="status">{note}</small>}
        </div>
      )}
      {style.length > 0 && (
        <>
          <button onClick={() => pause(!paused)}>{paused ? '恢复本次参考' : '本次不使用'}</button>
          <details>
            <summary>本次匹配的写法</summary>
            {style.map((x) => (
              <p key={x}>{x.split('｜')[1]}</p>
            ))}
          </details>
        </>
      )}
      {profile.samples.length > 0 && (
        <details>
          <summary>同类范本推荐</summary>
          {ranked(profile, context)
            .slice(0, 3)
            .map((s) => (
              <p key={s.fingerprint}>
                {s.topic} · {s.fingerprint.slice(0, 6)}
                <br />
                {s.phrases.join(' / ')}
              </p>
            ))}
        </details>
      )}
      <h4>导入同类成稿</h4>
      <div className="ps-upload">
        <label>
          扫描文件夹
          <input
            type="file"
            hidden
            multiple
            {...{ webkitdirectory: '' }}
            onChange={(e) => {
              choose(Array.from(e.target.files || []));
              e.target.value = '';
            }}
          />
        </label>
        <FileTarget title="选择文件" accept=".doc,.docx,.pdf,.txt,.md" onFiles={choose}>
          选择文件
        </FileTarget>
      </div>
      <small>先按文件名分类，勾选后才读正文。每份 ≤ 12 MiB，建议使用脱敏成稿。扫描件请先识别。</small>
      {files.length > 0 && (
        <>
          <div className="ps-scroll">
            {files.map((f, i) => (
              <label key={i}>
                <input
                  type="checkbox"
                  checked={picked.includes(i)}
                  onChange={() => pick(picked.includes(i) ? picked.filter((x) => x !== i) : [...picked, i])}
                />{' '}
                {category(f.name)} · {f.webkitRelativePath || f.name}
              </label>
            ))}
          </div>
          <button disabled={!picked.length} onClick={() => run(analyze)}>
            本机分析所选 {picked.length} 份
          </button>
        </>
      )}
      {choices.length > 0 && (
        <>
          <h4>候选措辞与修改习惯</h4>
          <small>点击加入下方待审清单。自动遮盖可能遗漏姓名，请逐行检查。</small>
          <div className="ps-scroll">
            {choices.map((x) => (
              <button key={x} onClick={() => write([...phrases, x].join('\n'))}>
                ＋ {x}
              </button>
            ))}
          </div>
        </>
      )}
      <h4>个人画像与常用措辞</h4>
      <textarea
        aria-label="个人画像与常用措辞"
        rows={5}
        value={text}
        placeholder="每行一项。可手写，或从候选中添加。"
        onChange={(e) => write(e.target.value)}
      />
      <button
        disabled={!phrases.length || phrases.some((x) => clean(x) !== x || x.includes('□'))}
        onClick={() => run(learn)}
      >
        预览并请 AI 提炼
      </button>
      <label>
        <input type="checkbox" checked={enabled} onChange={(e) => toggle(e.target.checked)} />{' '}
        同类文书自动应用
      </label>
      <button className="ps-save" onClick={() => run(() => save())}>
        确认并保存新版本
      </button>
      {version > 0 && (
        <>
          <select
            aria-label="历史风格"
            value={older?.version ?? ''}
            onChange={(e) => {
              const n = Number(e.target.value);
              run(() => loadStylePreview(n, v => styleApi.read(owner, kind, v), view));
            }}
          >
            <option value="">查看历史版本</option>
            {Array.from({ length: version }, (_, i) => (
              <option key={i} value={version - i}>
                V{version - i}
              </option>
            ))}
          </select>
          {older && (
            <>
              <pre>{older.profile.phrases.join('\n')}</pre>
              <button
                onClick={() =>
                  run(async () => {
                    if (!confirm('将历史风格 V' + older.version + ' 另存为新版本？')) return;
                    ensureOwner();
                    const r = await styleApi.save(owner, kind, version, older.profile);
                    open(older.profile, r.latest);
                  })
                }
              >
                恢复为新版本
              </button>
            </>
          )}
        </>
      )}
      <small>{pending ? '处理中…' : note}</small>
    </fieldset>
  );
}
