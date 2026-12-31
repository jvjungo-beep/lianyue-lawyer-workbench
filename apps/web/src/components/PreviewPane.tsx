import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileText,
  Loader2,
  RefreshCw,
  RotateCw,
  Save,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { CaseDocument, DocumentPage } from '@litigation/shared';
import { api } from '../api';
import { isInvalidDocxBlobError, normalizeDocxNestedPageBreakRuns, readBlobPrefix, bytesToHex, validateDocxPreviewBlob } from '../docxPreview';
import { PdfContinuousViewer } from './PdfContinuousViewer';
import { useProtectedDraft } from '../useProtectedDraft';
import { draftSubjectKey } from '../privateDrafts';
import { leaveGuard, protectDirtyPreview } from '../leaveGuard';

const SuperDocEditor = React.lazy(() => import('./SuperDocEditor'));

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

// Scanned PDFs often store the black text layer as 1-bit CCITTFax/JBIG2 image
// masks. pdfjs decodes those through wasm; without this URL the decoder fails
// to initialize, every text mask is silently skipped and only the colour stamp
// layer is drawn — i.e. "all the text disappeared".
const PDF_WASM_URL = '/pdfjs/wasm/';

interface PreviewPaneProps {
  doc: CaseDocument | null;
  targetPage: number;
  highlightToken: number;
  externalModifiedNotice: boolean;
  onPageChange: (page: number) => void;
  onReparseDone: (doc: CaseDocument) => void;
  onNotify: (msg: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  widthPx?: number;
  onClose?: () => void;
}

export const PreviewPane: React.FC<PreviewPaneProps> = ({
  doc,
  targetPage,
  highlightToken,
  externalModifiedNotice,
  onPageChange,
  onReparseDone,
  onNotify,
  onDirtyChange,
  widthPx,
  onClose
}) => {
  const [viewMode, setViewMode] = useState<'native' | 'word' | 'office'>('native');
  const [openAction, setOpenAction] = useState<'preview' | 'editor' | 'office' | 'local' | 'folder'>('preview');
  const [wordDraft, setWordDraft] = useState('');
  const wordDraftRef = useRef(wordDraft);
  wordDraftRef.current = wordDraft;
  const [loadedWordDraft, setLoadedWordDraft] = useState('');
  const [officeDirty, setOfficeDirty] = useState(false);
  const [sourceSha, setSourceSha] = useState('');
  const [wordNotice, setWordNotice] = useState('');
  const [loadingWord, setLoadingWord] = useState(false);
  const [savingWord, setSavingWord] = useState(false);
  const [pages, setPages] = useState<DocumentPage[]>([]);
  const [loadingPages, setLoadingPages] = useState(false);
  const [reparsing, setReparsing] = useState(false);
  const [zoom, setZoom] = useState(1.1);
  const [rotation, setRotation] = useState(0);
  const [pdfPageTotal, setPdfPageTotal] = useState<number>(1);
  const [pdfRenderVersion, setPdfRenderVersion] = useState<number>(0);
  const [docxRenderVersion, setDocxRenderVersion] = useState<number>(0);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [docxLocatorNotice, setDocxLocatorNotice] = useState('');
  const [docxRendering, setDocxRendering] = useState(false);
  const [pdfRendering, setPdfRendering] = useState(false);
  const [flashActive, setFlashActive] = useState(false);

  const docxContainerRef = useRef<HTMLDivElement>(null);
  const previewBodyRef = useRef<HTMLDivElement>(null);
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const activeDocIdRef = useRef<string | null>(doc?.id ?? null);
  activeDocIdRef.current = doc?.id ?? null;
  const editRevisionRef = useRef(0);
  const editorId = useRef(crypto.randomUUID()).current;
  const [readback, setReadback] = useState<string | null>(null);
  const [verifySave, setVerifySave] = useState(false);
  const savingRef = useRef(false);
  const carry = useRef<{ sha: string; text: string } | null>(null);
  const mode = ['.md', '.txt'].includes(doc?.ext.toLowerCase() || '') ? 'text' : 'word-text';
  const textDraft = useProtectedDraft({
    kind: 'document-text', subjectKey: draftSubjectKey({ caseId: doc?.caseId, docId: doc?.id, mode, sourceSha }),
    editorId, initialPayload: {}, enabled: Boolean(doc && sourceSha && viewMode === 'word')
  });
  useEffect(() => {
    if (!textDraft.loaded || textDraft.state.localRevision || viewMode !== 'word') return;
    if (carry.current?.sha === sourceSha) {
      textDraft.update({ text: carry.current.text });
      carry.current = null;
    } else if (typeof textDraft.payload.text === 'string' && textDraft.payload.text !== loadedWordDraft) {
      setWordDraft(textDraft.payload.text);
      setWordNotice('已恢复本机草稿，原件未改。请核对后保存。');
      editRevisionRef.current += 1;
    }
  }, [textDraft.loaded, textDraft.payload, viewMode, sourceSha]);

  const isEditorDirty = (viewMode === 'word' && wordDraft !== loadedWordDraft) || (viewMode === 'office' && officeDirty);

  useEffect(() => {
    onDirtyChange?.(isEditorDirty);
  }, [isEditorDirty, onDirtyChange]);

  useEffect(() => () => {
    onDirtyChange?.(false);
  }, [onDirtyChange]);

  const ext = (doc?.ext || '').toLowerCase();
  const isDocx = ['.docx', '.doc', '.wps', '.rtf'].includes(ext);
  const wordEditBlocked = Boolean(doc && isDocx && doc.parseStatus === 'failed');
  const isText = ['.md', '.txt'].includes(ext);
  const isPdf = ext === '.pdf';
  const isImage = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);

  useEffect(() => {
    if (!wordEditBlocked || viewMode === 'native') return;
    setOfficeDirty(false);
    setViewMode('native');
    setOpenAction('preview');
  }, [wordEditBlocked, viewMode]);

  // Trigger brief flash highlight when user clicks a citation badge
  useEffect(() => {
    if (!highlightToken) return;
    setFlashActive(true);
    const t = setTimeout(() => setFlashActive(false), 2200);
    return () => clearTimeout(t);
  }, [highlightToken]);

  // Fetch indexed/OCR pages whenever doc changes
  useEffect(() => {
    if (!doc) {
      setPages([]);
      return;
    }
    let cancelled = false;
    setLoadingPages(true);
    setRenderError(null);
    setRotation(0);
    api
      .getDocumentPages(doc.id)
      .then((res) => {
        if (cancelled) return;
        setPages(res.pages);
      })
      .catch((err) => {
        if (!cancelled) setRenderError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingPages(false);
      });
    return () => {
      cancelled = true;
    };
  }, [doc?.id, doc?.updatedAt]);

  useEffect(() => {
    setViewMode('native');
    setOpenAction('preview');
    setWordDraft('');
    setLoadedWordDraft('');
    setOfficeDirty(false);
    setSourceSha('');
    setWordNotice('');
    setDocxLocatorNotice('');
  }, [doc?.id]);

  useEffect(() => {
    if (!doc || (!isDocx && !isText) || viewMode !== 'word') return;
    let cancelled = false;
    setLoadingWord(true);
    setVerifySave(false);
    setReadback(null);
    setSourceSha('');
    setRenderError(null);
    const request = isText ? api.getTextContent(doc.id) : api.getWordContent(doc.id);
    request
      .then((result) => {
        if (cancelled) return;
        setWordDraft(result.text);
        setLoadedWordDraft(result.text);
        setSourceSha(result.sourceSha);
        setWordNotice(result.formatNotice);
      })
      .catch((err) => {
        if (!cancelled) setRenderError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingWord(false);
      });
    return () => { cancelled = true; };
  }, [doc?.id, isDocx, isText, viewMode]);

  // Render DOCX with lazy docx-preview, ZIP validation and nested-run normalization.
  // Render into an effect-owned child so cleanup can never wipe React-managed nodes
  // when the preview branch switches to the text editor.
  useEffect(() => {
    if (!doc || !isDocx || viewMode !== 'native') {
      setDocxRendering(false);
      return;
    }
    if (doc.parseStatus === 'failed') {
      // 已知解析失败的 Word 不再白打 /docx-preview 覆盖真实错误；等待用户重新解析后由 doc 更新触发渲染。
      setDocxRendering(false);
      setRenderError(null);
      return;
    }
    const container = docxContainerRef.current;
    if (!container) return;
    let cancelled = false;
    const fetchController = new AbortController();
    setRenderError(null);
    setDocxRendering(true);
    const renderTarget = document.createElement('div');
    renderTarget.className = 'docx-render-target';
    container.replaceChildren(renderTarget);
    let sourceBlob: Blob | null = null;
    let serverErrorMessage = '';

    void (async () => {
      try {
        const [response, { renderAsync }] = await Promise.all([
          fetch(api.documentDocxPreviewUrl(doc.id), { signal: fetchController.signal }),
          import('docx-preview')
        ]);
        if (!response.ok) {
          try {
            const body = await response.json() as { message?: unknown; error?: unknown };
            const message = typeof body?.message === 'string' && body.message.trim()
              ? body.message.trim()
              : typeof body?.error === 'string' ? body.error.trim() : '';
            if (message) serverErrorMessage = message;
          } catch { /* 非 JSON 错误响应使用通用提示 */ }
          throw new Error(serverErrorMessage || '无法加载 Word 预览内容');
        }
        sourceBlob = await response.blob();
        await validateDocxPreviewBlob(sourceBlob);
        const renderBlob = await normalizeDocxNestedPageBreakRuns(sourceBlob);
        if (cancelled) return;
        await renderAsync(renderBlob, renderTarget, undefined, {
          className: 'docx-preview-document',
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          breakPages: true,
          useBase64URL: true
        });
        if (!cancelled) setDocxRenderVersion((version) => version + 1);
      } catch (error) {
        if (!cancelled) {
          const prefix = sourceBlob ? await readBlobPrefix(sourceBlob, 8).catch(() => new Uint8Array()) : new Uint8Array();
          console.warn('[docx-preview] render failed', {
            size: sourceBlob?.size || 0,
            prefixHex: bytesToHex(prefix),
            error: error instanceof Error ? error.message : String(error)
          });
          setRenderError(serverErrorMessage || (isInvalidDocxBlobError(error)
            ? '文档格式无效或文件尚未写入完成，请重试或改用 WPS／Word 打开。'
            : '当前文档暂不支持快速预览，请改用轻量编辑或 WPS／Word 打开。'));
        }
      } finally {
        if (!cancelled) setDocxRendering(false);
      }
    })();

    return () => {
      cancelled = true;
      fetchController.abort();
      if (renderTarget.parentNode === container) container.removeChild(renderTarget);
    };
  }, [doc?.id, doc?.updatedAt, doc?.parseStatus, isDocx, viewMode]);

  // Scroll DOCX preview to the requested page section when clicking citation or paging.
  // docx-preview emits <section class="docx-preview-document">; only map page numbers
  // when the rendered section count actually matches the indexed page count.
  useEffect(() => {
    if (!isDocx || viewMode !== 'native' || !docxContainerRef.current) {
      setDocxLocatorNotice('');
      return;
    }
    const sections = docxContainerRef.current.querySelectorAll<HTMLElement>('section.docx-preview-document, section.docx');
    if (!sections.length) return;
    const pageCountMismatch = pages.length > 1 && sections.length !== pages.length;
    const outOfRange = targetPage < 1 || targetPage > sections.length;
    if (outOfRange || pageCountMismatch) {
      setDocxLocatorNotice(outOfRange
        ? `当前 Word 预览仅包含 ${sections.length} 个结构分节，无法精确对应第 ${targetPage} 页${pages.length > 0 ? `（文本索引共 ${pages.length} 页）` : ''}；请滚动核对或使用 WPS／Word 查看打印分页。`
        : `当前 Word 预览包含 ${sections.length} 个结构分节，与文本索引的 ${pages.length} 页分页不一致，无法精确定位到第 ${targetPage} 页；请滚动核对或使用 WPS／Word 查看打印分页。`);
      return;
    }
    setDocxLocatorNotice('');
    sections[targetPage - 1]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [isDocx, viewMode, targetPage, highlightToken, docxRenderVersion, pages.length, doc?.id]);

  // Load PDF document once per doc
  useEffect(() => {
    if (!doc || !isPdf) {
      pdfDocRef.current = null;
      setPdfRendering(false);
      return;
    }
    let cancelled = false;
    setRenderError(null);
    setPdfRendering(true);
    const loadingTask = pdfjsLib.getDocument({
      url: api.documentRawUrl(doc.id),
      wasmUrl: PDF_WASM_URL
    });
    loadingTask.promise
      .then((pdf) => {
        if (cancelled) {
          pdf.destroy();
          return;
        }
        pdfDocRef.current = pdf;
        setPdfPageTotal(pdf.numPages);
        setPdfRenderVersion((v) => v + 1);
        setPdfRendering(false);
      })
      .catch((err) => {
        if (!cancelled) {
          setRenderError(`PDF 加载失败：${err instanceof Error ? err.message : String(err)}`);
          setPdfRendering(false);
        }
      });

    return () => {
      cancelled = true;
      loadingTask.destroy().catch(() => {});
      pdfDocRef.current?.destroy().catch(() => {});
      pdfDocRef.current = null;
    };
  }, [doc?.id, doc?.updatedAt, isPdf]);

  const totalPages = isPdf ? pdfPageTotal : Math.max(doc?.pageCount || 1, pages.length || 1);
  const currentPage = pages.find((p) => p.pageNumber === targetPage) || pages[0];
  const locatorLabel = currentPage?.locatorType === 'line_range'
    ? `行 ${currentPage.startLine || 1}–${currentPage.endLine || 1}`
    : currentPage?.locatorType === 'document_structure'
      ? `文档结构位置 ${targetPage}（非纸张页码）`
      : currentPage?.locatorType === 'image'
        ? '图片原件'
        : currentPage?.locatorType === 'physical_page'
          ? `真实页码 ${targetPage} / ${totalPages}`
          : doc?.parseStatus === 'failed'
            ? '页码未核实（解析失败）'
            : loadingPages
              ? '正在读取页码…'
              : '页码未核实';

  const handleOpenLocalWord = async () => {
    if (!doc) return;
    try {
      await api.openDocumentLocal(doc.id, false);
      onNotify(`已调用本机默认应用（WPS / Word / 预览）打开「${doc.fileName}」，保存后右侧会自动提醒刷新`);
    } catch (err) {
      onNotify(`打开失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleViewModeChange = async (mode: 'native' | 'word' | 'office') => {
    if (mode === viewMode) return;
    if (mode !== 'native' && wordEditBlocked) {
      onNotify('文档解析失败，请先重新解析或用本地 WPS / Word 打开');
      setOpenAction('preview');
      return;
    }
    if (!(await protectDirtyPreview(onNotify))) return;
    setSourceSha('');
    if (viewMode === 'office') setOfficeDirty(false);
    setViewMode(mode);
    setOpenAction(mode === 'office' ? 'office' : mode === 'word' ? 'editor' : 'preview');
  };

  const handleOpenAction = async (action: 'preview' | 'editor' | 'office' | 'local' | 'folder') => {
    if (action === 'folder' || action === 'local') setOpenAction(action);
    if ((action === 'office' || action === 'editor') && wordEditBlocked) {
      onNotify('文档解析失败，请先重新解析或用本地 WPS / Word 打开');
      setOpenAction('preview');
      return;
    }
    if (action === 'office') {
      await handleViewModeChange('office');
    } else if (action === 'editor') {
      await handleViewModeChange('word');
    } else if (action === 'preview') {
      await handleViewModeChange('native');
    } else if (action === 'local') {
      await handleOpenLocalWord();
    } else if (action === 'folder' && doc) {
      try {
        await api.openDocumentLocal(doc.id, true);
        onNotify(`已在文件夹中定位「${doc.fileName}」`);
      } catch (err) {
        onNotify(`打开所在文件夹失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };

  const handleSaveWord = async (rethrow = false) => {
    if (!doc || !sourceSha || savingRef.current || verifySave) {
      if (rethrow) throw new Error('请先核实当前版本');
      return;
    }
    const targetDocId = doc.id;
    const revision = editRevisionRef.current;
    const savedDraft = wordDraftRef.current;
    savingRef.current = true;
    setSavingWord(true);
    try {
      const result = isText
        ? await api.saveTextContent(targetDocId, savedDraft, sourceSha)
        : await api.saveWordContent(targetDocId, savedDraft, sourceSha);
      if (activeDocIdRef.current !== targetDocId || result.document.id !== targetDocId) throw new Error('保存文档不匹配');
      // 旧 DOC 编辑的是转换副本，其版本不能取原件的 document.sha256。
      const latest = await (isText ? api.getTextContent(targetDocId) : api.getWordContent(targetDocId));
      if (!latest.sourceSha || !result.backupPath || (['.docx', '.txt', '.md'].includes(ext) && latest.sourceSha !== result.document.sha256)) {
        throw new Error('写后版本或备份未核实');
      }
      if (activeDocIdRef.current !== targetDocId) throw new Error('编辑器已变化');
      if (editRevisionRef.current !== revision) carry.current = { sha: latest.sourceSha, text: wordDraftRef.current };
      setPages(result.pages);
      setSourceSha(latest.sourceSha);
      setLoadedWordDraft(latest.text);
      if (editRevisionRef.current === revision) setWordDraft(latest.text);
      setReadback(null);
      setWordNotice(result.formatNotice);
      onReparseDone(result.document);
      onNotify(editRevisionRef.current === revision ? '已保存并回读，原件已自动备份' : '已保存上一版，后续修改仍在编辑器中');
    } catch (err) {
      if (activeDocIdRef.current !== targetDocId) { if (rethrow) throw err; return; }
      const message = (err as { status?: number }).status === 409 ? '版本冲突，未覆盖原件' : '保存结果待核实';
      setVerifySave(true);
      setWordNotice(message + '。本机文字已保留，请先查看当前版本。');
      onNotify(message);
      if (rethrow) throw err;
    } finally {
      savingRef.current = false;
      if (activeDocIdRef.current === targetDocId) setSavingWord(false);
    }
  };

  const registerCurrentEditor = (forceDirty?: boolean) => {
    if (!doc || viewMode !== 'word') return;
    leaveGuard.register({
      editorId, caseId: doc.caseId, docId: doc.id, fileName: doc.fileName, mode, saving: savingRef.current,
      dirty: forceDirty ?? isEditorDirty, revision: editRevisionRef.current,
      save: () => handleSaveWord(true),
      flushDraft: sourceSha && !textDraft.state.memoryOnly ? async () => {
        const saved = await textDraft.flush();
        return !saved.dirty && !saved.memoryOnly && saved.savedVersion > 0;
      } : undefined,
      discard: async () => {
        if (!await textDraft.discard()) throw new Error('草稿已变化，未放弃');
        setWordDraft(loadedWordDraft);
      }
    });
    return editorId;
  };

  React.useLayoutEffect(() => {
    const id = registerCurrentEditor();
    return () => { if (id) leaveGuard.unregister(id); };
  }, [doc?.id, isEditorDirty, wordDraft, sourceSha, viewMode, savingWord, textDraft.state.memoryOnly, verifySave]);

  useEffect(() => {
    if (!isEditorDirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [isEditorDirty]);

  const handleForceReparse = async (forceMineru: boolean) => {
    if (!doc) return;
    const targetDocId = doc.id;
    if (leaveGuard.hasDirtyEditor() && !(await protectDirtyPreview(onNotify))) return;
    setReparsing(true);
    try {
      const res = await api.reparseDocument(targetDocId, forceMineru);
      if (activeDocIdRef.current !== targetDocId) return;
      setPages(res.pages);
      onReparseDone(res.document);
      onNotify(forceMineru ? '预览刷新只读取本地文字，全文 OCR 请用左栏「PDF转MD」' : '已重新提取文档索引并刷新预览');
    } catch (err) {
      if (activeDocIdRef.current !== targetDocId) return;
      onNotify(`重新解析失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (activeDocIdRef.current === targetDocId) {
        setReparsing(false);
      }
    }
  };

  if (!doc) {
    return (
      <section
        style={widthPx ? { width: `${widthPx}px` } : undefined}
        className={`relative shrink-0 preview-pane border-l border-[#d7dde7] bg-white flex flex-col items-center justify-center p-6 text-center text-slate-400 ${widthPx ? '' : 'w-[42%] min-w-[340px]'}`}
      >
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            title="收起原件预览"
            aria-label="收起原件预览"
            className="absolute right-3 top-3 cursor-pointer rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        )}
        <FileText className="w-10 h-10 mb-2 opacity-40" />
        <div className="text-sm font-medium text-slate-600">文档高保真预览与 Word 联动区</div>
        <p className="text-xs mt-1 max-w-xs leading-relaxed">
          点击左侧案卷目录中的任意文件，或点击中间对话中的蓝色证据页码角标，即可在此预览原件，或轻量编辑 DOCX／DOC／MD／TXT。
        </p>
      </section>
    );
  }

  return (
    <section
      style={widthPx ? { width: `${widthPx}px` } : undefined}
      className={`shrink-0 preview-pane border-l border-[#d7dde7] bg-white flex flex-col min-h-0 ${widthPx ? '' : 'w-[42%] min-w-[360px]'}`}
    >
      {/* Preview Header */}
      <div className="shrink-0 space-y-1.5 border-b border-[#dce1e9] bg-white px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="px-1.5 py-0.5 text-[10.5px] font-mono uppercase rounded bg-slate-100 text-slate-700 border border-slate-200 shrink-0">
              {doc.ext.replace('.', '') || 'FILE'}
            </span>
            <span className="text-xs font-semibold text-slate-900 truncate" title={doc.fileName}>
              {doc.fileName}
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <select
              aria-label="打开方式"
              value={openAction}
              onChange={(event) => void handleOpenAction(event.target.value as 'preview' | 'editor' | 'office' | 'local' | 'folder')}
              className="btn-secondary px-2.5 py-1.5 text-[11px] font-medium cursor-pointer"
              title="选择文件打开方式"
            >
              <option value="preview">在右侧预览区打开</option>
              {isDocx && <option value="office" disabled={wordEditBlocked}>轻量 Word 格式微调</option>}
              {isDocx && <option value="editor" disabled={wordEditBlocked}>正文级编辑</option>}
              {isText && <option value="editor">编辑纯文本</option>}
              <option value="local">{isDocx ? '用 WPS / Word 打开' : '用默认应用打开'}</option>
              <option value="folder">在文件夹中打开</option>
            </select>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                title="收起原件预览"
                aria-label="收起原件预览"
                className="cursor-pointer rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="text-slate-500 truncate" title={doc.folderPath}>
            {doc.folderPath}
          </span>
          {(isText || isDocx) && (
            <div className="flex items-center gap-1 shrink-0">
              <button
                onClick={() => void handleViewModeChange('native')}
                className={`shrink-0 whitespace-nowrap rounded border px-2 py-0.5 cursor-pointer ${
                  viewMode === 'native'
                    ? 'border-[#e2bdc8] bg-[#f9edf0] font-medium text-[#9f1e3a]'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                原件预览
              </button>
              {isText && (
                <button
                  onClick={() => void handleViewModeChange('word')}
                  className={`shrink-0 whitespace-nowrap rounded border px-2 py-0.5 cursor-pointer ${
                    viewMode === 'word'
                      ? 'border-[#e2bdc8] bg-[#f9edf0] font-medium text-[#9f1e3a]'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  编辑文本
                </button>
              )}
              {isDocx && (
                <button
                  onClick={() => void handleViewModeChange('office')}
                  disabled={wordEditBlocked}
                  title={wordEditBlocked ? '文档解析失败，请先重新解析或用本地 WPS / Word 打开' : undefined}
                  className={`shrink-0 whitespace-nowrap rounded border px-2 py-0.5 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
                    viewMode === 'office'
                      ? 'border-[#e2bdc8] bg-[#f9edf0] font-medium text-[#9f1e3a]'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  编辑 Word
                </button>
              )}
            </div>
          )}
        </div>

        {externalModifiedNotice && (
          <div className="px-2.5 py-1.5 rounded bg-blue-50 border border-blue-200 flex items-center justify-between gap-2 text-[11px] text-blue-900">
            <span>检测到你在本地修改并保存了此文件</span>
            <button
              onClick={() => handleForceReparse(false)}
              className="flex items-center gap-1 rounded border border-blue-200 bg-white px-2 py-0.5 text-blue-800 hover:bg-blue-100 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              刷新预览并更新索引
            </button>
          </div>
        )}
      </div>

      {/* Preview Body */}
      <div ref={previewBodyRef} className={`flex-1 min-h-0 ${viewMode === 'office' ? 'overflow-hidden bg-white' : 'overflow-auto thin-scroll bg-[#edf0f4] p-4'} ${isDocx && viewMode === 'native' ? 'word-preview-body' : ''}`}>
        {viewMode === 'office' ? (
          <React.Suspense fallback={<div className="flex h-full items-center justify-center gap-2 text-xs text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />正在加载轻量编辑器…</div>}>
            <SuperDocEditor key={doc.id} doc={doc} onSaved={onReparseDone} onNotify={onNotify} onDirtyChange={setOfficeDirty} />
          </React.Suspense>
        ) : viewMode === 'word' ? (
          <div key="doc-word-editor" className="max-w-3xl mx-auto rounded-lg bg-white border border-slate-200 p-4 space-y-3 shadow-xs">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-800">{isText ? '编辑纯文本' : '编辑 Word 正文'}</span>
              <span className="text-[11px] text-slate-400">保存前自动备份原件</span>
            </div>
            {renderError && <div className="rounded bg-rose-50 border border-rose-200 p-3 text-xs text-rose-700">{renderError}</div>}
            {loadingWord ? (
              <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-500"><Loader2 className="w-4 h-4 animate-spin" />正在读取{isText ? '文本' : 'Word 正文'}…</div>
            ) : (
              <textarea
                rows={22}
                value={wordDraft}
                disabled={!textDraft.loaded || !sourceSha}
                onBlur={() => void textDraft.onBlur()}
                onChange={(event) => {
                  editRevisionRef.current += 1;
                  wordDraftRef.current = event.target.value;
                  setWordDraft(event.target.value);
                  onDirtyChange?.(true);
                  registerCurrentEditor(true);
                  textDraft.update({ text: event.target.value });
                }}
                aria-label={isText ? '纯文本编辑' : 'Word 正文编辑'}
                data-editor-dirty={isEditorDirty ? 'true' : 'false'}
                className="w-full rounded-md bg-stone-50 border border-slate-200 p-3 font-sans text-sm leading-6 text-slate-800 focus:border-[#b42343] focus:outline-none"
              />
            )}
            <p className="text-[11px] leading-5 text-slate-500">{wordNotice}</p>
            {textDraft.state.memoryOnly && <p role="alert">草稿仅保留在当前窗口，请复制文字或保存原件。</p>}
            {(verifySave || externalModifiedNotice || !sourceSha || textDraft.state.memoryOnly) && <div className="space-x-3 text-xs">
              <button onClick={async () => {
                try {
                  const latest = await (isText ? api.getTextContent(doc.id) : api.getWordContent(doc.id));
                  setReadback(latest.text);
                  if (latest.sourceSha === sourceSha) setVerifySave(false);
                } catch { onNotify('读取当前版本失败，本机修改仍保留'); }
              }}>查看当前版本</button>
              <button onClick={() => void navigator.clipboard.writeText(wordDraft).catch(() => onNotify('请手工复制文字'))}>复制我的文字</button>
              {readback !== null && <pre className="max-h-40 overflow-auto whitespace-pre-wrap">{readback}</pre>}
            </div>}
            <div className="flex justify-end">
              <button
                disabled={savingWord || loadingWord || !sourceSha || verifySave || !textDraft.loaded}
                onClick={() => void handleSaveWord()}
                aria-label={isText ? '保存纯文本' : '保存 Word 正文'}
                className="brand-primary flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 cursor-pointer"
              >
                {savingWord ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                {savingWord ? '正在保存…' : isText ? '保存文本并刷新预览' : '保存 Word 并刷新预览'}
              </button>
            </div>
          </div>
        ) : viewMode === 'native' ? (
          <>
            {(docxRendering || pdfRendering) && (
              <div key="native-loading" role="status" className="mb-3 flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
                <Loader2 className="h-4 w-4 animate-spin" />正在生成{isPdf ? 'PDF' : 'Word'}预览，请稍候…
              </div>
            )}
            {renderError && doc.parseStatus !== 'failed' && (
              <div key="native-render-error" className="mb-3 p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
                {renderError}
              </div>
            )}
            {docxLocatorNotice && (
              <div key="docx-locator-notice" role="status" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
                {docxLocatorNotice}
              </div>
            )}
            {doc.parseStatus === 'failed' && (
              <div key="native-parse-failed" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                <span>{doc.parseError || '本地解析未完成，页码未核实。'}</span>
                <button
                  type="button"
                  disabled={reparsing}
                  onClick={() => void handleForceReparse(false)}
                  className="rounded border border-rose-300 bg-white px-2 py-1 text-rose-800 hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
                >
                  {reparsing ? '正在重新解析…' : '重新解析'}
                </button>
              </div>
            )}

            {isDocx && (
              <div
                key="docx-preview-host"
                ref={docxContainerRef}
                className={`word-preview-host min-h-[300px] ${flashActive ? 'cite-highlight-flash rounded-lg' : ''}`}
              />
            )}

            {isPdf && pdfDocRef.current && (
              <PdfContinuousViewer
                key={pdfRenderVersion}
                pdf={pdfDocRef.current}
                targetPage={targetPage}
                highlightToken={highlightToken}
                flashActive={flashActive}
                zoom={zoom}
                rotation={rotation}
                scrollContainer={previewBodyRef}
                onPageChange={onPageChange}
              />
            )}

            {isImage && (
              <div className="flex flex-col items-center justify-center min-h-[280px]">
                <img
                  src={api.documentRawUrl(doc.id)}
                  alt={doc.fileName}
                  style={{
                    transform: `scale(${zoom}) rotate(${rotation}deg)`,
                    transformOrigin: 'top center'
                  }}
                  className={`max-w-full rounded shadow-md border border-slate-200 bg-white transition-transform ${
                    flashActive ? 'cite-highlight-flash' : ''
                  }`}
                />
              </div>
            )}

            {!isDocx && !isPdf && !isImage && (
              <div
                key="native-text-fallback"
                className={`max-w-xl mx-auto rounded-lg bg-white border border-slate-200 shadow-sm p-6 space-y-3 ${
                  flashActive ? 'cite-highlight-flash' : ''
                }`}
              >
                <div className="flex items-center justify-between text-[11px] text-slate-400 border-b border-slate-100 pb-2">
                  <span>原名：{doc.originalFileName}</span>
                  <span>{locatorLabel}</span>
                </div>
                {loadingPages ? (
                  <div className="flex items-center gap-2 text-xs text-slate-500 py-8 justify-center">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    加载正文...
                  </div>
                ) : (
                  <pre className="whitespace-pre-wrap font-sans text-sm text-slate-800 leading-relaxed">
                    {(pages.find((p) => p.pageNumber === targetPage) || pages[0])?.text || '（该页暂无文本内容）'}
                  </pre>
                )}
              </div>
            )}
          </>
        ) : null}
      </div>

      {/* Preview Footer: Page Controls & Zoom */}
      {viewMode !== 'office' && <div className="px-3 py-2 border-t border-slate-200 bg-white flex items-center justify-between text-xs text-slate-600 shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            disabled={targetPage <= 1}
            onClick={() => onPageChange(Math.max(1, targetPage - 1))}
            className="p-1 rounded border border-slate-200 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono text-xs px-1.5">
            {locatorLabel}
          </span>
          <button
            disabled={targetPage >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages, targetPage + 1))}
            className="p-1 rounded border border-slate-200 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {(isPdf || isImage) && viewMode === 'native' && (
          <div className="flex items-center gap-1">
            <button
              onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.15).toFixed(2))))}
              className="p-1 rounded border border-slate-200 hover:bg-slate-50 cursor-pointer"
              title="缩小"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="font-mono text-[11px] w-10 text-center">{Math.round(zoom * 100)}%</span>
            <button
              onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.15).toFixed(2))))}
              className="p-1 rounded border border-slate-200 hover:bg-slate-50 cursor-pointer"
              title="放大"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setRotation((r) => (r + 90) % 360)}
              className="p-1 rounded border border-slate-200 hover:bg-slate-50 cursor-pointer"
              title="旋转 90°"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>}
    </section>
  );
};
