import JSZip from 'jszip';
import { archiveName } from '../../draftAudit';
import { inspectWord } from './DraftAudit';
import React, { useState, useEffect, useRef } from 'react';
import { api as workbench, templateCenter as api } from '../../api';
import type { Item } from '../../api/templateCenter';
import type { CaseProfile } from '@litigation/shared';
import { batchDoc, compareDocs, generateBatchFiles, isBatchDraftingDirty, share, type BatchDoc } from '../../draftBatch';
import {
  LatestOperationLock,
  RevisionOperationGuard,
  restartRevisionOperation,
  runRevisionOperation,
} from '../../revision';
import { fieldsFor, readDraftInputs } from '../../templateCenter';
import './batch.css';

type Props = {
  library: Item[];
  current: CaseProfile | null;
  close: () => void;
  editor: (doc: BatchDoc, save: (d: BatchDoc) => void) => React.ReactNode;
};
function DownloadDraft({ file }: { file: File }) {
  const [url, set] = useState('');
  useEffect(() => {
    const link = URL.createObjectURL(file);
    set(link);
    return () => URL.revokeObjectURL(link);
  }, [file]);
  return url ? (
    <a href={url} download={file.name}>
      下载 Word 草稿
    </a>
  ) : null;
}
function blanks(doc: BatchDoc) {
  return (
    fieldsFor(doc.lines).filter((f, i) => !doc.parties[f.row] && !doc.values[i].trim()).length +
    Object.values(doc.parties)
      .flat()
      .filter((v) => !v.trim()).length
  );
}
export function BatchWorkspace({ library, current, close, editor }: Props) {
  const [docs, set] = useState<BatchDoc[]>([]),
    [ids, pick] = useState<string[]>([]),
    [query, search] = useState(''),
    [active, edit] = useState(-1),
    [pending, busy] = useState(false),
    [note, notify] = useState(''),
    [files, output] = useState<(File | string)[]>([]);
  const inFlightRef = useRef(new LatestOperationLock());
  const operation = useRef(new RevisionOperationGuard());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    inFlightRef.current.invalidate();
    operation.current = restartRevisionOperation(operation.current);
    busy(false);
    return () => {
      mounted.current = false;
      inFlightRef.current.invalidate();
      operation.current.dispose();
    };
  }, []);
  async function run(fn: () => Promise<unknown>) {
    const token = inFlightRef.current.begin();
    if (token === null) return;
    busy(true);
    try {
      await fn();
    } catch (error) {
      if (mounted.current) notify(error instanceof Error ? error.message : '操作失败，请重试。');
    } finally {
      if (inFlightRef.current.finish(token) && mounted.current) busy(false);
    }
  }
  const batchDirty = isBatchDraftingDirty(docs);
  useEffect(() => {
    if (!batchDirty) return;
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = '';
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [batchDirty]);
  const choices = library.filter((t) => ids.includes(t.id));
  const results = library.filter((t) =>
    query
      .trim()
      .split(/[,，、\s]+/)
      .some((q) => (t.name + t.category + (t.name.includes('撤回起诉') ? '撤诉' : '')).includes(q)),
  );
  function update(next: BatchDoc[]) {
    operation.current.invalidateContent();
    set(next);
    output([]);
    notify('');
  }
  async function start() {
    notify('');
    await run(async () => {
      await runRevisionOperation(
        operation.current,
        async () => {
          const { templates, profile } = await readDraftInputs(choices, current, api.read, workbench.getCase);
          return templates.map(({ item, lines }) => batchDoc(item, lines, profile));
        },
        update,
        () => notify('模板选择已变化，旧读取结果已失效，请重新开始。'),
      );
    });
  }
  function reuse(i: number) {
    const next = share(docs, i);
    const changes = next.flatMap((d, k) =>
      d.values.flatMap((value, j) => {
        if (value === docs[k].values[j]) return [];
        const field = fieldsFor(d.lines)[j];
        return [d.item.name + ' · ' + [field.role, field.label].filter(Boolean).join(' ') + ' → ' + value];
      }),
    );
    if (!changes.length)
      return notify('没有可复用的唯一空白字段。已有填写、金额、重复角色和整段身份会保留。');
    if (
      confirm(
        '确认以下项目属于同一案件、同一角色，并补入空白处？受影响的文书需重新核对。\n' + changes.join('\n'),
      )
    ) {
      update(next);
      notify('已补入 ' + changes.length + ' 项，请核对。');
    }
  }
  const rows = compareDocs(docs);
  const warnings = rows.filter((r) => r.warning).length;
  async function bundle() {
    notify('正在本机检查并打包…');
    await run(() =>
      runRevisionOperation(
        operation.current,
        async () => {
          const zip = new JSZip();
          const notes: string[] = [];
          for (const [i, file] of files.entries()) {
            if (typeof file === 'string') throw Error('存在未生成文书，请先重新生成。');
            const issues = await inspectWord(file);
            const name = archiveName(file.name, i);
            if (issues.length) notes.push(name + '：' + issues.join('、'));
            zip.file(name, file);
          }
          if (notes.length && !confirm('排版提示（请逐份核对）\n' + notes.join('\n') + '\n继续打包内部草稿？'))
            return null;
          return { blob: await zip.generateAsync({ type: 'blob' }), count: files.length };
        },
        (result) => {
          if (!result) {
            notify('已取消打包。');
            return;
          }
          const a = document.createElement('a');
          a.download = '本案内部草稿-' + Date.now() + '.zip';
          a.href = URL.createObjectURL(result.blob);
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 30000);
          notify('已请求下载 ' + result.count + ' 份内部草稿，请核对下载目录。');
        },
        () => notify('文稿或生成结果已变化，旧 ZIP 已取消，请重新打包。'),
      ),
    );
  }
  async function generate() {
    if (
      !confirm(
        '已核对各文书的主体、案号、金额和申请范围？有 ' +
          warnings +
          ' 组差异，空白处将保留占位符。仅生成内部 Word 草稿。',
      )
    )
      return;
    notify('正在逐份生成…');
    await run(() =>
      runRevisionOperation(
        operation.current,
        () => generateBatchFiles(docs, (doc) => api.word(doc.item, doc.values, doc.parties)),
        (out) => {
          output(out);
          notify(
            '成功生成 ' +
              out.filter((f) => typeof f !== 'string').length +
              ' / ' +
              docs.length +
              ' 份。可逐份下载或在全部成功后打包，离开后不保留。',
          );
        },
        () => notify('文稿内容已变化，旧生成结果已失效，请重新生成。'),
      ),
    );
  }
  if (active >= 0)
    return (
      <>
        {editor(docs[active], (d) => {
          update(docs.map((old, i) => (i === active ? d : old)));
          edit(-1);
        })}
      </>
    );
  return (
    <>
      <header>
        <button
          disabled={pending}
          onClick={() => {
            if (!batchDirty || confirm('退出本组后，本次填写和未下载草稿将不再保留。确认返回模板库？')) close();
          }}
        >
          返回模板库
        </button>
        <b>一案多文书</b>
        <small>{current?.caseName || '临时起草 · 仅限同一案件'} · 本次会话</small>
      </header>
      <main className="batch-work">
        <div className="batch-inner">
          {!docs.length ? (
            <>
              <h2>选择本案需要的文书</h2>
              <div className="batch-bar">
                <input
                  aria-label="匹配文书"
                  placeholder="输入用途，如保全、撤诉，可用顿号分隔"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                <button className="selected" disabled={pending || ids.length < 2} onClick={start}>
                  开始填写 · 已选 {ids.length} 份
                </button>
              </div>
              <p>至少勾选两份。仅匹配本机模板库中的名称与分类，独立律师函请从模板库单独起草。</p>
              {choices.length > 0 && <p>已选　{choices.map((t) => t.name).join('　/　')}</p>}
              <div className="batch-grid">
                {results.map((t) => (
                  <label key={t.id}>
                    <input
                      type="checkbox"
                      checked={ids.includes(t.id)}
                      disabled={pending}
                      onChange={(e) =>
                        pick(e.target.checked ? [...ids, t.id] : ids.filter((id) => id !== t.id))
                      }
                    />
                    {t.name}
                    <small>
                      {t.category} · {t.count} 项
                    </small>
                  </label>
                ))}
              </div>
              {!results.length && <p>没有匹配的模板，请换个关键词。</p>}
            </>
          ) : (
            <>
              <div className="batch-bar">
                <h2>本案文稿 · {docs.length} 份</h2>
                <button
                  className="selected"
                  disabled={pending || docs.some((d) => !d.checked)}
                  onClick={generate}
                >
                  生成全部内部草稿
                </button>
                {files.length === docs.length && files.every((f) => typeof f !== 'string') && (
                  <button disabled={pending} onClick={bundle}>
                    检查并打包下载 ZIP
                  </button>
                )}
              </div>
              <p>
                先编辑一份，返回后可将案号、法院全称及同角色姓名或名称补入其他空白处。请逐份编辑并核对。再次编辑会重置本组下载链接。
              </p>
              {docs.map((d, i) => (
                <div className="batch-row" key={d.item.id}>
                  <b>
                    {i + 1}　{d.item.name}
                  </b>
                  <small>
                    {d.checked ? '已核对' : '待核对'} · 空白 {blanks(d)} 项
                  </small>
                  <button disabled={pending} onClick={() => edit(i)}>
                    编辑与核对
                  </button>
                  <button disabled={pending || !d.checked} onClick={() => reuse(i)}>
                    复用到其他文书
                  </button>
                  {typeof files[i] === 'string' ? (
                    <span role="alert">{String(files[i])}</span>
                  ) : (
                    files[i] && <DownloadDraft file={files[i] as File} />
                  )}
                </div>
              ))}
              <h2>跨文书核对 · {warnings} 组差异</h2>
              <p>
                按模板标注的字段对照，金额只比较写法。角色变化仅提示完全相同的主体文字。正文、未标注字段和不同程序中的身份关系请另行核对。
              </p>
              {!rows.length && <p>没有可对照的标注字段，请逐份核对原文。</p>}
              {rows.map((r) => (
                <div key={r.title} className={'batch-check' + (r.warning ? ' attention' : '')}>
                  <b>
                    {r.title}
                    {r.warning ? ' · 请复核' : ''}
                  </b>
                  {r.items.map((e) => (
                    <div key={e.doc + '-' + e.index}>
                      {e.doc + 1}　{docs[e.doc].item.name}　{e.label}　<strong>{e.value || '待填写'}</strong>
                      {e.reuseNote && <small>{e.reuseNote}</small>}
                      {e.conflict && <small>姓名或名称中含“{e.conflict}”栏，保留原文供核对，不跨文书复用。</small>}
                    </div>
                  ))}
                </div>
              ))}
            </>
          )}
          {note && <p role="status">{note}</p>}
        </div>
      </main>
    </>
  );
}
