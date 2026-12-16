import { useEffect, useId, useRef, useState } from "react";
import { ImagePlus, LoaderCircle, Upload, X } from "lucide-react";
import { MediaType, toApiErrorResponse, type IMedia } from "@refract-chat/sdk";
import { getAssetUrl, uploadMediaFile } from "../../lib/media";
import { filesFromDataTransfer } from "../../lib/attachments";
import { useInstanceConfig } from "../../hooks/useInstanceConfig";
import { Button } from "../ui/button";
import { ImageCropDialog, type ImageCropResult } from "../ImageCropDialog";

interface CalendarBannerInputProps {
  banner: IMedia | null;
  disabled?: boolean;
  onChange: (banner: (IMedia & { id: number }) | null) => void;
  onUploadingChange: (uploading: boolean) => void;
  onError: (message: string | null) => void;
}

const isImage = (file: File) =>
  file.type ? file.type.startsWith("image/") : /\.(avif|bmp|gif|jpe?g|png|webp|svg|tiff?|hei[cf])$/i.test(file.name);

/** A focus-scoped image input: pasting text elsewhere in the event form stays ordinary text. */
export function CalendarBannerInput({
  banner,
  disabled = false,
  onChange,
  onUploadingChange,
  onError,
}: CalendarBannerInputProps) {
  const input = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  // stops the upload in progress when it is cancelled or the form is discarded
  const request = useRef<AbortController | null>(null);
  // An uploaded banner is not served until an event uses it, so until then the
  // form shows the framed picture from this page's memory.
  const localPreview = useRef<string | null>(null);
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [framing, setFraming] = useState<File | null>(null);
  const { uploadLimits } = useInstanceConfig();
  const descriptionId = useId();
  const preview = getAssetUrl(banner);
  const locked = disabled || uploading || framing !== null;

  const releasePreview = () => {
    if (localPreview.current) URL.revokeObjectURL(localPreview.current);
    localPreview.current = null;
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // closing the form abandons an upload nobody will use
      request.current?.abort();
      releasePreview();
    };
  }, []);

  const choose = () => {
    if (!locked && !inFlight.current) input.current?.click();
  };

  const frameImage = (file: File | undefined) => {
    if (!file || locked || inFlight.current) return;
    if (!isImage(file)) {
      setFailed(true);
      onError("Choose an image for the event banner.");
      return;
    }
    setFailed(false);
    onError(null);
    setFraming(file);
  };

  const upload = async (file: File, { crop, preview }: ImageCropResult) => {
    if (inFlight.current) {
      URL.revokeObjectURL(preview);
      return;
    }
    inFlight.current = true;
    const controller = new AbortController();
    request.current = controller;
    setFraming(null);
    setUploading(true);
    setFailed(false);
    onUploadingChange(true);
    onError(null);
    let kept = false;
    try {
      // Send the original and its signed crop, so GIF/WebP animation survives.
      const result = await uploadMediaFile(MediaType.SERVER_BANNER, file, uploadLimits, {
        crop,
        signal: controller.signal,
      });
      if (mounted.current && !controller.signal.aborted) {
        releasePreview();
        localPreview.current = preview;
        kept = true;
        onChange({
          ...result.media,
          url: preview,
          filename: file.name,
          extension: null,
          size: file.size,
          createdAt: null,
        });
      }
    } catch (error) {
      // a cancelled upload is not a failure to report
      if (mounted.current && !controller.signal.aborted) {
        setFailed(true);
        onError(toApiErrorResponse(error).message || "Could not upload the banner. Try another image.");
      }
    } finally {
      if (!kept) URL.revokeObjectURL(preview);
      if (request.current === controller) request.current = null;
      inFlight.current = false;
      if (mounted.current) {
        setUploading(false);
        onUploadingChange(false);
      }
    }
  };

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">
        Banner <span className="font-normal text-muted-foreground">(optional)</span>
      </p>
      <input
        ref={input}
        type="file"
        accept="image/*"
        className="hidden"
        aria-label="Choose event banner image"
        disabled={locked}
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          frameImage(file);
        }}
      />
      <div
        role="group"
        aria-label="Event banner"
        aria-describedby={descriptionId}
        aria-disabled={locked}
        aria-busy={uploading}
        tabIndex={locked ? -1 : 0}
        data-testid="calendar-banner-dropzone"
        className={`relative overflow-hidden rounded-xl border-2 border-dashed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
          dragging ? "border-primary bg-primary/10" : "border-border bg-muted/30"
        } ${locked ? "cursor-default opacity-70" : "cursor-pointer hover:border-primary/60 hover:bg-muted/50"}`}
        onClick={choose}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
          event.preventDefault();
          choose();
        }}
        onPaste={(event) => {
          if (locked || inFlight.current) return;
          const file = filesFromDataTransfer(event.clipboardData).find(isImage);
          if (!file) return;
          event.preventDefault();
          event.stopPropagation();
          frameImage(file);
        }}
        onDragEnter={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          dragDepth.current++;
          if (!locked) setDragging(true);
        }}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = locked ? "none" : "copy";
        }}
        onDragLeave={(event) => {
          event.preventDefault();
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          dragDepth.current = 0;
          setDragging(false);
          if (locked || inFlight.current) return;
          const files = filesFromDataTransfer(event.dataTransfer);
          frameImage(files.find(isImage) ?? files[0]);
        }}>
        {preview && <img src={preview} alt="Event banner preview" className="aspect-[3/1] w-full object-contain" />}
        <div className="flex flex-col items-center gap-3 p-5 text-center">
          {!preview && <ImagePlus size={28} className="text-muted-foreground" aria-hidden="true" />}
          <div>
            <p className="text-sm font-medium">
              {dragging ? "Drop to upload banner" : preview ? "Replace banner image" : "Drop an image here"}
            </p>
            <p id={descriptionId} className="mt-1 text-xs text-muted-foreground">
              Click this area, choose an image, or focus here and paste an image.
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={locked}
              onClick={(event) => {
                event.stopPropagation();
                choose();
              }}>
              <Upload size={15} aria-hidden="true" /> Choose image
            </Button>
            {banner && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={locked}
                onClick={(event) => {
                  event.stopPropagation();
                  releasePreview();
                  onChange(null);
                  setFailed(false);
                  onError(null);
                }}>
                <X size={15} aria-hidden="true" /> Remove banner
              </Button>
            )}
          </div>
          <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
            {uploading ? (
              <>
                <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> Uploading banner…
              </>
            ) : failed ? (
              "Banner upload failed."
            ) : banner ? (
              "Banner ready"
            ) : (
              "One image. Adding a banner is optional."
            )}
          </p>
        </div>
      </div>
      {/* outside the area above: that is disabled while it uploads, and this must not be */}
      {uploading && (
        <div className="flex justify-center">
          <Button type="button" size="sm" variant="ghost" onClick={() => request.current?.abort()}>
            <X size={15} aria-hidden="true" /> Cancel upload
          </Button>
        </div>
      )}
      <ImageCropDialog
        file={framing}
        aspect={3}
        allowPadding
        title="Position event banner"
        onCancel={() => setFraming(null)}
        onConfirm={(result) => framing && void upload(framing, result)}
      />
    </div>
  );
}
