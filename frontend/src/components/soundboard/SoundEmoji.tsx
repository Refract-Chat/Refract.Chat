import { useSyncExternalStore, type ReactNode } from "react";
import { parseCustomEmojiKey } from "@refract-chat/sdk";

import { getAssetUrl } from "../../lib/media";
import { emojiStore } from "../../lib/stores/emojiStore";

/** Sound labels share the instance emoji catalogue, including packs hidden from the picker. */
export function SoundEmoji({ emoji, fallback = "🔊" }: { emoji: string | null; fallback?: ReactNode }) {
  const { byId } = useSyncExternalStore(emojiStore.subscribe, emojiStore.get);
  const customId = parseCustomEmojiKey(emoji ?? "");
  if (customId === null) return emoji || fallback;

  const custom = byId[customId];
  const src = custom && getAssetUrl(custom.media);
  if (!src) return fallback;

  return (
    <img
      src={src}
      alt={`:${custom.name}:`}
      title={`:${custom.name}:`}
      className="inline-block h-[1em] w-[1em] object-contain align-[-0.125em]"
    />
  );
}
