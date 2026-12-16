import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Download, FileText, Loader, Minus, Plus, X } from "lucide-react";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";

import { openPdf, PdfOpenError } from "../lib/pdfDocument";

interface PdfViewerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** the file, downloaded with the session; null while it downloads */
  data: Blob | null;
  /** the download failed */
  failed?: boolean;
  name: string;
  sizeLabel?: string;
  onDownload: () => void;
  downloading?: boolean;
}

const toolbarButton =
  "inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white/80 transition-colors hover:bg-black/70 hover:text-white disabled:opacity-50";

const MIN_SCALE = 0.25;
const MAX_SCALE = 5;
const ZOOM_STEP = 1.2;
// the space kept either side of the pages, so a fitted page never touches the window
const PAGE_GUTTER = 48;
// a page this far outside the view is drawn ahead of being scrolled to, and released beyond it
const RENDER_MARGIN = "1200px 0px";

const clampScale = (scale: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/**
 * A PDF over the app, as the image viewer shows a picture: its pages one under
 * another at the window's width, zoomed with the buttons, Ctrl and the wheel,
 * or Ctrl with plus, minus and zero. Escape or the close button ends it.
 *
 * Default export, so the message list loads pdf.js only when a PDF is opened.
 */
export default function PdfViewer({
  open,
  onOpenChange,
  data,
  failed,
  name,
  sizeLabel,
  onDownload,
  downloading,
}: PdfViewerProps) {
  const [pageCount, setPageCount] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  // null fits the pages to the window's width; a number is the zoom chosen
  const [scale, setScale] = useState<number | null>(null);
  const [fitScale, setFitScale] = useState(1);
  const shown = scale ?? fitScale;

  const zoom = useCallback(
    (factor: number | null) =>
      setScale((current) => (factor === null ? null : clampScale((current ?? fitScale) * factor))),
    [fitScale],
  );

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/85" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onKeyDown={(event) => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
            if (event.key === "=" || event.key === "+") zoom(ZOOM_STEP);
            else if (event.key === "-") zoom(1 / ZOOM_STEP);
            else if (event.key === "0") zoom(null);
            else return;
            event.preventDefault();
          }}
          className="data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 flex flex-col items-center gap-3 p-6 outline-none">
          <div className="flex w-full max-w-[92vw] shrink-0 items-center gap-3">
            <FileText size={20} className="shrink-0 text-white/70" />
            <div className="min-w-0 flex-1 text-white">
              <DialogPrimitive.Title className="truncate text-sm font-medium">{name}</DialogPrimitive.Title>
              <p className="text-xs text-white/50">
                {[sizeLabel, pageCount ? `Page ${page} of ${pageCount}` : null].filter(Boolean).join(" · ")}
              </p>
            </div>
            <div className="flex items-center gap-1 rounded-full bg-black/50 p-0.5">
              <button
                type="button"
                onClick={() => zoom(1 / ZOOM_STEP)}
                disabled={shown <= MIN_SCALE}
                className={toolbarButton}
                aria-label="Zoom out"
                title="Zoom out (Ctrl+-)">
                <Minus size={16} />
              </button>
              <button
                type="button"
                onClick={() => zoom(null)}
                className="min-w-14 rounded-full px-2 text-xs tabular-nums text-white/80 hover:text-white"
                aria-label={scale === null ? "Fitted to the window's width" : "Fit to the window's width"}
                title="Fit to width (Ctrl+0)">
                {Math.round(shown * 100)}%
              </button>
              <button
                type="button"
                onClick={() => zoom(ZOOM_STEP)}
                disabled={shown >= MAX_SCALE}
                className={toolbarButton}
                aria-label="Zoom in"
                title="Zoom in (Ctrl+=)">
                <Plus size={16} />
              </button>
            </div>
            <button
              type="button"
              onClick={onDownload}
              disabled={downloading}
              className={toolbarButton}
              aria-label={`Download ${name}`}
              title="Download">
              {downloading ? <Loader size={16} className="animate-spin" /> : <Download size={16} />}
            </button>
            <DialogPrimitive.Close className={toolbarButton} aria-label="Close" title="Close">
              <X size={18} />
            </DialogPrimitive.Close>
          </div>
          {failed ? (
            <ViewerMessage>This PDF could not be loaded. You may no longer have access.</ViewerMessage>
          ) : data ? (
            <PdfPages
              data={data}
              scale={shown}
              onFitScale={setFitScale}
              onZoom={zoom}
              onPageCount={setPageCount}
              onPage={setPage}
              onClose={() => onOpenChange(false)}
            />
          ) : (
            <ViewerMessage>
              <Loader size={22} className="animate-spin" aria-label="Loading" />
            </ViewerMessage>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function ViewerMessage({ children }: { children: React.ReactNode }) {
  return (
    <div role="status" className="flex flex-1 items-center justify-center px-6 text-center text-sm text-white/70">
      {children}
    </div>
  );
}

interface PdfPagesProps {
  data: Blob;
  scale: number;
  onFitScale: (scale: number) => void;
  onZoom: (factor: number) => void;
  onPageCount: (count: number | null) => void;
  onPage: (page: number) => void;
  onClose: () => void;
}

// Mounted with the dialog's content, so each opening starts at the first page, fitted.
function PdfPages({ data, scale, onFitScale, onZoom, onPageCount, onPage, onClose }: PdfPagesProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const pages = useRef<(HTMLDivElement | null)[]>([]);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  // the first page's size at 100%, which stands in for pages not yet measured
  const [firstSize, setFirstSize] = useState<{ width: number; height: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let opened: PDFDocumentProxy | null = null;
    setDoc(null);
    setError(null);
    onPageCount(null);
    openPdf(data, controller.signal)
      .then(async (document) => {
        opened = document;
        const first = await document.getPage(1);
        const { width, height } = first.getViewport({ scale: 1 });
        if (controller.signal.aborted) return;
        setFirstSize({ width, height });
        setDoc(document);
        onPageCount(document.numPages);
      })
      .catch((caught) => {
        if (controller.signal.aborted) return;
        setError(caught instanceof PdfOpenError ? caught.message : "This PDF couldn't be opened.");
      });
    return () => {
      controller.abort();
      // ends the worker's copy of the document; an open still under way is ended by the abort
      void opened?.loadingTask.destroy();
    };
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  // fitted, the first page fills the width the window leaves it
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !firstSize) return;
    const measure = () => onFitScale(clampScale((element.clientWidth - PAGE_GUTTER) / firstSize.width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [firstSize, onFitScale, !!doc]);

  // the page whose top is nearest a third of the way down is the one being read
  const trackPage = () => {
    const element = scroller.current;
    if (!element) return;
    const line = element.getBoundingClientRect().top + element.clientHeight / 3;
    let current = 1;
    pages.current.forEach((page, index) => {
      if (page && page.getBoundingClientRect().top <= line) current = index + 1;
    });
    onPage(current);
  };

  // Ctrl and the wheel zoom, which a passive listener could not stop the page doing itself
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      onZoom(event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [onZoom, !!doc]);

  if (error) return <ViewerMessage>{error}</ViewerMessage>;

  return (
    <div
      ref={scroller}
      onScroll={trackPage}
      onClick={(event) => {
        // the dark space around the pages closes it, as around a picture
        if (event.target === event.currentTarget) onClose();
      }}
      className="custom-scrollbar min-h-0 w-full flex-1 overflow-auto">
      {doc && firstSize ? (
        <div
          className="mx-auto flex w-max min-w-full flex-col items-center gap-4 pb-6"
          onClick={(event) => {
            if (event.target === event.currentTarget) onClose();
          }}>
          {Array.from({ length: doc.numPages }, (_, index) => (
            <PdfPage
              key={index}
              ref={(element) => {
                pages.current[index] = element;
              }}
              doc={doc}
              number={index + 1}
              scale={scale}
              estimate={firstSize}
              root={scroller}
            />
          ))}
        </div>
      ) : (
        <ViewerMessage>
          <Loader size={22} className="animate-spin" aria-label="Opening the PDF" />
        </ViewerMessage>
      )}
    </div>
  );
}

interface PdfPageProps {
  doc: PDFDocumentProxy;
  number: number;
  scale: number;
  estimate: { width: number; height: number };
  root: React.RefObject<HTMLDivElement | null>;
  ref: (element: HTMLDivElement | null) => void;
}

/** One page, drawn while it is near the view and released when it is far from it. */
function PdfPage({ doc, number, scale, estimate, root, ref }: PdfPageProps) {
  const box = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root: root.current,
      rootMargin: RENDER_MARGIN,
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);

  useEffect(() => {
    if (!near || page) return;
    let active = true;
    doc
      .getPage(number)
      .then((loaded) => active && setPage(loaded))
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, [near, page, doc, number]);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !page || !near) return;
    // drawn at the screen's own pixel density, so text stays sharp on a high-DPI display
    const density = window.devicePixelRatio || 1;
    const viewport = page.getViewport({ scale: scale * density });
    element.width = Math.floor(viewport.width);
    element.height = Math.floor(viewport.height);
    let task: RenderTask | null = page.render({ canvas: element, viewport });
    task.promise
      .catch((caught) => {
        if ((caught as { name?: string })?.name !== "RenderingCancelledException") setFailed(true);
      })
      .finally(() => (task = null));
    return () => {
      task?.cancel();
    };
  }, [page, scale, near]);

  // far from the view, the drawing is let go: a long document at a high zoom would hold a lot of memory
  useEffect(() => {
    if (near || !canvas.current) return;
    canvas.current.width = 0;
    canvas.current.height = 0;
  }, [near]);

  const size = page ? page.getViewport({ scale }) : { width: estimate.width * scale, height: estimate.height * scale };
  return (
    <div
      ref={(element) => {
        box.current = element;
        ref(element);
      }}
      role="img"
      aria-label={`Page ${number}`}
      style={{ width: size.width, height: size.height }}
      className="relative shrink-0 overflow-hidden rounded-sm bg-white shadow-2xl">
      <canvas ref={canvas} className="block h-full w-full" />
      {failed && (
        <span className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-black/60">
          This page couldn't be shown.
        </span>
      )}
    </div>
  );
}
