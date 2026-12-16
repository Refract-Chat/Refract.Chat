import React, { useEffect, useRef, useState } from "react";
import { Image, Pressable, View, type ImageURISource } from "react-native";

import type { IMedia } from "@refract-chat/sdk";

import { useSession } from "../contexts/SessionContext";
import { useCacheOwner } from "../hooks/useCacheOwner";
import { makeStyles } from "../contexts/ThemeContext";
import { cachedAttachmentUri } from "../lib/media";
import { radius } from "../theme";

interface AttachmentImageProps {
  media: IMedia;
  width: number;
  height: number;
  onOpen: (source: ImageURISource) => void;
  onLongPress?: () => void;
  /** the picture couldn't be fetched or shown */
  onError: () => void;
}

/**
 * A picture attached to a message. It's fetched with the session and shown
 * from this phone (see `cachedAttachmentUri`), so the full-screen viewer gets
 * a local file too, and the session never travels in navigation params.
 */
export function AttachmentImage({ media, width, height, onOpen, onLongPress, onError }: AttachmentImageProps) {
  const styles = useStyles();
  const { token } = useSession();
  const owner = useCacheOwner();
  const [uri, setUri] = useState<string | null>(null);
  // the latest handler, without fetching again whenever the message re-renders
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const { url, extension } = media;
  useEffect(() => {
    if (!owner) return;
    let cancelled = false;
    cachedAttachmentUri(owner, token, { url, extension })
      .then((local) => {
        if (!cancelled) setUri(local);
      })
      .catch((caught) => {
        if (cancelled) return;
        console.warn("couldn't fetch an attachment", caught);
        onErrorRef.current();
      });
    return () => {
      cancelled = true;
    };
  }, [owner, token, url, extension]);

  const box = [styles.box, { width, height }];
  return (
    <Pressable
      onPress={uri ? () => onOpen({ uri }) : undefined}
      onLongPress={onLongPress}
      accessibilityLabel={media.filename ?? "Image"}>
      {uri ? (
        <Image source={{ uri }} resizeMode="contain" style={box} onError={() => onErrorRef.current()} />
      ) : (
        // the picture's space, held while it arrives
        <View style={box} />
      )}
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  box: {
    maxWidth: "100%",
    marginTop: 4,
    borderRadius: radius.xl,
    backgroundColor: colors.panel,
  },
}));
