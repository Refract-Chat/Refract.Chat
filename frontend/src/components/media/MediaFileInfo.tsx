import type { ReactNode } from "react";
import { Download, Loader } from "lucide-react";
import { cn } from "../ui/utils";

/** The name an attachment was uploaded with, and its size beneath. */
export function MediaFileName({ name, size, className }: { name: string; size: string; className?: string }) {
  return (
    <span className={cn("min-w-0 flex-1", className)}>
      <span title={name} className="line-clamp-2 text-sm text-white/90 [overflow-wrap:anywhere]">
        {name}
      </span>
      {size && <span className="block text-xs text-white/40">{size}</span>}
    </span>
  );
}

export function MediaDownloadButton({
  name,
  onDownload,
  downloading,
}: {
  name: string;
  onDownload: () => void;
  downloading?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={downloading}
      onClick={onDownload}
      aria-label={`Download ${name}`}
      title="Download"
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-white/70 transition-colors hover:bg-white/15 hover:text-white disabled:opacity-50">
      {downloading ? <Loader size={16} className="animate-spin" /> : <Download size={16} />}
    </button>
  );
}

interface MediaFileBarProps {
  icon: ReactNode;
  name: string;
  size: string;
  onDownload: () => void;
  downloading?: boolean;
}

/** An attachment's icon, name, size and download: shown under its media, or alone for any other file. */
export function MediaFileBar({ icon, name, size, onDownload, downloading }: MediaFileBarProps) {
  return (
    <div className="flex min-w-0 items-center gap-3 py-2 pl-3 pr-2 text-white/60">
      <span className="shrink-0">{icon}</span>
      <MediaFileName name={name} size={size} />
      <MediaDownloadButton name={name} onDownload={onDownload} downloading={downloading} />
    </div>
  );
}

/**
 * The card every attachment is shown in: its media, if any, over the file bar.
 * With media, the media decides the width and a long name wraps to fit it.
 */
export function MediaFrame({
  children,
  className,
  ...bar
}: MediaFileBarProps & { children?: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "inline-flex min-w-60 max-w-full flex-col overflow-hidden rounded-lg border border-white/20 bg-white/10",
        !children && "w-[24rem]",
        className,
      )}>
      {children}
      {children ? (
        <div className="w-0 min-w-full border-t border-white/10">
          <MediaFileBar {...bar} />
        </div>
      ) : (
        <MediaFileBar {...bar} />
      )}
    </div>
  );
}
