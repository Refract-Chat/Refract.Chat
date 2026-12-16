import { useCallback, useEffect, useRef } from "react";
import { findNodeHandle, type TextInputInstance } from "react-native";

import {
  addNativeImagePasteListener,
  bindNativeImagePaste,
  hasNativeImagePaste,
  unbindNativeImagePaste,
} from "../../modules/native-image-paste";
import type { PickedFile } from "../lib/attachments";

const MAX_BIND_ATTEMPTS = 3;
const BIND_RETRY_MS = 100;

function inputNotReady(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const failure = error as { code?: string; message?: string };
  return (
    failure.code === "ERR_NATIVE_IMAGE_PASTE_VIEW" ||
    !!failure.message?.includes("The message input is not mounted for native image paste")
  );
}

/** Bind after the native input has laid out, when Fabric has mounted its multiline text view. */
export function useNativeImagePaste({
  inputRef,
  enabled,
  onPaste,
  onError,
}: {
  inputRef: React.RefObject<TextInputInstance | null>;
  enabled: boolean;
  onPaste: (files: PickedFile[]) => void;
  onError: (message: string) => void;
}): () => void {
  const callbacks = useRef({ onPaste, onError });
  callbacks.current = { onPaste, onError };
  const readyTag = useRef<number | null>(null);
  const requestBind = useRef<(() => void) | null>(null);
  // Cleanup for an old pending bind must finish before a new conversation
  // binds the same native tag, otherwise late cleanup would remove its hooks.
  const nativeQueue = useRef<Promise<unknown>>(Promise.resolve());
  const onInputReady = useCallback(() => {
    readyTag.current = findNodeHandle(inputRef.current) ?? null;
    requestBind.current?.();
  }, [inputRef]);

  useEffect(() => {
    if (!enabled || !hasNativeImagePaste) return;
    let active = true;
    let reactTag: number | null = null;
    let attachedTag: number | null = null;
    let binding = false;
    let complete = false;
    let attempts = 0;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
      const result = nativeQueue.current.then(operation);
      nativeQueue.current = result.catch(() => undefined);
      return result;
    };
    const release = async () => {
      if (attachedTag === null) return;
      const tag = attachedTag;
      attachedTag = null;
      await unbindNativeImagePaste(tag).catch(() => undefined);
    };
    const subscription = addNativeImagePasteListener((event) => {
      if (!active || event.reactTag !== reactTag) return;
      if (event.error) callbacks.current.onError(event.error);
      if (event.files?.length) {
        callbacks.current.onPaste(event.files.map((file) => ({ ...file, isImage: true })));
      }
    });
    const bind = () => {
      if (!active || binding || complete || retry !== null) return;
      const tag = findNodeHandle(inputRef.current) ?? null;
      if (tag === null || readyTag.current !== tag) return;
      reactTag = tag;
      binding = true;
      attempts++;
      void enqueue(async () => {
        if (!active) return;
        await bindNativeImagePaste(tag);
        attachedTag = tag;
        if (!active) await release();
      })
        .then(() => {
          if (active) complete = true;
        })
        .catch((error: unknown) => {
          if (!active) return;
          if (inputNotReady(error) && attempts < MAX_BIND_ATTEMPTS) {
            retry = setTimeout(() => {
              retry = null;
              bind();
            }, BIND_RETRY_MS);
            return;
          }
          complete = true;
          console.warn("Couldn't attach native image paste to the message input", error);
          callbacks.current.onError("Image paste isn't available. Use + to attach a photo.");
        })
        .finally(() => {
          binding = false;
        });
    };
    requestBind.current = bind;
    // A focus/layout event can precede the effect; retain that readiness signal.
    bind();
    return () => {
      active = false;
      if (requestBind.current === bind) requestBind.current = null;
      if (retry !== null) clearTimeout(retry);
      subscription?.remove();
      void enqueue(release);
    };
  }, [enabled, inputRef]);

  return onInputReady;
}
