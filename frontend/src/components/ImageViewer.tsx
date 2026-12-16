import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Copy, Download, Loader, X } from "lucide-react";
import { usePanZoom } from "../hooks/usePanZoom";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "./ui/context-menu";
import { cn } from "./ui/utils";

interface ImageViewerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  src: string;
  name: string;
  sizeLabel?: string;
  onDownload: () => void;
  onCopy: () => void;
  downloading?: boolean;
}

const toolbarButton =
  "inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white/80 transition-colors hover:bg-black/70 hover:text-white disabled:opacity-50";

/**
 * An image at the largest size the window allows. The wheel (or a pinch) zooms
 * in on it, and a zoomed image can be dragged. Clicking outside the image, or
 * Escape, closes it.
 */
export function ImageViewer({
  open,
  onOpenChange,
  src,
  name,
  sizeLabel,
  onDownload,
  onCopy,
  downloading,
}: ImageViewerProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/85" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onClick={(event) => {
            // the content covers the window; only the image and toolbar keep it open
            if (event.target === event.currentTarget) onOpenChange(false);
          }}
          className="data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 fixed inset-0 z-50 flex flex-col items-center gap-3 p-6 outline-none">
          <div className="flex w-full max-w-[92vw] shrink-0 items-center gap-3">
            <div className="min-w-0 flex-1 text-white">
              <DialogPrimitive.Title className="truncate text-sm font-medium">{name}</DialogPrimitive.Title>
              {sizeLabel ? <p className="text-xs text-white/50">{sizeLabel}</p> : null}
            </div>
            <button type="button" onClick={onCopy} className={toolbarButton} aria-label="Copy image" title="Copy image">
              <Copy size={16} />
            </button>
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
          <ZoomableImage src={src} name={name} onClose={() => onOpenChange(false)} onCopy={onCopy} />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

// Mounted with the dialog's content, so every opening starts fitted to the window.
function ZoomableImage({
  src,
  name,
  onClose,
  onCopy,
}: {
  src: string;
  name: string;
  onClose: () => void;
  onCopy: () => void;
}) {
  const pan = usePanZoom();
  return (
    <div
      ref={pan.stageRef}
      {...pan.stageProps}
      onClick={(event) => {
        // the stage covers the window around the image; a drag that ends there is not a click
        if (event.target === event.currentTarget && !pan.wasDragged()) onClose();
      }}
      className={cn(
        "flex min-h-0 w-full flex-1 touch-none items-center justify-center overflow-hidden",
        pan.zoomed && "cursor-grab active:cursor-grabbing",
      )}>
      <div ref={pan.contentRef} style={pan.contentStyle}>
        <ContextMenu>
          <ContextMenuTrigger asChild onContextMenu={(event) => event.stopPropagation()}>
            <img
              src={src}
              alt={name}
              draggable={false}
              className="max-h-[calc(100vh-7rem)] max-w-[92vw] rounded-lg object-contain shadow-2xl select-none"
            />
          </ContextMenuTrigger>
          <ContextMenuContent className="w-48">
            <ContextMenuItem onSelect={onCopy} className="cursor-pointer">
              <Copy size={16} />
              Copy image
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </div>
    </div>
  );
}
