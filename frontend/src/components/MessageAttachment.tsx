import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { api, type IMedia } from "@refract-chat/sdk";
import { Copy, Download, FileIcon, FileText, ImageIcon, Loader, Maximize2 } from "lucide-react";
import { useAuth } from "../contexts/AuthContext";
import { attachmentKind, formatFileSize, isPdfAttachment, playableMimeType, previewsInline } from "../lib/attachments";
import { copyImageToClipboard } from "../lib/clipboard";
import { ImageViewer } from "./ImageViewer";
import { AudioPlayer } from "./media/AudioPlayer";
import { MediaFrame } from "./media/MediaFileInfo";
import { VideoPlayer } from "./media/VideoPlayer";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "./ui/context-menu";

// pdf.js is a large download, fetched the first time someone opens a PDF
const PdfViewer = lazy(() => import("./PdfViewer"));

/**
 * Images, and videos that are not too large, load as they scroll into view
 * and show in place; other files load on demand. Everything is fetched with
 * the session like any attachment, so it cannot simply be pointed at. A video
 * too large to preview, and audio, play in place once asked to. One the browser
 * cannot play is offered as a download instead. Each shows its name, size and
 * a download, and keeps its size while it loads. Automatic previews are released
 * outside the viewport; an open viewer or playing media keeps its source alive.
 */
export function MessageAttachment({ attachment }: { attachment: IMedia }) {
  const { token } = useAuth();
  const element = useRef<HTMLDivElement>(null);
  const downloads = useRef(new Set<string>());
  const activeDownload = useRef<AbortController | null>(null);
  const [visible, setVisible] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const previewRef = useRef<string | null>(null);
  previewRef.current = preview;
  const [previewReady, setPreviewReady] = useState(false);
  const [reservedSize, setReservedSize] = useState<{ width: number; height: number } | null>(null);
  const [activePlayback, setActivePlayback] = useState(false);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const [viewerOpen, setViewerOpen] = useState(false);
  // a downloaded video or audio file, ready to play
  const [playUrl, setPlayUrl] = useState<string | null>(null);
  // the browser refused to play it: a format or codec it has no decoder for
  const [unplayable, setUnplayable] = useState(false);
  // a PDF open in the viewer, and its downloaded copy, held only while it is open
  const [pdfOpen, setPdfOpen] = useState(false);
  const [pdfData, setPdfData] = useState<Blob | null>(null);
  const [pdfFailed, setPdfFailed] = useState(false);
  const pdfDownload = useRef<AbortController | null>(null);
  const kind = attachmentKind(attachment.extension);
  const isImage = kind === "image";
  const isVideo = kind === "video";
  const isPdf = kind === "file" && isPdfAttachment(attachment.extension);
  const loadsWhenVisible = previewsInline(kind, attachment.size) && !unplayable;
  const needsPreview = loadsWhenVisible && (visible || viewerOpen || activePlayback);
  const displayName = attachment.filename || "attachment";
  const size = typeof attachment.size === "number" ? formatFileSize(attachment.size) : "";

  useEffect(() => {
    if (!loadsWhenVisible || !element.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting && isImage && previewRef.current && element.current) {
          // Keep both dimensions: a narrower placeholder can move another
          // attachment onto its row, changing visibility and repeatedly
          // releasing and reloading previews around a wrap breakpoint.
          const { width, height } = element.current.getBoundingClientRect();
          setReservedSize({ width, height });
        }
        setVisible(entry.isIntersecting);
      },
      {
        // A viewport root is clipped by the chat scroller before rootMargin
        // applies. Use the scroller so nearby pending previews keep their
        // 100px loading buffer when the reader moves a little above them.
        root: element.current.closest("[data-message-scroll]"),
        rootMargin: "100px",
      },
    );
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [loadsWhenVisible, isImage]);

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setPreview(null);
    setPreviewReady(false);
    setError(false);
    setLoading(false);
    if (needsPreview && token && attachment.url) {
      setLoading(true);
      api.media
        .downloadAttachment(attachment.url, controller.signal)
        .then((blob) => {
          if (controller.signal.aborted) return;
          // the server sends some video types as octet-stream, which a video element refuses
          const type = isVideo ? (playableMimeType(attachment.extension) ?? blob.type) : blob.type;
          objectUrl = URL.createObjectURL(blob.type === type ? blob : new Blob([blob], { type }));
          setPreview(objectUrl);
        })
        .catch(() => {
          if (!controller.signal.aborted) setError(true);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [attachment.url, attachment.extension, needsPreview, isVideo, token, retry]);

  useEffect(
    () => () => {
      activeDownload.current?.abort();
      downloads.current.forEach((url) => URL.revokeObjectURL(url));
      downloads.current.clear();
    },
    [token, attachment.url],
  );

  // a player's copy goes with the attachment it was made for
  useEffect(() => {
    setPlayUrl(null);
    setUnplayable(false);
    setActivePlayback(false);
    closePdf();
  }, [token, attachment.url]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => pdfDownload.current?.abort(), []);

  // Fetched with the session each time it is opened, like a download, and let go
  // when the viewer closes: access is checked again, and a large file is not kept.
  const openPdfViewer = async () => {
    if (!token || !attachment.url) return;
    setPdfOpen(true);
    if (pdfData || pdfDownload.current) return;
    const controller = new AbortController();
    pdfDownload.current = controller;
    setPdfFailed(false);
    try {
      const blob = await api.media.downloadAttachment(attachment.url, controller.signal);
      if (!controller.signal.aborted) setPdfData(blob);
    } catch {
      if (!controller.signal.aborted) setPdfFailed(true);
    } finally {
      if (pdfDownload.current === controller) pdfDownload.current = null;
    }
  };
  function closePdf() {
    pdfDownload.current?.abort();
    pdfDownload.current = null;
    setPdfOpen(false);
    setPdfData(null);
    setPdfFailed(false);
  }
  useEffect(() => () => void (playUrl && URL.revokeObjectURL(playUrl)), [playUrl]);

  // The media element turned the file down. Its downloaded copy is released (a
  // preview's too, as an unplayable file no longer loads when visible) and the
  // file is offered as a download instead.
  const refusePlayback = () => {
    setUnplayable(true);
    setPlayUrl(null);
  };

  const play = async () => {
    if (!token || !attachment.url || activeDownload.current || playUrl) return;
    const controller = new AbortController();
    activeDownload.current = controller;
    setLoading(true);
    setError(false);
    try {
      const blob = await api.media.downloadAttachment(attachment.url, controller.signal);
      if (controller.signal.aborted) return;
      const type = playableMimeType(attachment.extension) ?? blob.type;
      setPlayUrl(URL.createObjectURL(blob.type === type ? blob : new Blob([blob], { type })));
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (activeDownload.current === controller) activeDownload.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  const download = async () => {
    if (!token || !attachment.url || activeDownload.current) return;
    const controller = new AbortController();
    activeDownload.current = controller;
    setLoading(true);
    setError(false);
    try {
      // Recheck authorization on every download, even when a preview already exists.
      const blob = await api.media.downloadAttachment(attachment.url, controller.signal);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      downloads.current.add(url);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = displayName;
      anchor.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
        downloads.current.delete(url);
      }, 1000);
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (activeDownload.current === controller) activeDownload.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  // the preview is already on screen, so copying it discloses nothing new
  const copyImage = () => {
    if (!preview) return;
    return copyImageToClipboard(() => fetch(preview).then((response) => response.blob()));
  };

  return (
    <div
      ref={element}
      className="min-w-0 max-w-full"
      style={
        isImage && !previewReady && reservedSize
          ? { width: reservedSize.width, minHeight: reservedSize.height }
          : undefined
      }
      onPlayCapture={() => setActivePlayback(true)}
      onPauseCapture={() => setActivePlayback(false)}
      onEndedCapture={() => setActivePlayback(false)}>
      {isImage && preview ? (
        <MediaFrame
          icon={<ImageIcon size={18} />}
          name={displayName}
          size={size}
          onDownload={() => void download()}
          downloading={loading}
          className="max-w-80">
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <button
                type="button"
                onClick={() => setViewerOpen(true)}
                aria-label={`Open ${displayName}`}
                // a tiny image still gets an area to click
                className="flex min-h-20 items-center justify-center bg-black/20">
                <img
                  src={preview}
                  alt={displayName}
                  decoding="async"
                  onLoad={() => setPreviewReady(true)}
                  className="max-h-64 max-w-full cursor-zoom-in object-cover hover:brightness-90 transition-all"
                />
              </button>
            </ContextMenuTrigger>
            <ContextMenuContent className="w-48">
              <ContextMenuItem onClick={() => void copyImage()} className="cursor-pointer">
                <Copy size={16} />
                Copy image
              </ContextMenuItem>
              <ContextMenuItem onClick={() => setViewerOpen(true)} className="cursor-pointer">
                <Maximize2 size={16} />
                Open image
              </ContextMenuItem>
              <ContextMenuItem onClick={() => void download()} className="cursor-pointer">
                <Download size={16} />
                Download
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
          <ImageViewer
            open={viewerOpen}
            onOpenChange={setViewerOpen}
            src={preview}
            name={displayName}
            sizeLabel={size}
            onDownload={() => void download()}
            onCopy={() => void copyImage()}
            downloading={loading}
          />
        </MediaFrame>
      ) : isImage ? (
        <button
          type="button"
          disabled={loading}
          onClick={() => setRetry((value) => value + 1)}
          className="inline-flex min-w-0 max-w-full items-center gap-2 rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-xs text-white/80 hover:bg-white/20 transition-colors">
          {loading ? (
            <Loader size={14} className="shrink-0 animate-spin" />
          ) : (
            <FileIcon size={14} className="shrink-0" />
          )}
          <span className="min-w-0 [overflow-wrap:anywhere]">{displayName}</span>
          {size && <span className="text-white/40">· {size}</span>}
        </button>
      ) : isVideo ? (
        // a preview shows its first frame and waits; one fetched by pressing Play plays
        <VideoPlayer
          src={unplayable ? null : (preview ?? playUrl)}
          name={displayName}
          size={size}
          autoPlay={!preview}
          loading={loading}
          unplayable={unplayable}
          onRequestPlay={() => void play()}
          onError={refusePlayback}
          onDownload={() => void download()}
        />
      ) : kind === "audio" ? (
        <AudioPlayer
          src={unplayable ? null : playUrl}
          name={displayName}
          size={size}
          loading={loading}
          unplayable={unplayable}
          onRequestPlay={() => void play()}
          onError={refusePlayback}
          onDownload={() => void download()}
        />
      ) : isPdf ? (
        <MediaFrame
          icon={<FileText size={18} />}
          name={displayName}
          size={size}
          onDownload={() => void download()}
          downloading={loading}
          className="w-[24rem]">
          <button
            type="button"
            onClick={() => void openPdfViewer()}
            aria-label={`Open ${displayName}`}
            className="flex h-24 w-full items-center justify-center gap-2 bg-black/20 text-sm text-white/75 transition-colors hover:bg-black/30 hover:text-white">
            <FileText size={26} className="text-white/55" />
            Open PDF
          </button>
          {pdfOpen && (
            <Suspense
              fallback={
                <div
                  role="status"
                  className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 text-white/70">
                  <Loader size={22} className="animate-spin" aria-label="Opening the PDF" />
                </div>
              }>
              <PdfViewer
                open
                onOpenChange={(open) => !open && closePdf()}
                data={pdfData}
                failed={pdfFailed}
                name={displayName}
                sizeLabel={size}
                onDownload={() => void download()}
                downloading={loading}
              />
            </Suspense>
          )}
        </MediaFrame>
      ) : (
        <MediaFrame
          icon={<FileIcon size={18} />}
          name={displayName}
          size={size}
          onDownload={() => void download()}
          downloading={loading}
        />
      )}
      {error && (
        <p role="alert" className="text-xs text-rose-300">
          This attachment could not be loaded. You may no longer have access. Try again.
        </p>
      )}
    </div>
  );
}
