import { ChartBar, ChevronDown, Code, MapPin, Paperclip, Plus, SendHorizontal } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { EmojiPickerButton } from "./ui/emoji-picker-button";
import { GifPickerButton } from "./ui/gif-picker-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { ComposerContextMenu, type SpellcheckChange } from "./ComposerContextMenu";
import { CodeLanguagePicker } from "./CodeLanguagePicker";
import { EmojiAutocomplete } from "./EmojiAutocomplete";
import { MentionAutocomplete } from "./MentionAutocomplete";
import { LocationPickerDialog } from "./LocationPickerDialog";
import { SlashCommandAutocomplete, SlashCommandHint } from "./SlashCommandAutocomplete";
import { suggestionOptionId } from "./ComposerSuggestionList";
import {
  expandFormattingCommand,
  findSlashCommandQuery,
  parseComposerInput,
  rankSlashCommands,
  type SlashCommandSpec,
} from "../lib/slashCommands";
import { makeMention, mentionLabel, type MentionCandidate } from "../lib/mentions";
import {
  ChannelType,
  emojiInMessage,
  findCodeLanguage,
  findMentionQuery,
  parseLinks,
  type IChannel,
  type IGifResult,
  type MessageMention,
} from "@refract-chat/sdk";
import { useDisplayName } from "../hooks/useDisplayName";
import { useChannelMembers } from "../hooks/useChannelMembers";
import { useServerRoles } from "../hooks/useServers";
import { useEmojiPacks } from "../hooks/useEmojiPacks";
import { useInstanceConfig } from "../hooks/useInstanceConfig";
import { usePreferences } from "../contexts/PreferencesContext";
import { useEmojiUsage } from "../hooks/useEmojiUsage";
import { useSpeller } from "../hooks/useSpeller";
import { useComposerHistory } from "../hooks/useComposerHistory";
import type { EditorSnapshot } from "../lib/editorHistory";
import { filesFromDataTransfer } from "../lib/attachments";
import { pastedText } from "../lib/clipboard";
import { isEmoticon } from "../lib/emoticons";
import { ComposerEmoticons, type ComposerEmoticonState } from "../lib/composerEmoticons";
import {
  codeBlockAt,
  insertCodeBlock,
  setCodeBlockLanguage,
  toggleComposerFormatting,
  type ComposerFormat,
} from "../lib/composerFormatting";
import {
  composerRange,
  deleteAdjacentComposerAtom,
  getComposerCaret,
  getComposerSelection,
  needsRerender,
  renderComposer,
  serializeComposer,
  setComposerCaret,
  setComposerSelection,
} from "../lib/richComposer";
import { canHighlightComposer, setComposerHighlight } from "../lib/composerHighlights";
import { findCheckableWords, resolveSpellcheckLanguage } from "../lib/spelling";
import {
  applyEmojiSuggestion,
  findEmojiQuery,
  rankEmojiSuggestions,
  type EmojiSuggestion,
} from "../lib/emojiAutocomplete";
import { useCurrentChannel, useCurrentServer } from "../hooks/useSelection";
import { usePermissions } from "../hooks/usePermissions";

interface MessageInputProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  placeholder?: string;
  onFileSelect?: (files: File[]) => void;
  /** Remove the last queued attachment when Backspace is pressed in an empty composer. */
  onRemoveLastAttachment?: () => void;
  // offered from the plus button beside attaching files, where polls are allowed
  onCreatePoll?: () => void;
  // invoked when the composer is empty and the user presses up, to edit their last message
  onEditLastMessage?: () => void;
  // lets the parent return focus here after an inline edit closes
  inputRef?: React.RefObject<HTMLElement | null>;
  disabled?: boolean;
  canSend?: boolean;
  sendDisabled?: boolean;
  /** Undefined uses the open channel; null is a quick reply with no channel context. */
  channel?: IChannel | null;
  allowCommands?: boolean;
  sendLabel?: string;
  /** count the emoji sent towards quick reactions; off for edits, which were counted when first sent */
  trackEmojiUsage?: boolean;
}

// how long a plain-text paste the desktop app was asked for may take to arrive
const PLAIN_PASTE_WINDOW_MS = 1000;

// the key held with Enter to send from inside a code block
const SEND_CHORD = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent) ? "\u2318" : "Ctrl";

export function MessageInput({
  value,
  onChange,
  onSend,
  placeholder = "message",
  onFileSelect,
  onRemoveLastAttachment,
  onCreatePoll,
  onEditLastMessage,
  inputRef,
  disabled = false,
  canSend,
  sendDisabled = false,
  channel,
  allowCommands = true,
  sendLabel = "send message",
  trackEmojiUsage = true,
}: MessageInputProps) {
  const { hasChannelPermission } = usePermissions();
  const activeChannel = useCurrentChannel();
  const currentServer = useCurrentServer();
  const roles = useServerRoles(currentServer?.id);
  const getDisplayName = useDisplayName();
  const { enabledEmojiPacks, customEmojiByName } = useEmojiPacks();
  const { buzzLimits, gifSettings } = useInstanceConfig();
  const { preferences, updatePreferences } = usePreferences();
  const { recordEmojiUse } = useEmojiUsage();
  // an instance from before it offered several reports just the one
  const gifProviders = gifSettings.providers ?? (gifSettings.provider ? [gifSettings.provider] : []);
  const convertEmoticons = preferences.convertEmoticons ?? true;
  const spellcheck = preferences.spellcheck ?? true;
  const spellcheckLanguage = useMemo(
    () => resolveSpellcheckLanguage(preferences.spellcheckLanguage, navigator.languages ?? [navigator.language]),
    [preferences.spellcheckLanguage],
  );
  const speller = useSpeller(spellcheck && !disabled, spellcheckLanguage);
  const currentChannel = channel === undefined ? activeChannel : channel;
  const { members: accessibleMembers } = useChannelMembers(
    currentChannel?.serverId ? currentChannel.id : null,
    currentChannel?.serverId,
  );
  const hasServerContext = !!currentChannel?.serverId && currentChannel.serverId === currentServer?.id;
  const mentionRoles = hasServerContext ? roles : [];
  // offer only what this member's roles let them use here; the server would
  // send the rest as plain text (mentions) or refuse it (commands)
  const canMentionEveryone =
    !!currentChannel &&
    (!currentChannel.serverId || hasServerContext) &&
    hasChannelPermission("mention_everyone", currentChannel.id);
  const canMentionRoles =
    !!currentChannel && hasServerContext && hasChannelPermission("mention_roles", currentChannel.id);
  const canUseCommands =
    allowCommands && !!currentChannel && hasChannelPermission("use_slash_commands", currentChannel.id);
  const mentionUsers = useMemo(
    () =>
      currentChannel?.serverId
        ? accessibleMembers
        : (currentChannel?.members ?? []).flatMap((member) => (member.user ? [member.user] : [])),
    [currentChannel, accessibleMembers],
  );
  const mentionCandidates = useMemo(
    () => [
      ...(canMentionEveryone ? [makeMention("everyone", "Everyone"), makeMention("channel", "channel")] : []),
      ...(currentChannel?.serverId && canMentionRoles
        ? mentionRoles.map((role) => makeMention("role", role.name, role.id))
        : []),
      ...mentionUsers.map((user) =>
        makeMention(
          "user",
          getDisplayName(user.id, currentChannel?.serverId, user.username ?? `user-${user.id}`),
          user.id,
          user,
        ),
      ),
    ],
    [currentChannel?.serverId, mentionRoles, mentionUsers, canMentionEveryone, canMentionRoles, getDisplayName],
  );
  const labelForMention = (mention: MessageMention) =>
    mentionLabel(
      mention,
      (userId) =>
        getDisplayName(
          userId,
          currentChannel?.serverId,
          mentionUsers.find((user) => user.id === userId)?.username ?? `user-${userId}`,
        ),
      mentionRoles,
    );

  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingAddRef = useRef<"poll" | "location" | "code" | null>(null);
  // the language list for a new code block, or for the one the caret is in
  const [codePicker, setCodePicker] = useState<"insert" | "change" | null>(null);
  // what was selected when the add menu opened, for a new code block to go around
  const codeSelectionRef = useRef<{ start: number; end: number } | null>(null);
  const [locationOpen, setLocationOpen] = useState(false);
  const localInputRef = useRef<HTMLElement | null>(null);
  const inputElementRef = inputRef ?? localInputRef;
  useEffect(() => setLocationOpen(false), [currentChannel?.id, disabled]);
  // selection to restore after the next rerender, in serialized-text coordinates
  const pendingSelectionRef = useRef<{ start: number; end: number } | null>(null);
  // where to put the caret once a GIF or emoji picker has closed after a pick
  const pickCaretRef = useRef<number | null>(null);

  // where the caret was at the last keystroke, used to find the active `:term`
  const [caret, setCaret] = useState(0);
  const codeBlock = useMemo(() => codeBlockAt(value, Math.min(caret, value.length)), [value, caret]);
  // the highlighted suggestion, for the list it was chosen in: a list that
  // changes because the caret moved starts again at its first row
  const [highlight, setHighlight] = useState({ list: "", index: 0 });
  const listId = useId();
  const hintId = useId();
  // set when the user escapes out of a suggestion list, cleared on the next edit
  const [dismissedQuery, setDismissedQuery] = useState<string | null>(null);
  // while the caret is here, the word being typed is not underlined yet
  const [isFocused, setIsFocused] = useState(false);
  // until when a paste takes only its text: ctrl+shift+v, or the desktop app's plain paste
  const plainPasteUntilRef = useRef(0);
  // the latest text, for an edit that lands after an await (the menu's paste in a browser)
  const valueRef = useRef(value);
  valueRef.current = value;
  const emoticonsRef = useRef(new ComposerEmoticons());
  const emoticonScopeRef = useRef(currentChannel?.id);
  const history = useComposerHistory({
    value,
    scope: currentChannel?.id,
    editorRef: inputElementRef,
    disabled,
    captureMetadata: () => emoticonsRef.current.getState(),
    onRestore: (snapshot) => {
      emoticonsRef.current.restoreState(snapshot.text, snapshot.metadata);
      valueRef.current = snapshot.text;
      pendingSelectionRef.current = { start: snapshot.start, end: snapshot.end };
      // Restore immediately even if only the selection changed, or a native
      // history event already changed the DOM without changing React's value.
      const element = inputElementRef.current;
      if (element) {
        if (needsRerender(element, snapshot.text, customEmojiByName, labelForMention)) {
          renderComposer(element, snapshot.text, customEmojiByName, labelForMention, true);
        }
        setComposerSelection(element, snapshot.start, snapshot.end);
      }
      setCaret(snapshot.start);
      setActiveIndex(0);
      setDismissedQuery(null);
      onChange(snapshot.text);
    },
  });

  const query = useMemo(() => findEmojiQuery(value, caret), [value, caret]);
  const mentionQuery = useMemo(() => findMentionQuery(value, caret), [value, caret]);
  const mentionSuggestions = useMemo(() => {
    if (!mentionQuery || dismissedQuery === `@${mentionQuery.term}`) return [];
    return mentionCandidates.filter((item) => item.label.toLowerCase().includes(mentionQuery.term)).slice(0, 12);
  }, [mentionQuery, dismissedQuery, mentionCandidates]);

  const suggestions = useMemo(() => {
    if (!query || dismissedQuery === query.term) return [];
    // `:P` or `:D` is an emoticon about to be converted, not the start of a
    // pack emoji's name; offering a list would make enter pick from it rather
    // than send
    if (convertEmoticons && isEmoticon(value.slice(query.start, query.end))) return [];
    return rankEmojiSuggestions(enabledEmojiPacks, query.term);
  }, [query, dismissedQuery, enabledEmojiPacks, convertEmoticons, value]);

  const slashQuery = useMemo(() => findSlashCommandQuery(value, caret), [value, caret]);
  const parsedInput = useMemo(() => parseComposerInput(value), [value]);
  // formatting commands only rewrite the text, so they are offered everywhere
  const commandContext = useMemo(
    () => ({
      isPrivateChannel: currentChannel?.type === ChannelType.PRIVATE,
      buzz: buzzLimits,
      formattingOnly: !canUseCommands,
    }),
    [canUseCommands, currentChannel?.type, buzzLimits],
  );

  /**
   * True when the composer already holds a finished command.
   *
   * A command that takes no arguments still exactly matches its own suggestion
   * once typed out. Its list closes then, so enter sends it rather than
   * re-accepting the suggestion the text already matches.
   */
  const isSlashCommandComplete =
    !!slashQuery &&
    parsedInput.kind === "command" &&
    !parsedInput.command.requiresArgs &&
    parsedInput.args.length === 0;

  const slashSuggestions = useMemo(() => {
    if (!slashQuery || isSlashCommandComplete || dismissedQuery === `/${slashQuery.term}`) return [];
    return rankSlashCommands(slashQuery.term, commandContext);
  }, [commandContext, slashQuery, isSlashCommandComplete, dismissedQuery]);

  // what the command being written does, once its name is settled; none for a
  // command that is not available here, which says so when it is sent
  const hintCommand = useMemo(() => {
    if (parsedInput.kind !== "command") return null;
    const { name } = parsedInput.command;
    const command = rankSlashCommands("", commandContext).find((candidate) => candidate.name === name);
    return command ? { command, args: parsedInput.args } : null;
  }, [parsedInput, commandContext]);

  // people's names are not typos: every word of anyone who can be mentioned here
  const namesHere = useMemo(
    () => new Set(mentionCandidates.flatMap((candidate) => candidate.label.toLowerCase().split(/\s+/))),
    [mentionCandidates],
  );
  const checkable = useMemo(
    () => (speller ? findCheckableWords(value).filter((word) => !namesHere.has(word.word.toLowerCase())) : []),
    [speller, value, namesHere],
  );
  // words the worker has not judged yet are sent once a frame; their underlines follow when it answers
  const [checkedCount, setCheckedCount] = useState(0);
  useEffect(() => {
    if (!speller) return;
    const unknown = checkable.filter((word) => speller.known(word.word) === undefined).map((word) => word.word);
    if (unknown.length === 0) return;
    let current = true;
    const frame = requestAnimationFrame(() => {
      speller.check(unknown).then(
        () => {
          if (current) setCheckedCount((count) => count + 1);
        },
        (error) => console.debug("couldn't check spelling", error),
      );
    });
    return () => {
      current = false;
      cancelAnimationFrame(frame);
    };
  }, [speller, checkable]);
  const misspellings = useMemo(
    () => (speller ? checkable.filter((word) => speller.known(word.word) === true) : []),
    // checkedCount: verdicts arrived for words already listed
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [speller, checkable, checkedCount],
  );
  // as browsers do, a word is only judged once the caret has left it
  const underlined = useMemo(
    () => (isFocused ? misspellings.filter((word) => word.end !== caret) : misspellings),
    [misspellings, isFocused, caret],
  );

  // a command only ever occupies the start of the line, so it cannot be open at
  // the same time as a mention or emoji query and is resolved first
  const isSlashOpen = slashSuggestions.length > 0;
  const isMentionOpen = !isSlashOpen && mentionSuggestions.length > 0;
  const suggestionCount = isSlashOpen
    ? slashSuggestions.length
    : isMentionOpen
      ? mentionSuggestions.length
      : suggestions.length;
  const isAutocompleteOpen = suggestionCount > 0;

  // which list is open, and for what term
  const openList = isSlashOpen
    ? `/${slashQuery?.term}`
    : isMentionOpen
      ? `@${mentionQuery?.term}`
      : isAutocompleteOpen
        ? `:${query?.term}`
        : "";
  const activeIndex = highlight.list === openList ? Math.min(highlight.index, suggestionCount - 1) : 0;
  const setActiveIndex = (index: number) => setHighlight({ list: openList, index });

  const syncCaret = () => {
    const element = inputElementRef.current;
    if (element) setCaret(getComposerCaret(element));
  };

  /** Write text into the composer and park the caret at `nextCaret`. */
  const commit = (next: string, nextCaret: number, before?: EditorSnapshot<ComposerEmoticonState>) => {
    emoticonsRef.current.sync(next);
    history.record({ text: next, start: nextCaret, end: nextCaret }, "command", before);

    // The same text again - pasted over itself, say - changes nothing React
    // would re-render for, so the caret is placed here or it would never move.
    if (next === valueRef.current) {
      setCaret(nextCaret);
      pendingSelectionRef.current = null;
      const element = inputElementRef.current;
      if (!element) return;
      if (needsRerender(element, next, customEmojiByName, labelForMention)) {
        renderComposer(element, next, customEmojiByName, labelForMention, true);
      }
      // from a picker, its search box keeps the selection until it closes
      if (document.activeElement === element) setComposerSelection(element, nextCaret, nextCaret);
      return;
    }

    valueRef.current = next;
    onChange(next);
    setCaret(nextCaret);
    pendingSelectionRef.current = { start: nextCaret, end: nextCaret };
  };

  const toggleFormatting = (format: ComposerFormat) => {
    const element = inputElementRef.current;
    if (!element) return;

    const text = serializeComposer(element);
    const next = toggleComposerFormatting(text, getComposerSelection(element), format);
    setCaret(next.start);
    if (next.text === text) {
      // Leaving a formatted span only moves the caret, so no render follows.
      setComposerSelection(element, next.start, next.end);
      return;
    }
    pendingSelectionRef.current = { start: next.start, end: next.end };
    emoticonsRef.current.sync(next.text);
    history.record({ text: next.text, start: next.start, end: next.end });
    valueRef.current = next.text;
    onChange(next.text);
    setActiveIndex(0);
    setDismissedQuery(null);
  };

  // set while a send waits for its converted emoticons to reach `value`
  const sendAfterConvertRef = useRef(false);
  const pastedSendRef = useRef<string | null>(null);

  /**
   * Send, converting any emoticons still in the text first: the last one
   * usually has no space typed after it, and pasted text never went through
   * the live conversion.
   *
   * The parent sends its own copy of the text, so the converted text has to
   * reach it before onSend runs; the effect below sends once it has.
   */
  const send = () => {
    if (sendDisabled) return;

    // `/spoiler text` goes out as `||text||`, with nothing of the command left
    const withEmoji = convertEmoticons ? emoticonsRef.current.convertForSend(value) : value;
    const expanded = expandFormattingCommand(withEmoji);
    if (expanded === "") {
      toast.error(`Add a message after ${value.trim()}.`);
      return;
    }
    const converted = expanded ?? withEmoji;
    if (trackEmojiUsage) {
      recordEmojiUse(emojiInMessage(converted, (name) => customEmojiByName[name]?.id));
    }
    if (converted === value) {
      onSend();
      return;
    }

    sendAfterConvertRef.current = true;
    onChange(converted);
  };

  useEffect(() => {
    if (!sendAfterConvertRef.current) return;
    sendAfterConvertRef.current = false;
    onSend();
  }, [value, onSend]);

  useEffect(() => {
    const pending = pastedSendRef.current;
    if (pending === null) return;
    pastedSendRef.current = null;
    if (value === pending && !disabled) send();
  }, [value, disabled, sendDisabled, onSend]);

  const insertText = (text: string) => {
    const element = inputElementRef.current;

    // no element to measure against: fall back to appending
    if (!element) {
      commit(value + text, value.length + text.length);
      return;
    }

    // from a picker the selection is in its search box, so the caret the
    // composer last had is used rather than the end of the text. in the
    // composer itself, what is selected is replaced, as typing over it would
    const at = Math.min(caret, value.length);
    const { start, end } = document.activeElement === element ? getComposerSelection(element) : { start: at, end: at };
    commit(value.slice(0, start) + text + value.slice(end), start + text.length, { text: value, start, end });
    pickCaretRef.current = start + text.length;
  };

  /** Replace serialized text from `start` to `end`, as the right-click menu does, and focus after it. */
  const replaceRange = (start: number, end: number, text: string) => {
    const current = valueRef.current;
    inputElementRef.current?.focus({ preventScroll: true });
    commit(current.slice(0, start) + text + current.slice(end), start + text.length, { text: current, start, end });
    setActiveIndex(0);
    setDismissedQuery(null);
  };

  const changeSpellcheck = (change: SpellcheckChange) => {
    updatePreferences(
      "spellcheckLanguage" in change
        ? { spellcheckLanguage: change.spellcheckLanguage }
        : { spellcheck: change.spellcheck },
    );
  };

  const acceptSuggestion = (suggestion: EmojiSuggestion) => {
    if (!query) return;

    const result = applyEmojiSuggestion(value, query, suggestion.emoji.name);
    commit(result.text, result.caret);
    setActiveIndex(0);
  };
  const acceptSlashCommand = (suggestion: SlashCommandSpec) => {
    if (!slashQuery) return;

    // the whole command word is replaced, not just what is before the caret, so
    // picking from the middle of `/spo|iler` does not leave `iler` behind
    const rest = value.slice(slashQuery.end).replace(/^\S*/, "");
    // a command that takes arguments leaves the caret after a space, ready for
    // them, reusing the one already there; one that does not is complete as it stands
    const insertion = `/${suggestion.token}${suggestion.requiresArgs ? " " : ""}`;
    commit(insertion + (suggestion.requiresArgs ? rest.replace(/^ /, "") : rest), insertion.length);
    setActiveIndex(0);
  };

  const acceptMention = (suggestion: MentionCandidate) => {
    if (!mentionQuery) return;
    const insertion = `${suggestion.token} `;
    commit(
      value.slice(0, mentionQuery.start) + insertion + value.slice(mentionQuery.end),
      mentionQuery.start + insertion.length,
    );
    setActiveIndex(0);
  };

  const handleEmojiClick = (emoji: string) => {
    if (disabled) return;
    insertText(emoji);
  };

  /**
   * Put a GIF where the caret was, as a token among the text.
   *
   * The caret is the last one seen in the composer rather than the live
   * selection, which has moved into the picker's search box by now. Spaces
   * are added either side where needed, so the GIF never fuses with a word and
   * typing can carry straight on after it.
   */
  const handleGifSelect = (gif: IGifResult) => {
    if (disabled) return;

    const at = Math.min(caret, value.length);
    const before = value.slice(0, at);
    const after = value.slice(at);
    const lead = before.length > 0 && !/\s$/.test(before) ? " " : "";
    const trail = /^\s/.test(after) ? "" : " ";
    const insertion = `${lead}${gif.token}${trail}`;

    commit(before + insertion + after, at + insertion.length, { text: value, start: at, end: at });
    pickCaretRef.current = at + insertion.length;
  };

  /** into the composer with the caret at `target`, or at the end of what is written */
  const focusComposer = (target?: number) => {
    const element = inputElementRef.current;
    if (!element) return;

    const at = target ?? serializeComposer(element).length;
    element.focus();
    setComposerCaret(element, at);
    setCaret(at);
  };

  /** open the language list; closing it without a pick puts the caret back where it was */
  const openCodePicker = (mode: "insert" | "change") => {
    if (disabled) return;
    pickCaretRef.current = Math.min(caret, value.length);
    setCodePicker(mode);
  };

  /** a new code block around what was selected, or a language for the block the caret is in */
  const pickCodeLanguage = (language: string | null) => {
    const at = Math.min(caret, value.length);
    if (codePicker === "insert") {
      const selection = codeSelectionRef.current ?? { start: at, end: at };
      const next = insertCodeBlock(value, selection, language);
      commit(next.text, next.caret, { text: value, ...selection });
      pickCaretRef.current = next.caret;
    } else {
      const block = codeBlockAt(value, at);
      if (!block) return;
      const next = setCodeBlockLanguage(value, block, language, at);
      if (next.text !== value) commit(next.text, next.caret, { text: value, start: at, end: at });
      pickCaretRef.current = next.caret;
    }
    codeSelectionRef.current = null;
  };

  /** after a GIF or emoji pick closes its picker: back into the composer, just after what was added */
  const focusAfterPick = () => {
    const target = pickCaretRef.current ?? undefined;
    pickCaretRef.current = null;
    focusComposer(target);
  };

  // The field is one line tall inside a taller pill: a click on the pill around it
  // would otherwise focus nothing (or a focusable ancestor), so it goes to the field.
  const handleShellMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) return;
    // the pickers' popovers are portaled out of the pill, but React still bubbles their events
    // up to it; pulling focus into the field would dismiss them on any click that isn't a button
    if (!event.currentTarget.contains(event.target as Node)) return;
    if ((event.target as Element).closest("button, a, input, [role='textbox']")) return;
    event.preventDefault();
    focusComposer();
  };

  const handleFileButtonClick = () => {
    if (disabled) return;
    fileInputRef.current?.click();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0 && onFileSelect) {
      onFileSelect(Array.from(files));
    }
    e.target.value = "";
  };

  // ctrl+v of a screenshot or copied file attaches it instead of pasting a path;
  // a plain-text paste takes only the text
  const handlePaste = (e: React.ClipboardEvent<HTMLElement>) => {
    if (disabled) return;

    const plainText = Date.now() < plainPasteUntilRef.current;
    plainPasteUntilRef.current = 0;
    const files = plainText ? [] : filesFromDataTransfer(e.clipboardData);

    if (files.length === 0 || !onFileSelect) {
      // a contenteditable would otherwise paste styled html; force plain text
      e.preventDefault();
      const text = pastedText(e.clipboardData.getData("text/plain"));
      if (text) insertText(text);
      return;
    }

    e.preventDefault();
    onFileSelect(files);
  };

  const restoreEmoticon = () => {
    const element = inputElementRef.current;
    if (!element) return false;
    const restored = emoticonsRef.current.restore(serializeComposer(element), getComposerSelection(element));
    if (!restored) return false;
    commit(restored.text, restored.caret);
    setActiveIndex(0);
    setDismissedQuery(null);
    return true;
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (disabled || e.nativeEvent.isComposing) return;

    if (
      e.key === "Backspace" &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.shiftKey &&
      !e.repeat &&
      value.length === 0 &&
      onRemoveLastAttachment
    ) {
      e.preventDefault();
      onRemoveLastAttachment();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const key = e.key.toLowerCase();
      if (key === "z" || (key === "y" && !e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
        if (key === "y" || e.shiftKey) history.redo();
        else history.undo();
        return;
      }
    }
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.key)) {
      history.breakGroup();
    }

    // Native contenteditable formatting only adds HTML, which is not part of
    // the sent message. Keep shortcuts in the same markdown text as typing.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
      const key = e.key.toLowerCase();
      if (key === "b" || key === "i") {
        e.preventDefault();
        toggleFormatting(key === "b" ? "bold" : "italic");
        return;
      }
    }

    // ctrl+shift+v (⌥⇧⌘v on a Mac) pastes plain text: the paste event that
    // follows takes the text even when the clipboard also holds files
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "v") {
      plainPasteUntilRef.current = Date.now() + PLAIN_PASTE_WINDOW_MS;
    }

    // Leave selections, IME and modified word/cut shortcuts to the browser.
    // Plain deletion beside a rich token always removes the whole token.
    const element = inputElementRef.current;
    const beforeDeletion = history.capture();
    if (e.key === "Backspace" && !e.altKey && !e.ctrlKey && !e.metaKey && restoreEmoticon()) {
      e.preventDefault();
      return;
    }
    if (
      element &&
      !e.nativeEvent.isComposing &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      (e.key === "Backspace" || (e.key === "Delete" && !e.shiftKey)) &&
      deleteAdjacentComposerAtom(element, e.key === "Backspace" ? "backward" : "forward")
    ) {
      e.preventDefault();
      commit(serializeComposer(element), getComposerCaret(element), beforeDeletion);
      setActiveIndex(0);
      setDismissedQuery(null);
      return;
    }

    // while suggestions are up the arrows, tab and enter drive the list
    if (isAutocompleteOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((activeIndex + 1) % suggestionCount);
        return;
      }

      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((activeIndex - 1 + suggestionCount) % suggestionCount);
        return;
      }

      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        if (isSlashOpen) acceptSlashCommand(slashSuggestions[activeIndex] ?? slashSuggestions[0]);
        else if (isMentionOpen) acceptMention(mentionSuggestions[activeIndex] ?? mentionSuggestions[0]);
        else acceptSuggestion(suggestions[activeIndex] ?? suggestions[0]);
        return;
      }

      if (e.key === "Escape") {
        e.preventDefault();
        setDismissedQuery(
          isSlashOpen ? `/${slashQuery?.term}` : isMentionOpen ? `@${mentionQuery?.term}` : (query?.term ?? null),
        );
        return;
      }
    }

    // In a code block Enter writes code, as in an editor, carrying the indent
    // of the line it breaks; Ctrl+Enter (Cmd on a Mac) still sends.
    if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && element) {
      const text = serializeComposer(element);
      const at = getComposerCaret(element);
      if (codeBlockAt(text, at)) {
        e.preventDefault();
        const indent = /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", at - 1) + 1, at))![0];
        insertText(`\n${indent}`);
        return;
      }
    }

    // only sending waits (on uploads, or slow mode); typing and newlines carry on
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
      return;
    }

    // shift+enter is a newline. inserted explicitly so the composer only ever
    // holds text and emoji nodes, rather than whatever markup the browser
    // would have produced - multi-line messages and ``` blocks depend on it
    if (e.key === "Enter" && e.shiftKey) {
      e.preventDefault();
      insertText("\n");
      return;
    }

    // up on an empty composer edits your last message, as in discord. only when
    // empty, so it never steals the key from someone moving the caret
    if (e.key === "ArrowUp" && value.length === 0 && onEditLastMessage) {
      e.preventDefault();
      onEditLastMessage();
    }
  };

  // Software keyboards can request deletion without a keydown event.
  useLayoutEffect(() => {
    const element = inputElementRef.current;
    if (!element) return;
    const beforeInput = (event: InputEvent) => {
      if (
        !disabled &&
        !event.isComposing &&
        event.cancelable &&
        event.inputType === "deleteContentBackward" &&
        restoreEmoticon()
      ) {
        event.preventDefault();
      }
    };
    element.addEventListener("beforeinput", beforeInput);
    return () => element.removeEventListener("beforeinput", beforeInput);
  });

  /**
   * Re-render the editable only when what it shows would differ from `value`.
   *
   * Rebuilding on every keystroke would destroy the caret constantly, so this
   * fires on a completed `:name:`, an emoji insert, or an outside change such
   * as the composer being cleared after send.
   */
  useLayoutEffect(() => {
    const element = inputElementRef.current;
    if (!element) return;

    // Drafts supplied by a parent and different conversations start afresh.
    if (emoticonScopeRef.current !== currentChannel?.id || !pendingSelectionRef.current) {
      if (emoticonScopeRef.current !== currentChannel?.id || serializeComposer(element) !== value) {
        emoticonsRef.current.reset(value);
      } else {
        emoticonsRef.current.sync(value);
      }
    }
    emoticonScopeRef.current = currentChannel?.id;

    if (needsRerender(element, value, customEmojiByName, labelForMention)) {
      // Text replaced from outside - a draft put back after a refused send, a
      // cleared composer, an edit loaded - continues from its end. Only
      // re-rendering the same text (an emoji loaded) keeps the selection.
      const replaced = !pendingSelectionRef.current && serializeComposer(element) !== value;
      const selectionToRestore =
        pendingSelectionRef.current ??
        (replaced ? { start: value.length, end: value.length } : getComposerSelection(element));
      renderComposer(element, value, customEmojiByName, labelForMention, true);

      // only steal the caret back if the composer still has focus
      if (document.activeElement === element) {
        setComposerSelection(element, selectionToRestore.start, selectionToRestore.end);
      }
      if (replaced) setCaret(value.length);
    }

    pendingSelectionRef.current = null;
  }, [value, customEmojiByName, inputElementRef, mentionUsers, roles, currentChannel?.id]);

  // paint links and misspellings once the text above is rendered; a rebuild
  // replaces the nodes the old ranges were in, so they are measured afresh every time
  useLayoutEffect(() => {
    const element = inputElementRef.current;
    if (!element) return;
    setComposerHighlight(
      "composer-link",
      element,
      parseLinks(value).map((link) => composerRange(element, link.start, link.end)),
    );
  }, [value, customEmojiByName, inputElementRef, mentionUsers, roles]);

  useLayoutEffect(() => {
    const element = inputElementRef.current;
    if (!element) return;
    setComposerHighlight(
      "composer-misspelling",
      element,
      underlined.map((word) => composerRange(element, word.start, word.end)),
    );
  }, [underlined, customEmojiByName, inputElementRef, mentionUsers, roles]);

  useEffect(() => {
    const element = inputElementRef.current;
    return () => {
      if (!element) return;
      setComposerHighlight("composer-link", element, []);
      setComposerHighlight("composer-misspelling", element, []);
    };
  }, [inputElementRef]);

  // an empty composer should show the placeholder rather than a stray <br>
  useEffect(() => {
    const element = inputElementRef.current;
    if (element && value.length === 0 && element.innerHTML !== "") {
      element.innerHTML = "";
    }
  }, [value, inputElementRef]);

  const showSend = canSend ?? value.trim().length > 0;
  const showHint = !!hintCommand && !isAutocompleteOpen && isFocused && !disabled;
  // which language the block the caret is in is coloured as, with a way to change it
  const showCodeChip =
    !!codeBlock && !disabled && !isAutocompleteOpen && !showHint && (isFocused || codePicker === "change");
  const codeLanguageLabel = findCodeLanguage(codeBlock?.language)?.label ?? codeBlock?.language ?? "Plain text";
  const plusButtonClass =
    "message-input-icon inline-flex h-5 w-5 items-center justify-center leading-none text-white/70 hover:text-white transition-colors mr-2 shrink-0";

  return (
    <div className="w-full min-w-0 h-full relative flex items-center gap-2">
      {isSlashOpen && (
        <SlashCommandAutocomplete
          id={listId}
          suggestions={slashSuggestions}
          activeIndex={activeIndex}
          onPick={acceptSlashCommand}
          onHoverIndex={setActiveIndex}
        />
      )}
      {isMentionOpen && (
        <MentionAutocomplete
          id={listId}
          suggestions={mentionSuggestions}
          activeIndex={activeIndex}
          onPick={acceptMention}
          onHoverIndex={setActiveIndex}
        />
      )}
      {!isSlashOpen && !isMentionOpen && isAutocompleteOpen && query && (
        <EmojiAutocomplete
          id={listId}
          suggestions={suggestions}
          activeIndex={activeIndex}
          term={query.term}
          onPick={acceptSuggestion}
          onHoverIndex={setActiveIndex}
        />
      )}
      {showHint && <SlashCommandHint id={hintId} command={hintCommand.command} args={hintCommand.args} />}
      <CodeLanguagePicker
        open={codePicker !== null}
        onOpenChange={(open) => {
          if (!open) setCodePicker(null);
        }}
        current={codePicker === "change" ? (codeBlock?.language ?? null) : null}
        onPick={pickCodeLanguage}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          focusAfterPick();
        }}
        anchor={
          <div className="absolute bottom-full left-4 mb-1.5 flex items-center gap-2">
            {showCodeChip && (
              <>
                <button
                  type="button"
                  // keeps the caret in the composer, which is what the chip describes
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => openCodePicker("change")}
                  aria-label={`Code block language: ${codeLanguageLabel}. Change it`}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-black/60 px-2 py-0.5 text-[11px] text-white/80 transition-colors hover:border-white/30 hover:text-white">
                  <Code size={12} />
                  {codeLanguageLabel}
                  <ChevronDown size={12} />
                </button>
                <span className="text-[11px] text-white/45">{SEND_CHORD}+Enter sends</span>
              </>
            )}
          </div>
        }
      />

      {/* Rounded rather than a full pill, so several lines of text keep their
          corners; one line still reads as a pill. Its buttons stay on the last line. */}
      <div
        onMouseDown={handleShellMouseDown}
        className={`message-input-shell flex-1 min-w-0 min-h-12 max-h-32 py-[13px] flex items-end bg-white/10 rounded-3xl border border-white/20 px-4 transition-all ${
          disabled
            ? "opacity-55 cursor-not-allowed"
            : "cursor-text focus-within:bg-white/15 focus-within:border-white/35"
        }`}>
        {(onFileSelect || onCreatePoll || allowCommands) && (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild disabled={disabled}>
              <button
                type="button"
                className={plusButtonClass}
                title="add to message"
                aria-label="add to message"
                onPointerDown={() => {
                  // before focus leaves the composer, which keeps no selection of its own
                  const element = inputElementRef.current;
                  codeSelectionRef.current =
                    element && document.activeElement === element ? getComposerSelection(element) : null;
                }}>
                <Plus size={20} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side="top"
              align="start"
              className="w-44"
              onCloseAutoFocus={(event) => {
                // Open dialogs after the menu closes so focus moves directly to them.
                const action = pendingAddRef.current;
                pendingAddRef.current = null;
                if (!action) return;
                event.preventDefault();
                if (action === "poll") onCreatePoll?.();
                else if (action === "code") openCodePicker("insert");
                else setLocationOpen(true);
              }}>
              {onFileSelect && (
                <DropdownMenuItem className="cursor-pointer" onSelect={handleFileButtonClick}>
                  <Paperclip />
                  Upload a file
                </DropdownMenuItem>
              )}
              {onCreatePoll && (
                <DropdownMenuItem className="cursor-pointer" onSelect={() => (pendingAddRef.current = "poll")}>
                  <ChartBar />
                  Create a poll
                </DropdownMenuItem>
              )}
              <DropdownMenuItem className="cursor-pointer" onSelect={() => (pendingAddRef.current = "location")}>
                <MapPin />
                Share location
              </DropdownMenuItem>
              <DropdownMenuItem className="cursor-pointer" onSelect={() => (pendingAddRef.current = "code")}>
                <Code />
                Code block
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {onFileSelect && (
          <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleFileChange} />
        )}
        {/* contenteditable rather than an input, because an input cannot hold
            the emoji images. `value` stays a plain string either way. */}
        <ComposerContextMenu
          editorRef={inputElementRef}
          value={value}
          disabled={disabled}
          misspellings={misspellings}
          speller={speller}
          spellcheck={spellcheck}
          spellcheckLanguage={preferences.spellcheckLanguage}
          onSpellcheckChange={changeSpellcheck}
          onReplace={replaceRange}
          onPasteFiles={onFileSelect}
          sendDisabled={sendDisabled || disabled}
          onPasteAndSend={(start, end, text) => {
            const current = valueRef.current;
            const next = current.slice(0, start) + text + current.slice(end);
            if (next === current) {
              send();
              return;
            }
            pastedSendRef.current = next;
            replaceRange(start, end, text);
          }}
          onPlainPaste={() => {
            plainPasteUntilRef.current = Date.now() + PLAIN_PASTE_WINDOW_MS;
          }}
          canUndo={history.canUndo}
          canRedo={history.canRedo}
          onUndo={history.undo}
          onRedo={history.redo}>
          <div
            ref={(node) => {
              inputElementRef.current = node;
            }}
            role="textbox"
            aria-label={placeholder}
            aria-multiline="true"
            aria-disabled={disabled}
            aria-autocomplete="list"
            aria-controls={isAutocompleteOpen ? listId : undefined}
            aria-activedescendant={isAutocompleteOpen ? suggestionOptionId(listId, activeIndex) : undefined}
            aria-describedby={showHint ? hintId : undefined}
            data-placeholder={placeholder}
            contentEditable={!disabled}
            suppressContentEditableWarning
            // the composer underlines its own misspellings (lib/composerHighlights.ts);
            // the browser's are only wanted where that cannot be drawn
            spellCheck={spellcheck && !canHighlightComposer()}
            onFocus={() => setIsFocused(true)}
            onBlur={() => {
              setIsFocused(false);
              history.breakGroup();
            }}
            onInput={(event) => {
              const input = event.nativeEvent as InputEvent;
              if (input.inputType === "historyUndo" || input.inputType === "historyRedo") {
                if (input.inputType === "historyUndo") history.undo();
                else history.redo();
                return;
              }
              const element = event.currentTarget;
              const next = serializeComposer(element);
              const nextCaret = getComposerCaret(element);
              setActiveIndex(0);
              setDismissedQuery(null);

              // a finished emoticon becomes its emoji as soon as the space after it is typed
              const converted =
                convertEmoticons && !input.isComposing && input.inputType === "insertText" && input.data?.trim() === ""
                  ? emoticonsRef.current.convert(next, nextCaret)
                  : null;
              if (converted) {
                commit(converted.text, converted.caret);
                return;
              }

              setCaret(nextCaret);
              emoticonsRef.current.sync(next);
              history.record({ text: next, ...getComposerSelection(element) }, input.inputType);
              valueRef.current = next;
              onChange(next);
            }}
            onKeyUp={syncCaret}
            onClick={() => {
              history.breakGroup();
              syncCaret();
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            className={`message-input-field flex-1 min-w-0 max-h-24 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] bg-transparent text-white text-sm leading-5 focus:outline-none empty:before:pointer-events-none empty:before:text-white/60 empty:before:content-[attr(data-placeholder)] ${disabled ? "cursor-not-allowed" : "cursor-text"}`}
          />
        </ComposerContextMenu>
        <div className="flex items-center gap-2 ml-2 shrink-0">
          {gifSettings.enabled && gifProviders.length > 0 && (
            <GifPickerButton
              providers={gifProviders}
              onGifSelect={handleGifSelect}
              onAfterPick={focusAfterPick}
              disabled={disabled}
            />
          )}
          <EmojiPickerButton onEmojiClick={handleEmojiClick} onAfterPick={focusAfterPick} disabled={disabled} />
          {/* always in place, dimmed until there is something to send, so the
              buttons beside it never shift as the first character is typed */}
          {!disabled && (
            <button
              type="button"
              className="message-input-send inline-flex h-5 w-5 items-center justify-center leading-none text-white enabled:hover:text-primary disabled:opacity-35 transition-all duration-200 shrink-0"
              disabled={sendDisabled || !showSend}
              onClick={send}
              aria-label={sendLabel}
              title={sendLabel}>
              <SendHorizontal size={20} className="fill-current" />
            </button>
          )}
        </div>
      </div>
      <LocationPickerDialog
        open={locationOpen}
        onOpenChange={setLocationOpen}
        onAfterClose={focusAfterPick}
        onSelect={(url) => {
          if (disabled) return;
          const at = Math.min(caret, value.length);
          const lead = at > 0 && !/\s/.test(value[at - 1]) ? " " : "";
          const trail = /\s/.test(value[at] ?? "") ? "" : " ";
          insertText(`${lead}${url}${trail}`);
        }}
      />
    </div>
  );
}
