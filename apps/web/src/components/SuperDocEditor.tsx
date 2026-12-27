import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Save } from 'lucide-react';
import { SuperDoc } from 'superdoc';
import type { CaseDocument } from '@litigation/shared';
import { ApiError, api } from '../api';
import { useRetainerEditRecovery } from './useRetainerEditRecovery';
import 'superdoc/style.css';
import './SuperDocEditor.css';

interface SuperDocEditorProps {
  doc: CaseDocument;
  onSaved: (doc: CaseDocument) => void;
  onBackgroundSave?: (refresh: (current: CaseDocument) => CaseDocument) => void;
  onNotify: (message: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export const SuperDocEditor: React.FC<SuperDocEditorProps> = ({ doc, onSaved, onNotify, onDirtyChange, onBackgroundSave }) => {
  const recovery = useRetainerEditRecovery(doc, onBackgroundSave);
  const hostRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<SuperDoc | null>(null);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [reloadSeq, setReloadSeq] = useState(0);
  const sourceShaRef = useRef('');
  const editVersionRef = useRef(0);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => () => {
    onDirtyChange?.(false);
  }, [onDirtyChange]);

  useEffect(() => {
    if (!dirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [dirty]);

  useEffect(() => {
    if (!hostRef.current || !toolbarRef.current) return;
    let cancelled = false;
    setReady(false);
    setDirty(false);
    setError('');
    setConflict(false);
    editVersionRef.current = 0;
    const controller = new AbortController();
    sourceShaRef.current = '';
    void api.loadSuperDocFile(doc.id, doc.fileName, controller.signal).then(({ file, sourceSha }) => {
      if (cancelled || !hostRef.current || !toolbarRef.current) return;
      sourceShaRef.current = sourceSha;
      instanceRef.current = new SuperDoc({
        selector: hostRef.current,
        document: file,
        title: doc.fileName,
        documentMode: 'editing',
        role: 'editor',
        user: { id: 'local-lawyer', name: '承办律师', email: null },
        contained: true,
        disablePiniaDevtools: true,
        telemetry: { enabled: false },
        fonts: {
          map: { '仿宋': 'STFangsong', 'FangSong': 'STFangsong' }
        },
        ui: {
          toolbar: {
            container: toolbarRef.current,
            responsiveTo: 'container',
            fontOptions: [
              { label: '仿宋', value: '仿宋', previewFamily: 'STFangsong, FangSong, 仿宋, serif' },
              { label: 'Arial', value: 'Arial' },
              { label: 'Courier New', value: 'Courier New' },
              { label: 'PingFang SC', value: 'PingFang SC' },
              { label: 'Times New Roman', value: 'Times New Roman' }
            ],
            items: {
              left: ['font-family', 'font-size', 'bold', 'italic', 'underline', 'text-align', 'line-height', 'bullet-list', 'numbered-list', 'undo', 'redo', 'table', 'clear-formatting'],
              right: ['zoom']
            },
            strings: {
              undo: '撤销', redo: '重做', 'font-family': '字体', 'font-size': '字号', bold: '加粗', italic: '斜体', underline: '下划线',
              'text-align': '对齐方式', 'line-height': '行距', 'bullet-list': '项目符号', 'numbered-list': '编号', table: '表格',
              'clear-formatting': '清除格式', zoom: '缩放'
            }
          },
          comments: false,
          ruler: true
        },
        onReady: ({ superdoc }) => {
          if (cancelled) return;
          instanceRef.current = superdoc;
          superdoc.setZoom(70);
          setReady(true);
        },
        onEditorUpdate: () => {
          editVersionRef.current += 1;
          if (!cancelled) setDirty(true);
        },
        onContentError: () => {
          if (!cancelled) setError('文档读取失败，请改用右侧预览或 WPS／Word 打开');
        }
      });
    }).catch((error: unknown) => {
      if (!cancelled) setError(error instanceof Error ? error.message : String(error));
    });
    return () => {
      cancelled = true;
      controller.abort();
      instanceRef.current?.destroy();
      instanceRef.current = null;
    };
  }, [doc.id, doc.fileName, reloadSeq]);

  const handleSave = async () => {
    const instance = instanceRef.current;
    const expectedSha = sourceShaRef.current;
    if (!instance || !ready || saving || recovery.blocked || !expectedSha) return;
    setSaving(true);
    setError('');
    setConflict(false);
    const saveVersion = editVersionRef.current;
    try {
      const blob = await instance.export({ triggerDownload: false, exportedName: doc.fileName.replace(/\.docx$/i, '') });
      const result = await api.saveSuperDocFile(doc.id, blob, expectedSha);
      sourceShaRef.current = result.document.sha256;
      onSaved(result.document);
      if (editVersionRef.current === saveVersion) {
        setDirty(false);
      }
      onNotify('格式微调已保存，原件已自动备份，预览与索引已同步');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (recovery.offer(err, result => {
        sourceShaRef.current = result.document.sha256;
        if (editVersionRef.current === saveVersion) setDirty(false);
        setError('');
        onSaved(result.document);
        onNotify('磁盘编辑稿已重新登记，后续编辑仍需另行保存。');
      })) {
        setError(message);
        onNotify(message);
        return;
      }
      const isConflict = (err instanceof ApiError && err.status === 409) || message.includes('修改') || message.includes('409');
      if (isConflict) {
        setConflict(true);
        setError(`保存冲突：${message}。未覆盖原件，请重新加载文档。`);
      } else {
        setError(message);
      }
      onNotify(`轻量编辑保存失败：${message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="superdoc-editor-shell flex h-full min-h-0 flex-col bg-white">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#e5e7eb] bg-white px-3 py-2 text-xs">
        <div className="min-w-0">
          <div className="truncate font-medium text-[#17243a]" title={doc.fileName}>{doc.fileName}</div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-500">
            <span className={`h-1.5 w-1.5 rounded-full ${dirty ? 'bg-amber-500' : 'bg-emerald-500'}`} />
            {recovery.blocked ? '登记待核对' : dirty ? '有未保存修改' : '轻量格式微调 · 复杂排版请用 WPS／Word'}
          </div>
        </div>
        <button
          type="button"
          aria-label="保存轻量编辑"
          disabled={!ready || saving || recovery.blocked || !dirty}
          onClick={() => void handleSave()}
          className="word-save-button flex shrink-0 items-center gap-1.5 rounded px-3 py-1.5 cursor-pointer disabled:cursor-default"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          {saving ? '正在保存…' : '保存修改'}
        </button>
      </div>
      {error && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          <span>{error}</span>
          {conflict && (
            <button
              type="button"
              onClick={() => setReloadSeq((n) => n + 1)}
              className="shrink-0 rounded border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-800 hover:bg-rose-100 cursor-pointer"
            >
              重新加载文档
            </button>
          )}
        </div>
      )}
      {recovery.control}
      <div ref={toolbarRef} className="word-editor-toolbar shrink-0 border-b border-[#e5e7eb]" />
      <div className="relative min-h-0 flex-1 bg-[#f6f7f9]">
        <div ref={hostRef} className="h-full min-h-0 w-full" />
        {!ready && !error && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 bg-[#f6f7f9] text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" />正在加载轻量 Word 编辑器…
          </div>
        )}
      </div>
    </div>
  );
};

export default SuperDocEditor;
