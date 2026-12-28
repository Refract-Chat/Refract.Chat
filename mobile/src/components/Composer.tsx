import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  type TextInputInstance,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useIsFocused } from "@react-navigation/native";
import * as Clipboard from "expo-clipboard";
import { Image as GifImage } from "expo-image";

import {
  emojiInMessage,
  findMentionQuery,
  formatCountdown,
  toApiErrorResponse,
  type IGifResult,
  type IMessage,
} from "@refract-chat/sdk";

import { useDeviceSettings } from "../contexts/DeviceSettingsContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import type { PendingAttachment, SendResult } from "../hooks/useChannelMessages";
import { useCacheOwner } from "../hooks/useCacheOwner";
import { useCustomEmoji } from "../hooks/useCustomEmoji";
import { useEmojiUsage } from "../hooks/useEmojiUsage";
import { useNativeImagePaste } from "../hooks/useNativeImagePaste";
import {
  pickDocuments,
  pickMedia,
  takePhoto,
  UploadRefused,
  uploadAttachment,
  type PickedFile,
} from "../lib/attachments";
import {
  clipboardImageFile,
  insertClipboardText,
  readClipboard,
  type ClipboardContent,
  type TextSelection,
} from "../lib/clipboard";
import { appendDraftGifs, gifProviders } from "../lib/gifDraft";
import type { IncomingShare } from "../lib/incomingShare";
import {
  contentToDraft,
  draftToContent,
  insertMention,
  mentionSuggestions,
  type DraftMentions,
  type MentionCandidate,
} from "../lib/mentionDraft";
import { alpha, fonts, radius } from "../theme";
import { GifPickerSheet } from "./GifPickerSheet";
import { EmojiPickerSheet, type PickedEmoji } from "./EmojiPickerSheet";
import { LocationPickerSheet } from "./LocationPickerSheet";
import { MentionSuggestions } from "./MentionSuggestions";
import { Icon } from "./Icon";
import { Sheet, SheetItem, SheetScrollView } from "./Sheet";
import { Text } from "./Text";

interface ComposerProps {
  keyboardVisible: boolean;
  placeholder: string;
  inputRef?: React.RefObject<TextInputInstance | null>;
  // why sending isn't possible here, shown instead of the input
  disabledReason?: string | null;
  canUpload: boolean;
  // who the next message replies to
  replyingTo: string | null;
  onCancelReply: () => void;
  editing: IMessage | null;
  onCancelEdit: () => void;
  onSaveEdit: (content: string) => Promise<string | null>;
  // when slow mode lets you send again
  slowModeUntil: number | null;
  onSend: (content: string, attachments: PendingAttachment[]) => Promise<SendResult>;
  onTyping: () => void;
  onStopTyping: () => void;
  /** what another app shared, given to this conversation (lib/incomingShare) */
  incoming?: IncomingShare | null;
  /** it has been taken into the draft */
  onIncomingTaken?: (id: string) => void;
  /** who and what may be mentioned here (hooks/useMentionCandidates) */
  mentions?: readonly MentionCandidate[];
  /** an `@` has been typed: a chance to load the full lists */
  onMentionSearch?: () => void;
}

// how long a sheet takes to slide away before another modal can open
const SHEET_CLOSE_MS = 350;
const NO_MENTIONS: readonly MentionCandidate[] = [];

interface Upload {
  key: string;
  file: PickedFile;
  state: "uploading" | "ready" | "failed";
  uploaded?: PendingAttachment;
}

/** seconds left on a cooldown, ticking down */
function useCountdown(until: number | null): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (until === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);
  return until === null ? 0 : Math.max(0, (until - now) / 1000);
}

/** The web's message input: a glass pill, with what you're replying to or editing above it. */
export function Composer({
  keyboardVisible,
  placeholder,
  inputRef: suppliedInputRef,
  disabledReason,
  canUpload,
  replyingTo,
  onCancelReply,
  editing,
  onCancelEdit,
  onSaveEdit,
  slowModeUntil,
  onSend,
  onTyping,
  onStopTyping,
  incoming,
  onIncomingTaken,
  mentions = NO_MENTIONS,
  onMentionSearch,
}: ComposerProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const { instance } = useSession();
  const cacheOwner = useCacheOwner();
  const { settings } = useDeviceSettings();
  const conversationFocused = useIsFocused();
  const { preferences } = usePreferences();
  const providers = gifProviders(instance?.gifs);
  const localInputRef = useRef<TextInputInstance>(null);
  const inputRef = suppliedInputRef ?? localInputRef;
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [gifs, setGifs] = useState<IGifResult[]>([]);
  const [choosingGif, setChoosingGif] = useState(false);
  const [choosingEmoji, setChoosingEmoji] = useState(false);
  const { byName: customEmojiByName } = useCustomEmoji();
  const { recordEmojiUse } = useEmojiUsage();
  const [choosingLocation, setChoosingLocation] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [pasting, setPasting] = useState(false);
  const selectionRef = useRef<TextSelection>({ start: 0, end: 0 });
  // where the caret is, for the mention picker; null while a range is selected
  const [caret, setCaret] = useState<number | null>(0);
  const select = (selection: TextSelection) => {
    selectionRef.current = selection;
    setCaret(selection.start === selection.end ? selection.end : null);
  };
  // each @name picked into the draft and the token it is sent as, kept while the composer is
  const draftMentionsRef = useRef<DraftMentions>(new Map());
  const mentionsRef = useRef(mentions);
  mentionsRef.current = mentions;
  const textRef = useRef(text);
  textRef.current = text;
  const mountedRef = useRef(true);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const locationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingLocationRef = useRef(false);
  const locationAllowedRef = useRef(conversationFocused && !disabledReason);
  locationAllowedRef.current = conversationFocused && !disabledReason;
  const revisionRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
      if (locationTimerRef.current) clearTimeout(locationTimerRef.current);
      pendingLocationRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (!conversationFocused || disabledReason) {
      pendingLocationRef.current = false;
      if (locationTimerRef.current) clearTimeout(locationTimerRef.current);
      locationTimerRef.current = null;
      setChoosing(false);
      setChoosingLocation(false);
      setChoosingEmoji(false);
      setChoosingGif(false);
    }
  }, [conversationFocused, disabledReason]);
  // the draft set aside while editing, put back after
  const draftRef = useRef<{ text: string; gifs: IGifResult[] }>({ text: "", gifs: [] });
  const previousEditingIdRef = useRef<number | null>(null);
  const waiting = useCountdown(slowModeUntil);

  // starting an edit fills the input with the message; finishing puts the draft back
  const editingId = editing?.id ?? null;
  useEffect(() => {
    revisionRef.current++;
    setChoosingEmoji(false);
    if (editing) {
      if (previousEditingIdRef.current === null) draftRef.current = { text, gifs };
      // people and roles read as names, as they do when picked
      const draft = contentToDraft(
        editing.content,
        (token) => mentionsRef.current.find((candidate) => candidate.token === token)?.text,
      );
      for (const [name, token] of draft.mentions) draftMentionsRef.current.set(name, token);
      setText(draft.text);
      setGifs([]);
      select({ start: draft.text.length, end: draft.text.length });
      inputRef.current?.focus();
    } else {
      setText(draftRef.current.text);
      setGifs(draftRef.current.gifs);
      select({ start: draftRef.current.text.length, end: draftRef.current.text.length });
      draftRef.current = { text: "", gifs: [] };
    }
    previousEditingIdRef.current = editingId;
    // only when what's being edited changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingId]);

  useEffect(() => {
    if (replyingTo) inputRef.current?.focus();
  }, [inputRef, replyingTo]);

  // the home indicator only needs clearing while the keyboard isn't covering it
  const bottom = keyboardVisible ? 8 : Math.max(insets.bottom, 8);
  const ready = uploads.filter((upload) => upload.state === "ready" && upload.uploaded);
  const busy = uploads.some((upload) => upload.state === "uploading");
  const hasContent = text.trim().length > 0 || gifs.length > 0 || (!editing && ready.length > 0);
  const slowed = !editing && waiting > 0;
  const canSend = hasContent && !busy && !slowed;

  // the @name being typed before the caret, and who it could be; none once it is a name already picked
  const mentionQuery = caret === null ? null : findMentionQuery(text, caret);
  const mentionPicked =
    !!mentionQuery && draftMentionsRef.current.has(text.slice(mentionQuery.start, mentionQuery.end));
  const mentionTerm = mentionQuery && !mentionPicked ? mentionQuery.term : null;
  const suggestions = useMemo(
    () => (mentionTerm === null ? [] : mentionSuggestions(mentions, mentionTerm)),
    [mentions, mentionTerm],
  );
  const onMentionSearchRef = useRef(onMentionSearch);
  onMentionSearchRef.current = onMentionSearch;
  const mentionSearching = mentionQuery !== null;
  useEffect(() => {
    if (mentionSearching) onMentionSearchRef.current?.();
  }, [mentionSearching]);
  // a pick moves the caret past the name once the input holds it
  const pendingCaretRef = useRef<number | null>(null);
  useEffect(() => {
    const pending = pendingCaretRef.current;
    if (pending === null) return;
    pendingCaretRef.current = null;
    inputRef.current?.setSelection(pending, pending);
  }, [text, inputRef]);
  // Extend the solid composer color beneath the keyboard's rounded corners.
  // Keep it below the composer so it cannot paint over the message viewport.
  const keyboardBackground = (
    <View pointerEvents="none" style={[styles.keyboardBackground, { height: windowHeight }]} />
  );

  const startUploads = (files: PickedFile[]) => {
    const fresh = files.map((file, index) => ({
      key: `${Date.now()}-${index}-${file.name}`,
      file,
      state: "uploading" as const,
    }));
    setUploads((previous) => [...previous, ...fresh]);
    revisionRef.current++;
    for (const upload of fresh) void runUpload(upload);
  };

  const runUpload = async (upload: Upload) => {
    setUploads((previous) =>
      previous.map((item) => (item.key === upload.key ? { ...item, state: "uploading" } : item)),
    );
    try {
      const uploaded = await uploadAttachment(upload.file, cacheOwner, instance?.uploads);
      setUploads((previous) =>
        previous.map((item) => (item.key === upload.key ? { ...item, state: "ready", uploaded } : item)),
      );
    } catch (caught) {
      if (caught instanceof UploadRefused) setError(caught.message);
      else {
        console.warn("upload failed", caught);
        setError(toApiErrorResponse(caught).message ?? `${upload.file.name} couldn't be uploaded.`);
      }
      setUploads((previous) => previous.map((item) => (item.key === upload.key ? { ...item, state: "failed" } : item)));
    }
  };

  // a share from another app: its text joins the draft, its files start uploading, ready to send
  const incomingId = incoming?.id ?? null;
  useEffect(() => {
    if (!incoming) return;
    onIncomingTaken?.(incoming.id);
    const problems: string[] = [];
    if (incoming.text) {
      const current = textRef.current.replace(/\s+$/, "");
      const next = current ? `${current}\n${incoming.text}` : incoming.text;
      revisionRef.current++;
      textRef.current = next;
      select({ start: next.length, end: next.length });
      setText(next);
    }
    if (incoming.files.length > 0) {
      if (canUpload && !editing) startUploads(incoming.files);
      else problems.push("Files can't be attached here.");
    }
    if (incoming.dropped > 0) {
      problems.push(`${incoming.dropped} shared ${incoming.dropped === 1 ? "file" : "files"} couldn't be added.`);
    }
    setError(problems.length > 0 ? problems.join(" ") : null);
    // once for each share
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingId]);

  const onPasteInputReady = useNativeImagePaste({
    inputRef,
    enabled: conversationFocused && canUpload && !editing && !disabledReason,
    onPaste: (files) => {
      setError(null);
      startUploads(files);
    },
    onError: setError,
  });

  const choose = async (picker: () => Promise<PickedFile[]>) => {
    setChoosing(false);
    setError(null);
    // iOS won't present the picker while the sheet is still sliding away
    await new Promise((resolve) => setTimeout(resolve, SHEET_CLOSE_MS));
    try {
      const files = await picker();
      if (files.length > 0) startUploads(files);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Couldn't open the picker.");
    }
  };

  const showPendingLocation = () => {
    if (locationTimerRef.current) clearTimeout(locationTimerRef.current);
    locationTimerRef.current = null;
    if (!pendingLocationRef.current) return;
    pendingLocationRef.current = false;
    if (mountedRef.current && locationAllowedRef.current) setChoosingLocation(true);
  };

  const chooseLocation = () => {
    Keyboard.dismiss();
    if (locationTimerRef.current) clearTimeout(locationTimerRef.current);
    locationTimerRef.current = null;
    pendingLocationRef.current = true;
    setChoosing(false);
    // UIKit can still be dismissing the options modal after a fixed delay.
    // Wait for its native completion before presenting the location modal.
    if (Platform.OS !== "ios") {
      locationTimerRef.current = setTimeout(showPendingLocation, SHEET_CLOSE_MS);
    }
  };

  const applyPaste = (content: ClipboardContent) => {
    if (!mountedRef.current) return;
    setChoosing(false);
    setError(null);
    try {
      let nextSelection = selectionRef.current;
      if (content.type === "image") {
        if (!canUpload || editing) {
          setError("Images can't be attached here. Paste text or send the image in a new message.");
          return;
        }
        startUploads([clipboardImageFile(content.data)]);
      } else {
        const next = insertClipboardText(textRef.current, selectionRef.current, content.text);
        revisionRef.current++;
        textRef.current = next.text;
        select(next.selection);
        nextSelection = next.selection;
        setText(next.text);
        if (content.text && !editing) onTyping();
      }
      // A native sheet must finish dismissing before the input can take focus.
      setTimeout(() => {
        if (!mountedRef.current) return;
        inputRef.current?.focus();
        select(nextSelection);
        inputRef.current?.setNativeProps({ selection: nextSelection });
      }, SHEET_CLOSE_MS);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Couldn't paste from the clipboard.");
    }
  };

  const paste = async () => {
    if (pasting) return;
    setPasting(true);
    setError(null);
    try {
      const content = await readClipboard(canUpload && !editing);
      if (!mountedRef.current) return;
      setChoosing(false);
      if (content) applyPaste(content);
      else setError("No text or image could be pasted. Copy something first, or allow clipboard access.");
    } catch {
      if (mountedRef.current) {
        setChoosing(false);
        setError("Couldn't read the clipboard. Touch and hold the message field to use Paste.");
      }
    } finally {
      if (mountedRef.current) setPasting(false);
    }
  };

  const selectGif = (gif: IGifResult) => {
    setChoosingGif(false);
    setError(null);
    setGifs((previous) => [...previous, gif]);
    revisionRef.current++;
    if (!editing) onTyping();
    // The search field belongs to a native modal; let it close before focusing the draft.
    if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
    focusTimerRef.current = setTimeout(() => {
      if (mountedRef.current) inputRef.current?.focus();
    }, SHEET_CLOSE_MS);
  };

  const pickMention = (candidate: MentionCandidate) => {
    if (!mentionQuery) return;
    const next = insertMention(text, mentionQuery, candidate);
    if (candidate.text !== candidate.token) draftMentionsRef.current.set(candidate.text, candidate.token);
    revisionRef.current++;
    textRef.current = next.text;
    pendingCaretRef.current = next.caret;
    select({ start: next.caret, end: next.caret });
    setText(next.text);
    if (error) setError(null);
    if (!editing) onTyping();
  };

  const selectEmoji = (picked: PickedEmoji) => {
    setChoosingEmoji(false);
    // The same selection-aware insertion as Paste preserves drafts and edits.
    applyPaste({ type: "text", text: "emoji" in picked ? picked.emoji : `:${picked.name}:` });
  };

  const send = async () => {
    if (!canSend) return;
    const draftText = text;
    const draftGifs = gifs;
    const content = appendDraftGifs(draftToContent(draftText, draftMentionsRef.current), draftGifs);
    setError(null);

    if (editing) {
      const failure = await onSaveEdit(content);
      if (failure) setError(failure);
      else onCancelEdit();
      return;
    }

    // what is sent counts towards the quick reactions, as on the web; an edit does not
    recordEmojiUse(emojiInMessage(draftText, (name) => customEmojiByName.get(name)?.id));
    const attachments = ready.map((upload) => upload.uploaded!);
    setText("");
    setGifs([]);
    const clearedRevision = ++revisionRef.current;
    setUploads((previous) => previous.filter((upload) => !ready.includes(upload)));
    const result = await onSend(content, attachments);
    if (result.error) setError(result.error);
    if (result.restoreDraft && mountedRef.current && revisionRef.current === clearedRevision) {
      setText(draftText);
      setGifs(draftGifs);
    }
  };

  if (disabledReason) {
    return (
      <View style={[styles.container, { paddingBottom: bottom }]}>
        {keyboardBackground}
        <View style={styles.disabled}>
          <Icon name="lock" size={15} color={colors.faint} />
          <Text style={styles.disabledText}>{disabledReason}</Text>
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.container, { paddingBottom: bottom }]}>
      {keyboardBackground}
      {editing ? (
        <ContextBar icon="pencil" text="Editing message" onCancel={onCancelEdit} />
      ) : replyingTo ? (
        <ContextBar icon="corner-up-left" text={`Replying to ${replyingTo}`} onCancel={onCancelReply} />
      ) : null}

      {!editing && uploads.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.uploads}>
          {uploads.map((upload) => (
            <Pressable
              key={upload.key}
              onPress={() => (upload.state === "failed" ? void runUpload(upload) : undefined)}
              style={styles.upload}>
              {upload.file.isImage ? (
                <Image source={{ uri: upload.file.uri }} style={styles.uploadImage} />
              ) : (
                <View style={styles.uploadFile}>
                  <Icon name="file" size={20} color={colors.muted} />
                  <Text style={styles.uploadName} numberOfLines={2}>
                    {upload.file.name}
                  </Text>
                </View>
              )}
              {upload.state !== "ready" ? (
                <View style={[styles.uploadShade, upload.state === "failed" && styles.uploadFailed]}>
                  {upload.state === "uploading" ? (
                    <ActivityIndicator color={colors.text} />
                  ) : (
                    <Icon name="refresh-cw" size={18} color={colors.text} />
                  )}
                </View>
              ) : null}
              <Pressable
                onPress={() => setUploads((previous) => previous.filter((item) => item.key !== upload.key))}
                hitSlop={8}
                accessibilityLabel={`Remove ${upload.file.name}`}
                style={styles.uploadRemove}>
                <Icon name="x" size={12} color={colors.text} />
              </Pressable>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      {gifs.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.uploads}>
          {gifs.map((gif, index) => (
            <View key={`${gif.provider}:${gif.id}:${index}`} style={styles.gifPreview}>
              <GifImage
                source={{ uri: gif.previewUrl }}
                contentFit="contain"
                autoplay={preferences.autoplayGifs ?? true}
                useAppleWebpCodec={false}
                cachePolicy="disk"
                accessibilityLabel={gif.title || "Selected GIF"}
                style={styles.uploadImage}
              />
              <View pointerEvents="none" style={styles.gifBadge}>
                <Text style={styles.gifBadgeText}>GIF</Text>
              </View>
              <Pressable
                onPress={() => {
                  setGifs((previous) => previous.filter((_, at) => at !== index));
                  revisionRef.current++;
                }}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`Remove ${gif.title || "GIF"}`}
                style={styles.uploadRemove}>
                <Icon name="x" size={12} color={colors.text} />
              </Pressable>
            </View>
          ))}
        </ScrollView>
      ) : null}

      {slowed ? (
        <View style={styles.slowMode}>
          <Icon name="timer" size={13} color={colors.faint} />
          <Text style={styles.slowModeText}>Slow mode · you can send again in {formatCountdown(waiting)}</Text>
        </View>
      ) : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {suggestions.length > 0 ? <MentionSuggestions suggestions={suggestions} onPick={pickMention} /> : null}

      <View style={styles.row}>
        <Pressable
          onPress={() => {
            pendingLocationRef.current = false;
            if (locationTimerRef.current) clearTimeout(locationTimerRef.current);
            locationTimerRef.current = null;
            setChoosing(true);
          }}
          accessibilityRole="button"
          accessibilityLabel="Message options"
          hitSlop={6}
          style={({ pressed }) => [styles.plus, pressed && styles.pressed]}>
          <Icon name="plus" size={20} color={colors.muted} />
        </Pressable>
        <View style={[styles.bar, focused && styles.barFocused]}>
          <TextInput
            ref={inputRef}
            onLayout={onPasteInputReady}
            value={text}
            onChangeText={(value) => {
              revisionRef.current++;
              textRef.current = value;
              setText(value);
              if (error) setError(null);
              if (value && !editing) onTyping();
              else onStopTyping();
            }}
            onSelectionChange={(event) => select(event.nativeEvent.selection)}
            onFocus={() => {
              setFocused(true);
              onPasteInputReady();
            }}
            onBlur={() => {
              setFocused(false);
              onStopTyping();
            }}
            placeholder={placeholder}
            placeholderTextColor={colors.faint}
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            keyboardAppearance={colors.light ? "light" : "dark"}
            contextMenuHidden={false}
            multiline
            style={styles.input}
          />
          <Pressable
            onPress={() => {
              Keyboard.dismiss();
              setChoosingEmoji(true);
            }}
            accessibilityRole="button"
            accessibilityLabel="Add emoji"
            style={({ pressed }) => [styles.gifButton, pressed && styles.pressed]}>
            <Icon name="smile" size={21} color={colors.muted} />
          </Pressable>
          {providers.length > 0 ? (
            <Pressable
              onPress={() => {
                Keyboard.dismiss();
                setChoosingGif(true);
              }}
              accessibilityRole="button"
              accessibilityLabel="Add GIF"
              style={({ pressed }) => [styles.gifButton, pressed && styles.pressed]}>
              <Text style={styles.gifButtonText}>GIF</Text>
            </Pressable>
          ) : null}
          {hasContent ? (
            <Pressable
              onPress={send}
              disabled={!canSend}
              accessibilityRole="button"
              accessibilityLabel={editing ? "Save" : "Send"}
              hitSlop={6}
              style={({ pressed }) => [styles.send, !canSend && styles.sendIdle, pressed && styles.pressed]}>
              {busy ? (
                <ActivityIndicator size="small" color={colors.text} />
              ) : editing ? (
                <Icon name="check" size={20} color={colors.text} />
              ) : (
                <Icon name="send-horizontal" size={20} color={colors.text} fill={colors.text} />
              )}
            </Pressable>
          ) : null}
        </View>
      </View>

      <Sheet
        visible={choosing}
        onClose={() => setChoosing(false)}
        onDismiss={showPendingLocation}
        title="Message options">
        <SheetScrollView keyboardShouldPersistTaps="handled">
          <SheetItem
            icon={<Icon name="map-pin" color={colors.muted} />}
            label="Share a location"
            onPress={chooseLocation}
          />
          {Clipboard.isPasteButtonAvailable ? (
            <View style={styles.pasteRow}>
              <Clipboard.ClipboardPasteButton
                acceptedContentTypes={canUpload && !editing ? ["plain-text", "url", "image"] : ["plain-text", "url"]}
                imageOptions={{ format: "png" }}
                onPress={applyPaste}
                foregroundColor={colors.text}
                backgroundColor={colors.surface}
                style={styles.pasteButton}
              />
            </View>
          ) : (
            <SheetItem
              icon={<Icon name="copy" color={colors.muted} />}
              label={pasting ? "Pasting…" : "Paste from clipboard"}
              disabled={pasting}
              onPress={() => void paste()}
            />
          )}
          {canUpload && !editing ? (
            <>
              <SheetItem
                icon={<Icon name="camera" color={colors.muted} />}
                label="Take a photo"
                onPress={() => void choose(() => takePhoto({ smaller: settings.smallerPhotos }))}
              />
              <SheetItem
                icon={<Icon name="image" color={colors.muted} />}
                label="Photo or video"
                onPress={() => void choose(() => pickMedia({ smaller: settings.smallerPhotos }))}
              />
              <SheetItem
                icon={<Icon name="paperclip" color={colors.muted} />}
                label="File"
                onPress={() => void choose(pickDocuments)}
              />
            </>
          ) : null}
        </SheetScrollView>
      </Sheet>
      <GifPickerSheet
        visible={choosingGif && providers.length > 0}
        providers={providers}
        onClose={() => setChoosingGif(false)}
        onSelect={selectGif}
      />
      <EmojiPickerSheet
        visible={choosingEmoji}
        title="Add emoji"
        onClose={() => setChoosingEmoji(false)}
        onPick={selectEmoji}
      />
      <LocationPickerSheet
        visible={choosingLocation}
        onClose={() => setChoosingLocation(false)}
        onSelect={(url) => {
          setChoosingLocation(false);
          applyPaste({ type: "text", text: ` ${url} ` });
        }}
      />
    </View>
  );
}

function ContextBar({
  icon,
  text,
  onCancel,
}: {
  icon: "pencil" | "corner-up-left";
  text: string;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <View style={styles.context}>
      <Icon name={icon} size={14} color={colors.muted} />
      <Text style={styles.contextText} numberOfLines={1}>
        {text}
      </Text>
      <Pressable onPress={onCancel} hitSlop={10} accessibilityLabel="Cancel">
        <Icon name="x" size={16} color={colors.faint} />
      </Pressable>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  container: {
    paddingHorizontal: 12,
    paddingTop: 8,
    gap: 6,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    backgroundColor: colors.panel,
  },
  keyboardBackground: {
    position: "absolute",
    top: "100%",
    left: 0,
    right: 0,
    backgroundColor: colors.panel,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
  },
  plus: {
    width: 40,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  pasteRow: {
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  pasteButton: {
    width: 120,
    height: 44,
  },
  bar: {
    flex: 1,
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    minHeight: 48,
    paddingLeft: 18,
    paddingRight: 5,
    paddingVertical: 4,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.input,
  },
  barFocused: {
    borderColor: alpha(colors.accent, 0.5),
  },
  input: {
    flex: 1,
    maxHeight: 130,
    minHeight: 38,
    paddingTop: 9,
    paddingBottom: 9,
    color: colors.text,
    fontFamily: fonts.regular,
    fontSize: 16,
  },
  // the web's send button is its glyph alone; the room around it here is for a thumb
  send: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
  gifButton: {
    width: 40,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
  },
  gifButtonText: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: "700",
  },
  sendIdle: {
    opacity: 0.45,
  },
  pressed: {
    opacity: 0.75,
  },
  context: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 6,
  },
  contextText: {
    flex: 1,
    color: colors.muted,
    fontSize: 12,
  },
  uploads: {
    gap: 8,
    paddingVertical: 2,
  },
  upload: {
    width: 64,
    height: 64,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    overflow: "hidden",
    backgroundColor: colors.surface,
  },
  uploadImage: {
    width: "100%",
    height: "100%",
  },
  gifPreview: {
    width: 112,
    height: 80,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    overflow: "hidden",
    backgroundColor: colors.surface,
  },
  gifBadge: {
    position: "absolute",
    bottom: 3,
    left: 3,
    paddingHorizontal: 4,
    borderRadius: radius.sm,
    backgroundColor: alpha(colors.bg, 0.8),
  },
  gifBadgeText: {
    color: colors.text,
    fontSize: 10,
    fontWeight: "700",
  },
  uploadFile: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    padding: 4,
  },
  uploadName: {
    color: colors.muted,
    fontSize: 9,
    textAlign: "center",
  },
  uploadShade: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: alpha(colors.bg, 0.6),
  },
  uploadFailed: {
    backgroundColor: alpha(colors.dangerStrong, 0.5),
  },
  uploadRemove: {
    position: "absolute",
    top: 3,
    right: 3,
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: alpha(colors.bg, 0.8),
  },
  slowMode: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 6,
  },
  slowModeText: {
    color: colors.faint,
    fontSize: 12,
  },
  disabled: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: 48,
    borderRadius: 24,
    backgroundColor: colors.input,
  },
  disabledText: {
    color: colors.faint,
    fontSize: 14,
  },
  error: {
    color: colors.danger,
    fontSize: 12,
    marginLeft: 6,
  },
}));
