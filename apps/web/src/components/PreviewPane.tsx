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
  ScanText,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import { renderAsync } from 'docx-preview';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { CaseDocument, DocumentPage } from '@litigation/shared';
import { api } from '../api';

const SuperDocEditor = React.lazy(() => import('./SuperDocEditor'));

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PreviewPaneProps {
  doc: CaseDocument | null;
  targetPage: number;
  highlightToken: number;
  externalModifiedNotice: boolean;
  onPageChange: (page: number) => void;
  onReparseDone: (doc: CaseDocument) => void;
  onNotify: (msg: string) => void;
}

export const PreviewPane: React.FC<PreviewPaneProps> = ({
  doc,
  targetPage,
  highlightToken,
  externalModifiedNotice,
  onPageChange,
  onReparseDone,
  onNotify
}) => {
  const [viewMode, setViewMode] = useState<'native' | 'ocr' | 'word' | 'office'>('native');
  const [openAction, setOpenAction] = useState<'preview' | 'editor' | 'office' | 'local' | 'folder'>('preview');
  const [wordDraft, setWordDraft] = useState('');
  const [wordNotice, setWordNotice] = useState('');
  const [loadingWord, setLoadingWord] = useState(false);
  const [savingWord, setSavingWord] = useState(false);
  const [pages, setPages] = useState<DocumentPage[]>([]);
  const [loadingPages, setLoadingPages] = useState(false);
  const [ocrDraft, setOcrDraft] = useState('');
  const [savingOcr, setSavingOcr] = useState(false);
  const [reparsing, setReparsing] = useState(false);
  const [zoom, setZoom] = useState(1.1);
  const [rotation, setRotation] = useState(0);
  const [pdfPageTotal, setPdfPageTotal] = useState<number>(1);
  const [pdfRenderVersion, setPdfRenderVersion] = useState<number>(0);
  const [docxRenderVersion, setDocxRenderVersion] = useState<number>(0);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [docxRendering, setDocxRendering] = useState(false);
  const [pdfRendering, setPdfRendering] = useState(false);
  const [flashActive, setFlashActive] = useState(false);

  const docxContainerRef = useRef<HTMLDivElement>(null);
  const pdfCanvasRef = useRef<HTMLCanvasElement>(null);
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);

  const ext = (doc?.ext || '').toLowerCase();
  const isDocx = ['.docx', '.doc', '.wps', '.rtf'].includes(ext);
  const isPdf = ext === '.pdf';
  const isImage = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);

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
        const cur = res.pages.find((p) => p.pageNumber === targetPage) || res.pages[0];
        setOcrDraft(cur?.text || '');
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
    setWordNotice('');
  }, [doc?.id]);

  useEffect(() => {
    if (!doc || !isDocx || viewMode !== 'word') return;
    let cancelled = false;
    setLoadingWord(true);
    setRenderError(null);
    api.getWordContent(doc.id)
      .then((result) => {
        if (cancelled) return;
        setWordDraft(result.text);
        setWordNotice(result.formatNotice);
      })
      .catch((err) => {
        if (!cancelled) setRenderError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingWord(false);
      });
    return () => { cancelled = true; };
  }, [doc?.id, isDocx, viewMode]);

  // Sync OCR editor draft when page changes
  useEffect(() => {
    const cur = pages.find((p) => p.pageNumber === targetPage) || pages[0];
    setOcrDraft(cur?.text || '');
  }, [targetPage, pages]);

  // Render DOCX with docx-preview
  useEffect(() => {
    if (!doc || !isDocx || viewMode !== 'native') {
      setDocxRendering(false);
      return;
    }
    let cancelled = false;
    setRenderError(null);
    setDocxRendering(true);

    const url = api.documentDocxPreviewUrl(doc.id);
    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error('无法加载 Word 预览内容');
        return r.arrayBuffer();
      })
      .then(async (buf) => {
        if (cancelled || !docxContainerRef.current) return;
        docxContainerRef.current.innerHTML = '';
        await renderAsync(buf, docxContainerRef.current, undefined, {
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          breakPages: true
        });
        if (!cancelled) {
          setDocxRenderVersion((v) => v + 1);
          setDocxRendering(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setRenderError(err instanceof Error ? err.message : String(err));
          setDocxRendering(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [doc?.id, doc?.updatedAt, isDocx, viewMode]);

  // Scroll DOCX preview to the requested page section when clicking citation or paging
  useEffect(() => {
    if (!isDocx || viewMode !== 'native' || !docxContainerRef.current) return;
    const sections = docxContainerRef.current.querySelectorAll<HTMLElement>('section.docx');
    if (!sections.length) return;
    const idx = Math.max(0, Math.min(targetPage - 1, sections.length - 1));
    sections[idx]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [isDocx, viewMode, targetPage, highlightToken, docxRenderVersion]);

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
    const loadingTask = pdfjsLib.getDocument(api.documentRawUrl(doc.id));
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
      pdfDocRef.current?.destroy().catch(() => {});
      pdfDocRef.current = null;
    };
  }, [doc?.id, doc?.updatedAt, isPdf]);

  // Render current PDF page on canvas
  useEffect(() => {
    if (!doc || !isPdf || viewMode !== 'native') return;
    const pdf = pdfDocRef.current;
    const canvas = pdfCanvasRef.current;
    if (!pdf || !canvas) return;

    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
    const safePage = Math.max(1, Math.min(targetPage, pdf.numPages));
    pdf
      .getPage(safePage)
      .then((page) => {
        if (cancelled) return;
        const viewport = page.getViewport({ scale: zoom * 1.2, rotation });
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        renderTask = page.render({ canvasContext: ctx, viewport, canvas });
        return renderTask.promise;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      renderTask?.cancel?.();
    };
  }, [doc?.id, isPdf, viewMode, targetPage, zoom, rotation, pdfPageTotal, pdfRenderVersion]);

  const totalPages = isPdf ? pdfPageTotal : Math.max(doc?.pageCount || 1, pages.length || 1);
  const currentPage = pages.find((p) => p.pageNumber === targetPage) || pages[0];
  const locatorLabel = currentPage?.locatorType === 'line_range'
    ? `行 ${currentPage.startLine || 1}–${currentPage.endLine || 1}`
    : currentPage?.locatorType === 'document_structure'
      ? `文档结构位置 ${targetPage}（非纸张页码）`
      : currentPage?.locatorType === 'image'
        ? '图片原件'
        : `真实页码 ${targetPage} / ${totalPages}`;

  const handleOpenLocalWord = async () => {
    if (!doc) return;
    try {
      await api.openDocumentLocal(doc.id, false);
      onNotify(`已调用本机默认应用（WPS / Word / 预览）打开「${doc.fileName}」，保存后右侧会自动提醒刷新`);
    } catch (err) {
      onNotify(`打开失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleViewModeChange = (mode: 'native' | 'ocr' | 'word' | 'office') => {
    if (viewMode === 'office' && mode !== 'office' && doc) void handleForceReparse(false);
    setViewMode(mode);
    setOpenAction(mode === 'office' ? 'office' : mode === 'word' ? 'editor' : 'preview');
  };

  const handleOpenAction = async (action: 'preview' | 'editor' | 'office' | 'local' | 'folder') => {
    setOpenAction(action);
    if (action === 'office') {
      handleViewModeChange('office');
    } else if (action === 'editor') {
      handleViewModeChange('word');
    } else if (action === 'preview') {
      handleViewModeChange('native');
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

  const handleSaveOcr = async () => {
    if (!doc) return;
    setSavingOcr(true);
    try {
      await api.updatePageOcr(doc.id, targetPage, ocrDraft);
      setPages((prev) =>
        prev.map((p) => (p.pageNumber === targetPage ? { ...p, text: ocrDraft, ocrCorrected: true } : p))
      );
      onNotify(`第 ${targetPage} 页 OCR 校对文本已保存并回写索引`);
    } catch (err) {
      onNotify(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingOcr(false);
    }
  };

  const handleSaveWord = async () => {
    if (!doc) return;
    setSavingWord(true);
    try {
      const result = await api.saveWordContent(doc.id, wordDraft);
      setPages(result.pages);
      setWordNotice(result.formatNotice);
      onReparseDone(result.document);
      onNotify('Word 正文已保存，原件已自动备份，右侧预览与检索索引已刷新');
    } catch (err) {
      onNotify(`Word 保存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingWord(false);
    }
  };

  const handleForceReparse = async (forceMineru: boolean) => {
    if (!doc) return;
    setReparsing(true);
    try {
      const res = await api.reparseDocument(doc.id, forceMineru);
      setPages(res.pages);
      onReparseDone(res.document);
      onNotify(forceMineru ? '已通过 Pro 4000 MinerU 完成高精度 OCR 重解析' : '已重新提取文档索引并刷新预览');
    } catch (err) {
      onNotify(`重新解析失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setReparsing(false);
    }
  };

  if (!doc) {
    return (
      <section className="w-[42%] min-w-[340px] shrink-0 preview-pane border-l border-[#d7dde7] bg-white flex flex-col items-center justify-center p-6 text-center text-slate-400">
        <FileText className="w-10 h-10 mb-2 opacity-40" />
        <div className="text-sm font-medium text-slate-600">文档高保真预览与 Word 联动区</div>
        <p className="text-xs mt-1 max-w-xs leading-relaxed">
          点击左侧案卷目录中的任意文件，或点击中间对话中的蓝色证据页码角标，即可在此查看 Word 排版、扫描件 PDF 或 OCR 对照文本。
        </p>
      </section>
    );
  }

  return (
    <section className="w-[42%] min-w-[360px] shrink-0 preview-pane border-l border-[#d7dde7] bg-white flex flex-col min-h-0">
      {/* Preview Header */}
      <div className="shrink-0 space-y-2 border-b border-[#dce1e9] bg-white px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="px-1.5 py-0.5 text-[11px] font-mono uppercase rounded bg-slate-100 text-slate-700 border border-slate-200 shrink-0">
              {doc.ext.replace('.', '') || 'FILE'}
            </span>
            <span className="text-xs font-semibold text-slate-900 truncate" title={doc.fileName}>
              {doc.fileName}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {(isPdf || isImage) && (
              <button
                disabled={reparsing}
                onClick={() => handleForceReparse(true)}
                className="px-2 py-1 text-[11px] rounded border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-900 flex items-center gap-1 cursor-pointer"
                title="强制发送至 Pro 4000 MinerU 4.2.3 重新 OCR 识别"
              >
                {reparsing ? <Loader2 className="w-3 h-3 animate-spin" /> : <ScanText className="w-3 h-3" />}
                <span>MinerU OCR</span>
              </button>
            )}
            <select
              aria-label="打开方式"
              value={openAction}
              onChange={(event) => void handleOpenAction(event.target.value as 'preview' | 'editor' | 'office' | 'local' | 'folder')}
              className="btn-secondary px-2.5 py-1.5 text-[11px] font-medium cursor-pointer"
              title="选择文件打开方式"
            >
              <option value="preview">在右侧预览区打开</option>
              {isDocx && <option value="office">轻量 Word 格式微调</option>}
              {isDocx && <option value="editor">正文级编辑</option>}
              <option value="local">{isDocx ? '用 WPS / Word 打开' : '用默认应用打开'}</option>
              <option value="folder">在文件夹中打开</option>
            </select>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="text-slate-500 truncate" title={doc.folderPath}>
            {doc.folderPath}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={() => handleViewModeChange('native')}
              className={`shrink-0 whitespace-nowrap rounded border px-2 py-0.5 cursor-pointer ${
                viewMode === 'native'
                  ? 'border-[#e2bdc8] bg-[#f9edf0] font-medium text-[#9f1e3a]'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              原件预览
            </button>
            <button
              onClick={() => handleViewModeChange('ocr')}
              className={`shrink-0 whitespace-nowrap rounded border px-2 py-0.5 cursor-pointer ${
                viewMode === 'ocr'
                  ? 'border-[#e2bdc8] bg-[#f9edf0] font-medium text-[#9f1e3a]'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              OCR / 索引文本
            </button>
            {isDocx && (
              <button
                onClick={() => handleViewModeChange('office')}
                className={`shrink-0 whitespace-nowrap rounded border px-2 py-0.5 cursor-pointer ${
                  viewMode === 'office'
                    ? 'border-[#e2bdc8] bg-[#f9edf0] font-medium text-[#9f1e3a]'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                编辑 Word
              </button>
            )}
          </div>
        </div>

        {doc.visualNotes && viewMode !== 'office' && (
          <div className="px-2 py-1 rounded bg-stone-50 border border-slate-200/80 text-[11px] text-slate-600 truncate" title={doc.visualNotes}>
            解析备注：{doc.visualNotes}
          </div>
        )}

        {externalModifiedNotice && (
          <div className="px-2.5 py-1.5 rounded bg-blue-50 border border-blue-200 flex items-center justify-between gap-2 text-[11px] text-blue-900">
            <span>检测到你在本地 Word/WPS 中修改并保存了此文件</span>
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
      <div className={`flex-1 min-h-0 ${viewMode === 'office' ? 'overflow-hidden bg-white' : 'overflow-auto thin-scroll bg-[#edf0f4] p-4'}`}>
        {viewMode === 'office' ? (
          <React.Suspense fallback={<div className="flex h-full items-center justify-center gap-2 text-xs text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />正在加载轻量编辑器…</div>}>
            <SuperDocEditor doc={doc} onSaved={onReparseDone} onNotify={onNotify} />
          </React.Suspense>
        ) : viewMode === 'word' ? (
          <div className="max-w-3xl mx-auto rounded-lg bg-white border border-slate-200 p-4 space-y-3 shadow-xs">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-800">编辑 Word 正文</span>
              <span className="text-[11px] text-slate-400">保存前自动备份原件</span>
            </div>
            {renderError && <div className="rounded bg-rose-50 border border-rose-200 p-3 text-xs text-rose-700">{renderError}</div>}
            {loadingWord ? (
              <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-500"><Loader2 className="w-4 h-4 animate-spin" />正在读取 Word 正文…</div>
            ) : (
              <textarea
                rows={22}
                value={wordDraft}
                onChange={(event) => setWordDraft(event.target.value)}
                aria-label="Word 正文编辑"
                className="w-full rounded-md bg-stone-50 border border-slate-200 p-3 font-sans text-sm leading-6 text-slate-800 focus:border-[#b42343] focus:outline-none"
              />
            )}
            <p className="text-[11px] leading-5 text-slate-500">{wordNotice}</p>
            <div className="flex justify-end">
              <button
                disabled={savingWord || loadingWord}
                onClick={handleSaveWord}
                aria-label="保存 Word 正文"
                className="brand-primary flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 cursor-pointer"
              >
                {savingWord ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                {savingWord ? '正在保存…' : '保存 Word 并刷新预览'}
              </button>
            </div>
          </div>
        ) : viewMode === 'native' ? (
          <>
            {(docxRendering || pdfRendering) && (
              <div role="status" className="mb-3 flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
                <Loader2 className="h-4 w-4 animate-spin" />正在生成{isPdf ? 'PDF' : 'Word'}预览，请稍候…
              </div>
            )}
            {renderError && (
              <div className="mb-3 p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
                {renderError}
              </div>
            )}

            {isDocx && (
              <div
                ref={docxContainerRef}
                className={`min-h-[300px] ${flashActive ? 'cite-highlight-flash rounded-lg' : ''}`}
              />
            )}

            {isPdf && (
              <div className="flex flex-col items-center">
                <canvas
                  ref={pdfCanvasRef}
                  className={`bg-white shadow-md border border-slate-200 rounded max-w-full ${
                    flashActive ? 'cite-highlight-flash' : ''
                  }`}
                />
              </div>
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
                className={`max-w-xl mx-auto rounded-lg bg-white border border-slate-200 shadow-sm p-6 space-y-3 ${
                  flashActive ? 'cite-highlight-flash' : ''
                }`}
              >
                <div className="flex items-center justify-between text-[11px] text-slate-400 border-b border-slate-100 pb-2">
                  <span>原名：{doc.originalFileName}</span>
                  <span>第 {targetPage} / {totalPages} 页</span>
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
        ) : (
          /* OCR / Indexed Text Editor Mode */
          <div
            className={`max-w-xl mx-auto rounded-lg bg-white border border-slate-200 p-4 space-y-3 shadow-xs ${
              flashActive ? 'cite-highlight-flash' : ''
            }`}
          >
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-800">
                {locatorLabel} · OCR / 索引文本（可直接修正并回写检索库）
              </span>
              <span className="text-[11px] text-slate-400 font-mono">{doc.parseMethod || 'indexed'}</span>
            </div>
            <textarea
              rows={18}
              value={ocrDraft}
              onChange={(e) => setOcrDraft(e.target.value)}
              className="w-full p-3 rounded-md bg-stone-50 border border-slate-200 font-mono text-xs text-slate-800 leading-relaxed focus:outline-none focus:border-[#b42343]"
            />
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-slate-400">
                保存后，后续跨案卷检索与问答将立即使用你校对后的文本
              </span>
              <button
                disabled={savingOcr}
                onClick={handleSaveOcr}
                className="brand-primary flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                {savingOcr ? '保存中...' : '保存校对'}
              </button>
            </div>
          </div>
        )}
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
