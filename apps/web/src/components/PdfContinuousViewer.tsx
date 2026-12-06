import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';

interface PdfPageViewProps {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  zoom: number;
  rotation: number;
  scrollContainer: React.RefObject<HTMLDivElement | null>;
  active: boolean;
}

const PdfPageView: React.FC<PdfPageViewProps> = ({ pdf, pageNumber, zoom, rotation, scrollContainer, active }) => {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderQueueRef = useRef<Promise<void>>(Promise.resolve());
  const activeTaskRef = useRef<{ cancel: () => void; promise: Promise<void> } | null>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const [height, setHeight] = useState(Math.round(850 * zoom));
  const [error, setError] = useState('');

  useEffect(() => {
    const element = wrapperRef.current;
    const root = scrollContainer.current;
    if (!element || !root) return;
    const observer = new IntersectionObserver(
      ([entry]) => setNearViewport(entry.isIntersecting),
      { root, rootMargin: '1000px 0px', threshold: 0.01 }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollContainer]);

  useEffect(() => {
    if (!nearViewport) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    setError('');
    activeTaskRef.current?.cancel?.();

    const runRender = renderQueueRef.current
      .catch(() => {})
      .then(async () => {
        if (cancelled) return;
        const page = await pdf.getPage(pageNumber);
        if (cancelled) return;
        const viewport = page.getViewport({ scale: zoom * 1.2, rotation });
        setHeight(Math.ceil(viewport.height));
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext('2d');
        if (!context || cancelled) return;
        const task = page.render({ canvasContext: context, viewport, canvas });
        activeTaskRef.current = task;
        try {
          await task.promise;
        } finally {
          if (activeTaskRef.current === task) {
            activeTaskRef.current = null;
          }
        }
      })
      .catch((reason) => {
        const msg = reason instanceof Error ? reason.message : String(reason);
        const isCancel =
          (reason as { name?: string } | null)?.name === 'RenderingCancelledException' ||
          msg.includes('RenderingCancelledException');
        if (!cancelled && !isCancel) {
          setError(msg);
        }
      });

    renderQueueRef.current = runRender;

    return () => {
      cancelled = true;
      activeTaskRef.current?.cancel?.();
    };
  }, [pdf, pageNumber, zoom, rotation, nearViewport]);

  return (
    <div
      ref={wrapperRef}
      data-pdf-page={pageNumber}
      aria-label={`PDF 第 ${pageNumber} 页`}
      className={`relative mx-auto flex w-fit max-w-full items-start justify-center rounded border bg-white shadow-sm transition-colors ${
        active ? 'border-[#c998a7] ring-2 ring-[#d9a9b7]' : 'border-slate-200'
      }`}
      style={{ minHeight: height }}
    >
      <span className="absolute -left-1 top-2 z-10 -translate-x-full rounded bg-slate-600/70 px-1.5 py-0.5 font-mono text-[10px] text-white">
        {pageNumber}
      </span>
      {nearViewport ? (
        <canvas ref={canvasRef} className="h-auto max-w-full" />
      ) : (
        <div className="flex flex-1 items-center justify-center text-xs text-slate-400" style={{ height }}>滚动至此处加载第 {pageNumber} 页</div>
      )}
      {error && <div className="absolute inset-x-0 top-0 bg-rose-50 p-3 text-xs text-rose-700">第 {pageNumber} 页渲染失败：{error}</div>}
    </div>
  );
};

interface PdfContinuousViewerProps {
  pdf: PDFDocumentProxy;
  targetPage: number;
  highlightToken: number;
  flashActive: boolean;
  zoom: number;
  rotation: number;
  scrollContainer: React.RefObject<HTMLDivElement | null>;
  onPageChange: (page: number) => void;
}

export const PdfContinuousViewer: React.FC<PdfContinuousViewerProps> = ({
  pdf,
  targetPage,
  highlightToken,
  flashActive,
  zoom,
  rotation,
  scrollContainer,
  onPageChange
}) => {
  const currentPageRef = useRef<number | null>(null);
  const initializedRef = useRef(false);
  const programmaticScrollUntilRef = useRef(0);
  const pageNumbers = useMemo(() => Array.from({ length: pdf.numPages }, (_, index) => index + 1), [pdf.numPages]);

  useEffect(() => {
    initializedRef.current = false;
    currentPageRef.current = null;
    programmaticScrollUntilRef.current = 0;
  }, [pdf]);

  useEffect(() => {
    const container = scrollContainer.current;
    if (!container) return;
    const safePage = Math.max(1, Math.min(targetPage, pdf.numPages));
    if (initializedRef.current && currentPageRef.current === safePage) return;
    initializedRef.current = true;
    currentPageRef.current = safePage;
    programmaticScrollUntilRef.current = Date.now() + 500;
    const frame = requestAnimationFrame(() => {
      container.querySelector<HTMLElement>(`[data-pdf-page="${safePage}"]`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'start'
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [pdf, targetPage, highlightToken, scrollContainer]);

  useEffect(() => {
    const container = scrollContainer.current;
    if (!container) return;
    let scrollRafId: number | null = null;

    const updateClosestPage = () => {
      scrollRafId = null;
      if (Date.now() < programmaticScrollUntilRef.current) return;
      const containerTop = container.getBoundingClientRect().top;
      let closestPage = 1;
      let closestDistance = Number.POSITIVE_INFINITY;
      for (const element of container.querySelectorAll<HTMLElement>('[data-pdf-page]')) {
        const distance = Math.abs(element.getBoundingClientRect().top - containerTop - 20);
        if (distance < closestDistance) {
          closestDistance = distance;
          closestPage = Number(element.dataset.pdfPage || 1);
        }
      }
      if (currentPageRef.current !== closestPage) {
        currentPageRef.current = closestPage;
        onPageChange(closestPage);
      }
    };

    const handleScroll = () => {
      if (scrollRafId !== null) return;
      scrollRafId = requestAnimationFrame(updateClosestPage);
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    updateClosestPage();
    return () => {
      container.removeEventListener('scroll', handleScroll);
      if (scrollRafId !== null) cancelAnimationFrame(scrollRafId);
    };
  }, [pdf, scrollContainer, onPageChange]);

  return (
    <div className="space-y-5 pb-4 pl-8 pr-2" aria-label="PDF 上下连续滚动预览">
      {pageNumbers.map((pageNumber) => (
        <PdfPageView
          key={pageNumber}
          pdf={pdf}
          pageNumber={pageNumber}
          zoom={zoom}
          rotation={rotation}
          scrollContainer={scrollContainer}
          active={flashActive && targetPage === pageNumber}
        />
      ))}
    </div>
  );
};
