import { useState } from "react";
import { emojiMedia, parseStatusEmoji, type MessageEmoji } from "@refract-chat/sdk";

import { getAssetUrl } from "../lib/media";

/** A custom emoji named by its image, from any instance; its name when the image is gone. */
export function PortableEmoji({ emoji, className }: { emoji: MessageEmoji; className: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const src = getAssetUrl(emojiMedia(emoji));
  const label = `:${emoji.name}:`;
  if (!src || failedUrl === src) return <span>{label}</span>;
  return (
    <img src={src} alt={label} title={label} loading="lazy" className={className} onError={() => setFailedUrl(src)} />
  );
}

/** The emoji of a custom status, standard or custom, at the size of the text around it. */
export function StatusEmoji({ emoji }: { emoji: string }) {
  const custom = parseStatusEmoji(emoji);
  if (!custom) return emoji;
  return (
    <PortableEmoji emoji={custom} className="inline-block h-[1.25em] w-[1.25em] object-contain align-text-bottom" />
  );
}
