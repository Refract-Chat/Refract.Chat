import { useMemo, useRef, useState, type MouseEvent, type ReactElement, type RefObject } from "react";
import {
  ClipboardPaste,
  ClipboardType,
  Copy,
  EyeOff,
  Languages,
  Link,
  Redo2,
  Scissors,
  SendHorizontal,
  TextSelect,
  Undo2,
} from "lucide-react";
import { toast } from "sonner";
import { SPELLCHECK_LANGUAGES, type ISpellcheckLanguage } from "@refract-chat/sdk";

import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "./ui/context-menu";
import { copyToClipboard, pastedText } from "../lib/clipboard";
import { readClipboardForPaste } from "../lib/clipboardPaste";
import { electronAPI } from "../lib/electron";
import { parseLinks, wrapSpoiler, type MessageLink } from "../lib/messageMarkdown";
import { composerRange, getComposerSelection, setComposerSelection } from "../lib/richComposer";
import type { Speller } from "../lib/spellchecker";
import { resolveSpellcheckLanguage, SPELLCHECK_LANGUAGE_LABELS, type CheckableWord } from "../lib/spelling";

type TextRange = { start: number; end: number };

/** What the menu acts on, fixed when it opens: focus moves into the menu, and the selection with it. */
interface MenuTarget {
  selection: TextRange;
  word: CheckableWord | null;
  /** null while the spellcheck worker works them out */
  suggestions: string[] | null;
  /** the url under the pointer, which the sent message will link */
  link: MessageLink | null;
}

export interface SpellcheckChange {
  spellcheck?: boolean;
  /** undefined goes back to following the browser's language */
  spellcheckLanguage?: ISpellcheckLanguage;
}

interface ComposerContextMenuProps {
  /** the editable itself */
  children: ReactElement;
  editorRef: RefObject<HTMLElement | null>;
  value: string;
  disabled: boolean;
  misspellings: CheckableWord[];
  speller: Speller | null;
  spellcheck: boolean;
  /** the saved choice; absent follows the browser */
  spellcheckLanguage: ISpellcheckLanguage | undefined;
  onSpellcheckChange: (change: SpellcheckChange) => void;
  /** replace the text from `start` to `end`, leaving the caret after the new text */
  onReplace: (start: number, end: number, text: string) => void;
  /** files pasted from the menu in a browser; absent where nothing can be attached */
  onPasteFiles?: (files: File[]) => void;
  onPasteAndSend: (start: number, end: number, text: string) => void;
  sendDisabled: boolean;
  /** called just before the desktop app pastes as plain text, so the paste handler skips files */
  onPlainPaste: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
const MOD = isMac ? "⌘" : "Ctrl+";
const PLAIN_PASTE_SHORTCUT = isMac ? "⌥⇧⌘V" : "Ctrl+Shift+V";

function isPointOver(range: Range, x: number, y: number): boolean {
  return Array.from(range.getClientRects()).some(
    (rect) => x >= rect.left - 1 && x <= rect.right + 1 && y >= rect.top - 1 && y <= rect.bottom + 1,
  );
}

/**
 * The composer's right-click menu: corrections for a misspelt word, the
 * clipboard (with a url's "Copy link"), spoilers, and the spellchecker's own
 * settings.
 *
 * It replaces the browser's menu, whose spelling suggestions a page cannot
 * read, and gives the desktop app a menu at all. On touch-only devices the
 * system's own long-press menu is left alone.
 *
 * Every action puts the selection back as it was when the menu opened before
 * acting on it. Cut and copy then run the browser's own commands inside the
 * click, so the clipboard gets exactly what ctrl+x and ctrl+c would put there.
 * Paste is the one a page cannot run itself: the desktop app pastes for it,
 * and a browser asks to read the clipboard instead.
 */
export function ComposerContextMenu({
  children,
  editorRef,
  value,
  disabled,
  misspellings,
  speller,
  spellcheck,
  spellcheckLanguage,
  onSpellcheckChange,
  onReplace,
  onPasteFiles,
  onPasteAndSend,
  sendDisabled,
  onPlainPaste,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
}: ComposerContextMenuProps) {
  const [target, setTarget] = useState<MenuTarget | null>(null);
  // whether the menu closed because an item ran, or because focus went elsewhere
  const actedRef = useRef(false);
  const leftRef = useRef(false);
  const historySelectionRef = useRef<TextRange | null>(null);
  const openRef = useRef(false);

  const touchOnly = useMemo(
    () => typeof window !== "undefined" && !!window.matchMedia?.("(hover: none) and (pointer: coarse)").matches,
    [],
  );
  const automaticLanguage = useMemo(
    () => resolveSpellcheckLanguage(undefined, typeof navigator === "undefined" ? [] : navigator.languages),
    [],
  );

  const handleContextMenu = (event: MouseEvent) => {
    const editor = editorRef.current;
    if (!editor) return;

    const selection = getComposerSelection(editor);
    // the range under the pointer, or, from the keyboard's menu key, the one the caret is in
    const under = <T extends TextRange>(candidates: T[]) =>
      candidates.find((candidate) =>
        isPointOver(composerRange(editor, candidate.start, candidate.end), event.clientX, event.clientY),
      ) ??
      (selection.start === selection.end
        ? candidates.find((candidate) => candidate.start < selection.start && selection.start < candidate.end)
        : undefined) ??
      null;
    const word = under(misspellings);

    actedRef.current = false;
    leftRef.current = false;
    historySelectionRef.current = null;
    setTarget({
      selection,
      word,
      suggestions: word && speller ? null : [],
      link: under(parseLinks(value)),
    });
    if (!word || !speller) return;
    speller.suggest(word.word).then(
      (suggestions) => setTarget((held) => (held?.word === word ? { ...held, suggestions } : held)),
      () => setTarget((held) => (held?.word === word ? { ...held, suggestions: [] } : held)),
    );
  };

  /** Focus the composer with `selection` selected; the editor, or null when it has gone. */
  const restore = (selection: TextRange | undefined = target?.selection) => {
    const editor = editorRef.current;
    if (!editor || !selection) return null;
    editor.focus({ preventScroll: true });
    setComposerSelection(editor, selection.start, selection.end);
    return editor;
  };

  const act = (action: () => void) => () => {
    actedRef.current = true;
    action();
  };

  const restoreHistory = (action: () => void) => {
    const editor = restore();
    if (!editor) return;
    action();
    // Closing the menu can move focus after onSelect. Preserve the selection
    // restored by history rather than the selection from when the menu opened.
    historySelectionRef.current = getComposerSelection(editor);
  };

  const replaceWord = (suggestion: string) => {
    const word = target?.word;
    // the text moved under the menu: the word is no longer where it was
    if (!word || value.slice(word.start, word.end) !== word.word) return;
    restore();
    onReplace(word.start, word.end, suggestion);
  };

  const runEditCommand = (command: "cut" | "copy") => {
    if (!restore()) return;
    if (!document.execCommand(command)) {
      toast.error(`Couldn't ${command} that. Press ${MOD}${command === "cut" ? "X" : "C"} instead.`);
    }
  };

  const paste = async (plainText: boolean) => {
    const selection = target?.selection;
    if (!selection || !restore(selection)) return;

    // the desktop app runs a real paste, which the composer's paste handler
    // takes from there - including files copied in the file manager
    if (electronAPI.canPasteClipboard()) {
      if (plainText) onPlainPaste();
      electronAPI.pasteClipboard(plainText);
      return;
    }

    try {
      const { files, text } = await readClipboardForPaste(navigator.clipboard, !plainText && !!onPasteFiles);
      if (files.length > 0 && onPasteFiles) {
        onPasteFiles(files);
        return;
      }
      if (text) onReplace(selection.start, selection.end, pastedText(text));
    } catch {
      // refused, or a browser without clipboard reading; the keyboard always works
      toast.error(
        `This browser didn't allow pasting from the menu. Press ${plainText ? PLAIN_PASTE_SHORTCUT : `${MOD}V`}.`,
      );
    }
  };

  const pasteAndSend = async () => {
    const selection = target?.selection;
    if (sendDisabled || !selection || !restore(selection)) return;
    try {
      const { text } = await readClipboardForPaste(navigator.clipboard, false);
      const normalized = pastedText(text);
      if (normalized.trim()) onPasteAndSend(selection.start, selection.end, normalized);
    } catch {
      toast.error(`Couldn't read clipboard text. Press ${MOD}V, then Enter to send.`);
    }
  };

  const markSpoiler = () => {
    const selection = target?.selection;
    if (!selection || selection.start === selection.end) return;
    restore();
    onReplace(selection.start, selection.end, wrapSpoiler(value.slice(selection.start, selection.end)));
  };

  const hasSelection = !!target && target.selection.start !== target.selection.end;
  const link = target?.link;
  const itemClass = "cursor-pointer";

  return (
    <ContextMenu
      modal={false}
      onOpenChange={(open) => {
        openRef.current = open;
      }}>
      <ContextMenuTrigger
        asChild
        disabled={disabled || touchOnly}
        onContextMenu={handleContextMenu}
        // keep iOS's own copy and paste callout for the composer
        style={{ WebkitTouchCallout: "default" }}>
        {children}
      </ContextMenuTrigger>

      <ContextMenuContent
        className="w-64"
        onInteractOutside={() => {
          leftRef.current = true;
        }}
        onCloseAutoFocus={(event) => {
          // each action has already put focus where it belongs; dismissed with
          // escape, the composer gets its focus and selection back
          event.preventDefault();
          // Radix reports the close a task after unmounting; a menu opened in
          // that gap would lose focus to the composer and dismiss itself
          if (openRef.current) return;
          if (historySelectionRef.current) {
            restore(historySelectionRef.current);
            historySelectionRef.current = null;
          } else if (!actedRef.current && !leftRef.current) restore();
        }}>
        {target?.word && (
          <>
            {target.suggestions === null ? (
              <ContextMenuItem disabled>Checking…</ContextMenuItem>
            ) : target.suggestions.length > 0 ? (
              target.suggestions.map((suggestion) => (
                <ContextMenuItem
                  key={suggestion}
                  className={`${itemClass} font-semibold`}
                  onSelect={act(() => replaceWord(suggestion))}>
                  {suggestion}
                </ContextMenuItem>
              ))
            ) : (
              <ContextMenuItem disabled>No spelling suggestions</ContextMenuItem>
            )}
            <ContextMenuSeparator />
          </>
        )}

        <ContextMenuItem className={itemClass} disabled={!canUndo} onSelect={act(() => restoreHistory(onUndo))}>
          <Undo2 /> Undo <ContextMenuShortcut>{MOD}Z</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem className={itemClass} disabled={!canRedo} onSelect={act(() => restoreHistory(onRedo))}>
          <Redo2 /> Redo <ContextMenuShortcut>{isMac ? "⇧⌘Z" : "Ctrl+Y"}</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem className={itemClass} disabled={!hasSelection} onSelect={act(() => runEditCommand("cut"))}>
          <Scissors size={16} />
          Cut
          <ContextMenuShortcut>{MOD}X</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem className={itemClass} disabled={!hasSelection} onSelect={act(() => runEditCommand("copy"))}>
          <Copy size={16} />
          Copy
          <ContextMenuShortcut>{MOD}C</ContextMenuShortcut>
        </ContextMenuItem>
        {link && (
          <ContextMenuItem
            className={itemClass}
            onSelect={act(() => {
              restore();
              void copyToClipboard(link.href, "Link");
            })}>
            <Link size={16} />
            Copy link
          </ContextMenuItem>
        )}
        <ContextMenuItem className={itemClass} onSelect={act(() => void paste(false))}>
          <ClipboardPaste size={16} />
          Paste
          <ContextMenuShortcut>{MOD}V</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem className={itemClass} disabled={sendDisabled} onSelect={act(() => void pasteAndSend())}>
          <SendHorizontal size={16} />
          Paste and send
        </ContextMenuItem>
        <ContextMenuItem className={itemClass} onSelect={act(() => void paste(true))}>
          <ClipboardType size={16} />
          Paste as plain text
          <ContextMenuShortcut>{PLAIN_PASTE_SHORTCUT}</ContextMenuShortcut>
        </ContextMenuItem>

        <ContextMenuSeparator />

        <ContextMenuItem className={itemClass} disabled={!hasSelection} onSelect={act(markSpoiler)}>
          <EyeOff size={16} />
          Mark as spoiler
        </ContextMenuItem>
        <ContextMenuItem
          className={itemClass}
          disabled={value.length === 0}
          onSelect={act(() => restore({ start: 0, end: value.length }))}>
          <TextSelect size={16} />
          Select all
          <ContextMenuShortcut>{MOD}A</ContextMenuShortcut>
        </ContextMenuItem>

        <ContextMenuSeparator />

        <ContextMenuCheckboxItem
          className={itemClass}
          checked={spellcheck}
          onCheckedChange={(checked) => onSpellcheckChange({ spellcheck: checked === true })}>
          Check spelling
        </ContextMenuCheckboxItem>
        <ContextMenuSub>
          <ContextMenuSubTrigger className={itemClass}>
            <Languages size={16} />
            Spelling language
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="w-56">
            <ContextMenuRadioGroup
              value={spellcheckLanguage ?? "automatic"}
              onValueChange={(language) =>
                onSpellcheckChange({
                  spellcheckLanguage:
                    language === "automatic" ? undefined : SPELLCHECK_LANGUAGES.find((known) => known === language),
                })
              }>
              <ContextMenuRadioItem className={itemClass} value="automatic">
                Automatic ({SPELLCHECK_LANGUAGE_LABELS[automaticLanguage]})
              </ContextMenuRadioItem>
              {SPELLCHECK_LANGUAGES.map((language) => (
                <ContextMenuRadioItem key={language} className={itemClass} value={language}>
                  {SPELLCHECK_LANGUAGE_LABELS[language]}
                </ContextMenuRadioItem>
              ))}
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>
      </ContextMenuContent>
    </ContextMenu>
  );
}
