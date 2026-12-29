import { Fragment, memo, useMemo, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import {
  CUSTOM_EMOJI_TOKEN_PATTERN_SOURCE,
  ICustomEmoji,
  emojiMedia,
  findCodeLanguage,
  type MessageEmoji,
  parseOpenStreetMapLocation,
  type MessageMention,
} from "@refract-chat/sdk";
import type { CodeTokenKind } from "@refract-chat/sdk/highlight";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useHighlightedCode } from "../hooks/useHighlightedCode";
import { useDisplayName } from "../hooks/useDisplayName";
import { useServerRoles } from "../hooks/useServers";
import { mentionLabel } from "../lib/mentions";
import { linkedInvite } from "../lib/invites";
import { messageGuidFromLink, messageLinks } from "../lib/messageLinks";
import { InviteLinkCard } from "./invites/InviteLinkCard";
import { GifLabel, InlineGif } from "./InlineGif";
import { LocationPreview } from "./LocationPreview";

import { getAssetUrl } from "../lib/media";
import { parseMessageMarkdown, type BlockNode, type InlineNode } from "../lib/messageMarkdown";
import { useCurrentChannel } from "../hooks/useSelection";

// `:name:` where name follows CUSTOM_EMOJI_NAME_PATTERN
const EMOJI_TOKEN_PATTERN = new RegExp(`<[^>\\n]*>|${CUSTOM_EMOJI_TOKEN_PATTERN_SOURCE}`, "g");

// a message that is nothing but emoji renders them large, and the fewer there
// are the larger they get - past this many it reads as content, not an emote
const JUMBO_EMOJI_LIMIT = 2;

const graphemeSegmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

/**
 * Count the emoji in a run of text, or bail out if it contains anything else.
 *
 * Splitting on graphemes matters because a single emoji is often several code
 * points - skin tones, ZWJ families and flags would otherwise each count as
 * two or three and never qualify as jumbo.
 */
function countUnicodeEmoji(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return 0;

  const graphemes = graphemeSegmenter ? graphemeSegmenter.segment(trimmed) : trimmed;

  let count = 0;

  for (const entry of graphemes) {
    const grapheme = typeof entry === "string" ? entry : entry.segment;
    if (/^\s+$/.test(grapheme)) continue;
    if (!/\p{Extended_Pictographic}/u.test(grapheme)) return null;
    count += 1;
    if (count > JUMBO_EMOJI_LIMIT) return null;
  }

  return count;
}

/**
 * How large to draw the emoji, given the whole message.
 *
 * Returns 0 for anything that is not a single paragraph of pure emoji, in which
 * case everything stays at body size.
 */
function jumboEmojiCount(blocks: BlockNode[], customEmojiByName: Record<string, ICustomEmoji>): number {
  if (blocks.length !== 1) return 0;

  const block = blocks[0];
  if (block.type !== "paragraph") return 0;

  let total = 0;

  const visit = (nodes: InlineNode[]): boolean => {
    for (const node of nodes) {
      if (node.type === "emoji") {
        total += 1;
        continue;
      }
      if (node.type === "text") {
        // count emoji tokens, then check whatever is left is emoji or spaces
        let remaining = "";
        let lastIndex = 0;
        const pattern = new RegExp(EMOJI_TOKEN_PATTERN.source, "g");
        let match: RegExpExecArray | null;

        while ((match = pattern.exec(node.value)) !== null) {
          if (!match[1] || !customEmojiByName[match[1].toLowerCase()]) continue;
          remaining += node.value.slice(lastIndex, match.index);
          total += 1;
          lastIndex = match.index + match[0].length;
        }

        remaining += node.value.slice(lastIndex);

        const unicodeCount = countUnicodeEmoji(remaining);
        if (unicodeCount === null) return false;
        total += unicodeCount;
        continue;
      }

      // any formatting mark means this is not a bare emoji message
      return false;
    }

    return true;
  };

  if (!visit(block.children)) return 0;

  return total > 0 && total <= JUMBO_EMOJI_LIMIT ? total : 0;
}

interface EmojiSizes {
  custom: string;
  unicode: string;
}

/** Split text on `:name:` and swap in the emoji images. */
function renderTextWithEmoji(
  text: string,
  customEmojiByName: Record<string, ICustomEmoji>,
  sizes: EmojiSizes,
  keyPrefix: string,
): ReactNode[] {
  if (Object.keys(customEmojiByName).length === 0) {
    return [
      sizes.unicode ? (
        <span key={`${keyPrefix}-0`} className={sizes.unicode}>
          {text}
        </span>
      ) : (
        text
      ),
    ];
  }

  const out: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;

  const pattern = new RegExp(EMOJI_TOKEN_PATTERN.source, "g");
  let match: RegExpExecArray | null;

  const pushText = (value: string) => {
    if (value.length === 0) return;
    out.push(
      sizes.unicode ? (
        <span key={`${keyPrefix}-t${key++}`} className={sizes.unicode}>
          {value}
        </span>
      ) : (
        <Fragment key={`${keyPrefix}-t${key++}`}>{value}</Fragment>
      ),
    );
  };

  while ((match = pattern.exec(text)) !== null) {
    if (!match[1]) continue;
    const emoji = customEmojiByName[match[1].toLowerCase()];
    if (!emoji) continue;

    pushText(text.slice(lastIndex, match.index));

    out.push(
      <img
        key={`${keyPrefix}-e${key++}`}
        src={getAssetUrl(emoji.media) || undefined}
        alt={`:${emoji.name}:`}
        title={`:${emoji.name}:`}
        loading="lazy"
        className={`inline-block object-contain ${sizes.custom} ${
          sizes.unicode ? "align-middle" : "align-text-bottom"
        }`}
      />,
    );

    lastIndex = match.index + match[0].length;
  }

  pushText(text.slice(lastIndex));
  return out;
}

function SpoilerText({ children }: { children: (revealed: boolean) => ReactNode }) {
  const [revealed, setRevealed] = useState(false);

  return (
    <span
      role="button"
      tabIndex={0}
      onClick={(event) => {
        // the click that reveals a hidden link must not also follow it
        if (!revealed) event.preventDefault();
        setRevealed(true);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") setRevealed(true);
      }}
      title={revealed ? undefined : "click to reveal"}
      className={
        revealed
          ? "rounded bg-foreground/10 px-0.5"
          : "cursor-pointer rounded bg-foreground/25 px-0.5 text-transparent select-none [&_a]:pointer-events-none [&_a]:text-transparent [&_a]:decoration-transparent"
      }>
      {children(revealed)}
    </span>
  );
}

function PortableEmoji({ emoji, className }: { emoji: MessageEmoji; className: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const src = getAssetUrl(emojiMedia(emoji));
  const label = `:${emoji.name}:`;
  if (!src || failedUrl === src) return <span>{label}</span>;
  return (
    <img src={src} alt={label} title={label} loading="lazy" className={className} onError={() => setFailedUrl(src)} />
  );
}

// each kind's colour is a palette variable (styles/theme.css), so colour themes and a person's own CSS restyle it
const CODE_TOKEN_CLASSES: Record<CodeTokenKind, string> = {
  keyword: "text-[var(--code-keyword)]",
  builtin: "text-[var(--code-builtin)]",
  type: "text-[var(--code-type)]",
  function: "text-[var(--code-function)]",
  variable: "text-[var(--code-variable)]",
  constant: "text-[var(--code-constant)]",
  number: "text-[var(--code-constant)]",
  string: "text-[var(--code-string)]",
  regexp: "text-[var(--code-regexp)]",
  comment: "text-[var(--code-comment)] italic",
  meta: "text-[var(--code-meta)]",
  tag: "text-[var(--code-tag)]",
  attribute: "text-[var(--code-attribute)]",
  operator: "text-[var(--code-operator)]",
  punctuation: "text-[var(--code-punctuation)]",
  heading: "text-[var(--code-function)] font-semibold",
  emphasis: "italic",
  strong: "font-semibold",
  link: "text-[var(--code-regexp)] underline",
  addition: "text-[var(--code-addition)]",
  deletion: "text-[var(--code-deletion)]",
};

function CodeBlock({ language, value }: { language: string | null; value: string }) {
  const [copied, setCopied] = useState(false);
  const tokens = useHighlightedCode(value, language);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard can be blocked; the text is still selectable
    }
  };

  return (
    <div className="group/code relative my-1 overflow-hidden rounded-lg border border-foreground/15 bg-foreground/5">
      <div className="flex items-center justify-between border-b border-foreground/10 px-3 py-1">
        <span className="text-[10px] uppercase tracking-wide text-foreground/40">
          {findCodeLanguage(language)?.label ?? language ?? "code"}
        </span>
        <button
          type="button"
          onClick={copy}
          title="copy code"
          className="text-foreground/40 opacity-0 transition-all hover:text-foreground group-hover/code:opacity-100">
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
      </div>
      <pre className="custom-scrollbar overflow-x-auto px-3 py-2">
        <code
          className="font-mono text-xs leading-relaxed whitespace-pre text-foreground/90"
          data-language={language ?? undefined}>
          {tokens
            ? tokens.map((token, index) =>
                token.kind ? (
                  <span key={index} className={CODE_TOKEN_CLASSES[token.kind]}>
                    {token.text}
                  </span>
                ) : (
                  <Fragment key={index}>{token.text}</Fragment>
                ),
              )
            : value}
        </code>
      </pre>
    </div>
  );
}

function MentionChip({ mention }: { mention: MessageMention }) {
  const currentUserId = useCurrentUser()?.id;
  const currentChannel = useCurrentChannel();
  const roles = useServerRoles(currentChannel?.serverId);
  const getDisplayName = useDisplayName();
  // named as the server of the channel on screen knows them, so a nickname
  // change shows up in messages already sent
  const userName = (userId: number) => getDisplayName(userId, currentChannel?.serverId, `user-${userId}`);
  const mentionsMe = mention.type === "user" && mention.id === currentUserId;
  const tone = mentionsMe ? "bg-amber-400/20 font-bold text-amber-300" : "bg-primary/20 font-medium text-primary";
  return (
    <span className={`rounded px-1 ${tone}`} data-mention-type={mention.type}>
      @{mentionLabel(mention, userName, roles)}
    </span>
  );
}

function renderInline(
  nodes: InlineNode[],
  customEmojiByName: Record<string, ICustomEmoji>,
  sizes: EmojiSizes,
  keyPrefix: string,
  compact: boolean,
  allowPreviews = true,
): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;

    switch (node.type) {
      case "mention":
        return <MentionChip key={key} mention={node.mention} />;
      case "gif":
        return compact ? <GifLabel key={key} /> : <InlineGif key={key} gif={node.gif} />;
      case "emoji":
        return (
          <PortableEmoji
            key={key}
            emoji={node.emoji}
            className={`inline-block object-contain ${sizes.custom} ${sizes.unicode ? "align-middle" : "align-text-bottom"}`}
          />
        );
      case "text":
        return <Fragment key={key}>{renderTextWithEmoji(node.value, customEmojiByName, sizes, key)}</Fragment>;

      // A shared pin carries its viewport in the URL, and an invite is drawn as
      // its server. Other links stay text; compact references never mount a
      // preview or nest an anchor in their button.
      case "link": {
        const previous = nodes[index - 1];
        const next = nodes[index + 1];
        const isLabeled =
          (previous?.type === "text" && /\]\(\s*<?$/.test(previous.value)) ||
          (next?.type === "text" && /^\]\(/.test(next.value));
        const previewed = !compact && !isLabeled && allowPreviews && /^https?:\/\//i.test(node.text);
        const location = previewed ? parseOpenStreetMapLocation(node.href) : null;
        if (location) return <LocationPreview key={key} location={location} />;
        if (compact) {
          return (
            <span key={key} className="text-primary">
              {node.text}
            </span>
          );
        }
        const anchor = (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            title={node.href}
            onClick={(event) => {
              // a link to a message here opens it in place; anything else, or a modified click, is an ordinary link
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              const guid = messageGuidFromLink(node.href);
              if (!guid) return;
              event.preventDefault();
              void messageLinks.open(guid);
            }}
            className="text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary">
            {node.text}
          </a>
        );
        const invite = previewed ? linkedInvite(node.href) : null;
        return invite ? (
          <InviteLinkCard key={key} link={invite}>
            {anchor}
          </InviteLinkCard>
        ) : (
          anchor
        );
      }

      // code is literal: no emoji substitution, no nested marks
      case "code":
        return (
          <code key={key} className="rounded bg-foreground/10 px-1 py-0.5 font-mono text-[0.85em] text-foreground/90">
            {node.value}
          </code>
        );

      case "bold":
        return (
          <strong key={key} className="font-semibold">
            {renderInline(node.children, customEmojiByName, sizes, key, compact, allowPreviews)}
          </strong>
        );

      case "italic":
        return <em key={key}>{renderInline(node.children, customEmojiByName, sizes, key, compact, allowPreviews)}</em>;

      case "underline":
        return (
          <span key={key} className="underline">
            {renderInline(node.children, customEmojiByName, sizes, key, compact, allowPreviews)}
          </span>
        );

      case "strike":
        return (
          <span key={key} className="line-through">
            {renderInline(node.children, customEmojiByName, sizes, key, compact, allowPreviews)}
          </span>
        );

      case "spoiler":
        return compact ? (
          <span key={key} className="rounded bg-foreground/25 px-0.5 text-transparent select-none">
            {renderInline(node.children, customEmojiByName, sizes, key, compact, false)}
          </span>
        ) : (
          <SpoilerText key={key}>
            {(revealed) =>
              renderInline(node.children, customEmojiByName, sizes, key, compact, allowPreviews && revealed)
            }
          </SpoilerText>
        );

      default:
        return null;
    }
  });
}

interface MessageContentProps {
  content: string;
  customEmojiByName: Record<string, ICustomEmoji>;
  className?: string;
  // a one-line preview names each GIF rather than drawing it, and shows links
  // as plain text, without nested copy or spoiler controls
  compact?: boolean;
}

/**
 * Render a message: a small markdown subset, with `:name:` swapped for custom
 * emoji images and bare http(s) urls made into links.
 *
 * Everything is built as React elements rather than html, so message text can
 * never introduce markup. Unmatched markers and unknown emoji names are left
 * exactly as typed, which means a message degrades to plain text instead of
 * losing content.
 */
export const MessageContent = memo(function MessageContent({
  content,
  customEmojiByName,
  className,
  compact = false,
}: MessageContentProps) {
  const blocks = useMemo(() => parseMessageMarkdown(content), [content]);
  const jumboCount = useMemo(() => jumboEmojiCount(blocks, customEmojiByName), [blocks, customEmojiByName]);

  // one emoji is the biggest, two are slightly smaller, three or more are
  // ordinary body text
  const sizes: EmojiSizes = {
    custom: jumboCount === 1 ? "h-12 w-12" : jumboCount === 2 ? "h-9 w-9" : "h-5 w-5",
    unicode: jumboCount === 1 ? "text-5xl leading-none" : jumboCount === 2 ? "text-4xl leading-none" : "",
  };

  if (blocks.length === 0) return <span className={className} />;

  return (
    <span className={`block min-w-0 max-w-full whitespace-pre-wrap [overflow-wrap:anywhere] ${className ?? ""}`}>
      {blocks.map((block, index) => {
        const key = `b${index}`;

        if (block.type === "codeBlock") {
          if (compact)
            return (
              <code key={key} className="font-mono text-[0.85em]">
                {block.value}
              </code>
            );
          return <CodeBlock key={key} language={block.language} value={block.value} />;
        }

        if (block.type === "quote") {
          return (
            <span key={key} className="my-0.5 flex gap-2">
              <span className="w-0.5 shrink-0 rounded-full bg-foreground/25" />
              <span className="min-w-0 text-foreground/70">
                {renderInline(block.children, customEmojiByName, sizes, key, compact)}
              </span>
            </span>
          );
        }

        return <Fragment key={key}>{renderInline(block.children, customEmojiByName, sizes, key, compact)}</Fragment>;
      })}
    </span>
  );
});
