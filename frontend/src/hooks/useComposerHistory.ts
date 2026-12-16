import { useLayoutEffect, useRef, type RefObject } from "react";
import { EditorHistory, type EditorSnapshot } from "../lib/editorHistory";
import { getComposerSelection, serializeComposer } from "../lib/richComposer";

/** Keep history in message-text coordinates; rich-node rebuilds destroy native history. */
export function useComposerHistory<Metadata = unknown>({
  value,
  scope,
  editorRef,
  disabled,
  captureMetadata,
  onRestore,
}: {
  value: string;
  scope: number | undefined;
  editorRef: RefObject<HTMLElement | null>;
  disabled: boolean;
  /** Immutable editor state that must follow its text through undo and redo. */
  captureMetadata?: () => Metadata;
  onRestore: (snapshot: EditorSnapshot<Metadata>) => void;
}) {
  const historyRef = useRef<EditorHistory<Metadata> | null>(null);
  const metadataRef = useRef<Metadata | undefined>(undefined);
  const textRef = useRef(value);
  const scopeRef = useRef(scope);
  const beforeRef = useRef<EditorSnapshot<Metadata> | null>(null);
  const compositionRef = useRef<EditorSnapshot<Metadata> | null>(null);
  if (!historyRef.current) {
    historyRef.current = new EditorHistory({ text: value, start: value.length, end: value.length });
  }
  const history = historyRef.current;
  const capture = (): EditorSnapshot<Metadata> => ({
    text: textRef.current,
    metadata: metadataRef.current,
    ...(editorRef.current
      ? getComposerSelection(editorRef.current)
      : { start: textRef.current.length, end: textRef.current.length }),
  });

  // Parent replacements (sending, loading a different draft or editing another
  // conversation) establish a new baseline rather than undoing into that draft.
  useLayoutEffect(() => {
    if (textRef.current === value && scopeRef.current === scope) return;
    textRef.current = value;
    scopeRef.current = scope;
    beforeRef.current = null;
    compositionRef.current = null;
    metadataRef.current = undefined;
    history.reset({ text: value, start: value.length, end: value.length });
  }, [value, scope, history]);

  const record = (next: EditorSnapshot<Metadata>, kind = "command", before?: EditorSnapshot<Metadata>) => {
    const after = { ...next, metadata: captureMetadata?.() };
    const previous = before
      ? { ...before, metadata: before.metadata ?? metadataRef.current }
      : (beforeRef.current ?? capture());
    if (!compositionRef.current) history.record(previous, after, kind);
    beforeRef.current = null;
    metadataRef.current = after.metadata;
    textRef.current = next.text;
  };
  const restore = (direction: "undo" | "redo") => {
    if (disabled || compositionRef.current) return;
    const current = beforeRef.current ?? capture();
    const next = history[direction](current);
    beforeRef.current = null;
    if (!next) {
      onRestore(current);
      return;
    }
    textRef.current = next.text;
    metadataRef.current = next.metadata;
    onRestore(next);
  };
  const callbacks = useRef({ capture, restore, onRestore, disabled, captureMetadata });
  callbacks.current = { capture, restore, onRestore, disabled, captureMetadata };

  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    // React's synthetic beforeInput does not expose every native inputType,
    // including undo from the browser/desktop Edit menu.
    const beforeInput = (event: InputEvent) => {
      if (callbacks.current.disabled) return;
      if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
        beforeRef.current = callbacks.current.capture();
        if (event.cancelable) {
          event.preventDefault();
          callbacks.current.restore(event.inputType === "historyUndo" ? "undo" : "redo");
        }
      } else {
        beforeRef.current = callbacks.current.capture();
      }
    };
    const startComposition = () => {
      compositionRef.current = callbacks.current.capture();
      history.breakGroup();
    };
    const endComposition = () => {
      const before = compositionRef.current;
      compositionRef.current = null;
      beforeRef.current = null;
      if (!before) return;
      const next = {
        text: serializeComposer(editor),
        ...getComposerSelection(editor),
        metadata: callbacks.current.captureMetadata?.(),
      };
      history.record(before, next, "composition");
      textRef.current = next.text;
      metadataRef.current = next.metadata;
      callbacks.current.onRestore(next);
    };
    editor.addEventListener("beforeinput", beforeInput);
    editor.addEventListener("compositionstart", startComposition);
    editor.addEventListener("compositionend", endComposition);
    return () => {
      editor.removeEventListener("beforeinput", beforeInput);
      editor.removeEventListener("compositionstart", startComposition);
      editor.removeEventListener("compositionend", endComposition);
    };
  }, [editorRef, history]);

  return {
    record,
    capture,
    undo: () => restore("undo"),
    redo: () => restore("redo"),
    breakGroup: () => history.breakGroup(),
    canUndo: textRef.current === value && scopeRef.current === scope && history.canUndo,
    canRedo: textRef.current === value && scopeRef.current === scope && history.canRedo,
  };
}
