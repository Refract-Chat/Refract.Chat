import React, { useState } from "react";
import { Image } from "react-native";

import { emojiMedia, parseStatusEmoji } from "@refract-chat/sdk";

import { useSession } from "../contexts/SessionContext";
import { mediaSource } from "../lib/media";

/** The emoji of a custom status, standard or custom, drawn inside a Text; a custom one's name when its image is gone. */
export function StatusEmoji({ emoji, size }: { emoji: string; size: number }) {
  const { instanceUrl, token } = useSession();
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const custom = parseStatusEmoji(emoji);
  if (!custom) return <>{emoji}</>;

  const label = `:${custom.name}:`;
  const source = instanceUrl ? mediaSource(instanceUrl, token, emojiMedia(custom)) : null;
  if (!source || source.uri === failedUri) return <>{label}</>;
  return (
    <Image
      source={source}
      accessibilityLabel={label}
      resizeMode="contain"
      style={{ width: size, height: size }}
      onError={() => setFailedUri(source.uri ?? null)}
    />
  );
}

/** A custom status on one line of text: its emoji, then its message. */
export function CustomStatus({
  emoji,
  message,
  size,
}: {
  emoji: string | null | undefined;
  message: string | null | undefined;
  size: number;
}) {
  return (
    <>
      {emoji ? <StatusEmoji emoji={emoji} size={size} /> : null}
      {emoji && message ? " " : null}
      {message}
    </>
  );
}
