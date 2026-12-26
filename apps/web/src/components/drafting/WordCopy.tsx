import React, { useEffect, useRef, useState } from 'react';
import { SuperDoc } from 'superdoc';
import JSZip from 'jszip';
import { checkDraftMark } from '../../drafting';
import { checkRuleMark } from '../../lendingRuleVersions';
import 'superdoc/style.css';
import '../SuperDocEditor.css';

export default function WordCopy({ file, close, onTrialCopy }: {
  file: File; close: () => void; onTrialCopy?: (copy: File) => void;
}) {
  const host = useRef<HTMLDivElement>(null),
    bar = useRef<HTMLDivElement>(null),
    editor = useRef<SuperDoc | null>(null);
  const [ready, setReady] = useState(false),
    [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const edits = useRef(0);
  useEffect(() => {
    let live = true;
    try {
      const instance = new SuperDoc({
        selector: host.current!,
        document: file,
        title: file.name,
        documentMode: 'editing',
        role: 'editor',
        contained: true,
        disablePiniaDevtools: true,
        telemetry: { enabled: false },
        ui: { comments: false, toolbar: { container: bar.current! } },
        onReady: ({ superdoc }) => {
          if (live) {
            editor.current = superdoc;
            superdoc.setZoom(90);
            setReady(true);
          }
        },
        onEditorUpdate: () => {
          if (live && editor.current) {
            edits.current++;
            setDirty(true);
          }
        },
        onContentError: () => {
          if (live) setError('无法读取模板，可返回直接导出内部 Word。');
        },
      });
      return () => {
        live = false;
        instance.destroy();
        editor.current = null;
      };
    } catch {
      setError('无法打开 Word 编辑器，请返回草稿。');
    }
  }, [file]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  async function download() {
    if (!editor.current || busy) return;
    setBusy(true);
    setError('');
    const revision = edits.current;
    try {
      const blob = await editor.current.export({ triggerDownload: false, exportedName: file.name.slice(0,-5) });
      const zip = await JSZip.loadAsync(blob);
      const xml = await zip.file('word/document.xml')!.async('string');
      if (onTrialCopy) checkRuleMark(xml);
      else checkDraftMark(xml);
      const a = document.createElement('a');
      const name = onTrialCopy ? '虚拟测试-禁止提交-民间借贷-人工排版-' + crypto.randomUUID() + '.docx'
        : file.name.slice(0,-5)+'-排版-' + Date.now() + '.docx';
      const copy = new File([blob], name, { type: file.type });
      a.href = URL.createObjectURL(copy);
      a.download = name;
      a.click();
      onTrialCopy?.(copy);
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      if (revision === edits.current) setDirty(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : '排版稿下载失败');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="superdoc-editor-shell fixed inset-0 z-[9500] flex flex-col bg-white">
      <div className="flex items-center gap-4 border-b p-3 text-sm">
        <button
          className="cursor-pointer"
          disabled={busy}
          onClick={() => {
            if (!dirty || confirm('排版副本尚未下载，返回后将不保留此处的修改。确定返回？')) close();
          }}
        >
          ← 返回起草
        </button>
        <strong>Word 排版副本</strong>
        <span className="text-slate-500">{onTrialCopy
          ? '虚拟测试，禁止提交。人工排版另存为未复核副本，原稿不变。'
          : '此处修改只保留在下载的副本中，原草稿不变。'}</span>
        <button
          className="ml-auto rounded-md bg-[#941f3c] px-4 py-2 text-white disabled:opacity-50 cursor-pointer"
          disabled={!ready || busy}
          onClick={download}
        >
          下载排版稿
        </button>
      </div>
      {error && (
        <p role="alert" className="p-3 text-rose-800">
          {error}
        </p>
      )}
      <div className="word-editor-toolbar shrink-0" ref={bar} />
      <div className="flex-1 min-h-0 overflow-auto" ref={host} />
    </div>
  );
}
