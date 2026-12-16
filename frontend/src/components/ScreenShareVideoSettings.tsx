import { useEffect, useState } from "react";
import { loadVoiceEngine } from "../lib/voice/loadEngine";
import type { ScreenShareQualitySettings } from "../contexts/LivekitContext";
import { SCREEN_SHARE_BITRATES, SCREEN_SHARE_DIMENSIONS } from "../lib/screenShare";
import {
  codecLabel,
  encodableCodecs,
  LIMITED_DECODE_CODECS,
  normalizeScreenShareCodec,
  resolveAutoCodec,
  type AutoCodec,
} from "../lib/screenShareCodec";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

const BASELINE_CODECS = encodableCodecs({ vp9: false, av1: false });

/**
 * The codecs this device can encode a share in. Asking needs the voice engine,
 * which a call has already loaded; before one, the baseline is offered until it has.
 */
function useEncodableCodecs() {
  const [encodable, setEncodable] = useState(BASELINE_CODECS);
  useEffect(() => {
    let current = true;
    loadVoiceEngine().then(
      ({ supportsVP9, supportsAV1 }) => {
        if (current) setEncodable(encodableCodecs({ vp9: supportsVP9(), av1: supportsAV1() }));
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, []);
  return encodable;
}

/** The same video choices before sharing and while adjusting a running stream. */
export function ScreenShareVideoSettings({
  value,
  onChange,
  maxBitrate,
  portalContainer,
  onSelectOpenChange,
  inline = false,
}: {
  value: ScreenShareQualitySettings;
  onChange: (settings: Partial<ScreenShareQualitySettings>) => void;
  maxBitrate: number;
  portalContainer?: HTMLElement | null;
  onSelectOpenChange?: (open: boolean) => void;
  inline?: boolean;
}) {
  const encodable = useEncodableCodecs();
  const [autoCodec, setAutoCodec] = useState<AutoCodec | null>(null);
  const [openChoice, setOpenChoice] = useState<string | null>(null);
  const codec = normalizeScreenShareCodec(value.codec);

  useEffect(() => {
    onSelectOpenChange?.(openChoice !== null);
  }, [openChoice, onSelectOpenChange]);

  useEffect(() => {
    let current = true;
    setAutoCodec(null);
    void resolveAutoCodec(
      {
        ...SCREEN_SHARE_DIMENSIONS[value.quality],
        frameRate: value.frameRate,
        bitrate: Math.min(SCREEN_SHARE_BITRATES[value.quality][value.frameRate], maxBitrate),
      },
      encodable,
    ).then((resolved) => {
      if (current) setAutoCodec(resolved);
    });
    return () => {
      current = false;
    };
  }, [value.quality, value.frameRate, maxBitrate, encodable]);

  const choices = [
    {
      label: "Quality",
      value: value.quality,
      options: ["720p", "1080p", "1440p"].map((quality) => ({ value: quality, label: quality.toUpperCase() })),
      change: (quality: string) => onChange({ quality: quality as ScreenShareQualitySettings["quality"] }),
    },
    {
      label: "Frame rate",
      value: String(value.frameRate),
      options: [
        { value: "30", label: "30 FPS" },
        { value: "60", label: "60 FPS" },
      ],
      change: (frameRate: string) => onChange({ frameRate: frameRate === "60" ? 60 : 30 }),
    },
    {
      label: "Encoder",
      value: codec,
      options: [
        {
          value: "auto",
          label: autoCodec
            ? `Automatic (${codecLabel(autoCodec.codec)}${autoCodec.hardware ? ", hardware" : ""})`
            : "Automatic",
        },
        ...encodable.map((codec) => ({ value: codec, label: codecLabel(codec) })),
      ],
      change: (codec: string) => onChange({ codec: normalizeScreenShareCodec(codec) }),
    },
  ];
  const capped = SCREEN_SHARE_BITRATES[value.quality][value.frameRate] > maxBitrate;
  return (
    <div className="space-y-2">
      <div className={inline ? "grid grid-cols-3 gap-2" : "space-y-3"}>
        {choices.map((choice) => (
          <div key={choice.label} className="min-w-0 space-y-1.5">
            <label className="text-xs text-foreground/70">{choice.label}</label>
            <Select
              value={choice.value}
              onValueChange={choice.change}
              open={openChoice === choice.label}
              onOpenChange={(open) =>
                setOpenChoice((current) => (open ? choice.label : current === choice.label ? null : current))
              }>
              <SelectTrigger
                aria-label={choice.label}
                className="h-10 w-full bg-foreground/5 border-foreground/15 text-foreground">
                <SelectValue />
              </SelectTrigger>
              <SelectContent portalContainer={portalContainer} className="bg-card border-foreground/15 text-foreground">
                {choice.options.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-foreground/60">
        {codec !== "auto" && LIMITED_DECODE_CODECS.has(codec)
          ? `Some viewers' devices can't decode ${codecLabel(codec)} and may see no picture.`
          : "Automatic uses a hardware H.264 encoder where this device has one, and VP8 otherwise."}
      </p>
      {capped && (
        <p className="text-[11px] text-foreground/60">
          This instance limits screen shares to {Number((maxBitrate / 1_000_000).toFixed(2))} Mbps, so fast-moving
          content may look softer at this quality.
        </p>
      )}
    </div>
  );
}
