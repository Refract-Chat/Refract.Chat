import { useMemo } from "react";
import { parseGifs, parseMentions, type ISearchMatch } from "@refract-chat/sdk";

import { useDisplayName } from "../hooks/useDisplayName";
import { useServerRoles } from "../hooks/useServers";
import { mentionLabel } from "../lib/mentions";
import { cn } from "./ui/utils";

// how much text to keep before the first match
const LEAD_CHARS = 48;

type Piece = { text: string; marked: boolean };

/**
 * Split a message into plain and matched pieces, with mention and GIF tokens
 * shown as text. The server never matches inside a token, so the two kinds of
 * span never overlap and the offsets stay valid against the raw content.
 */
function toPieces(content: string, matches: ISearchMatch[], tokenText: (start: number) => string | null): Piece[] {
  const spans = [
    ...parseMentions(content).map((mention) => ({ start: mention.start, end: mention.end, kind: "token" as const })),
    ...parseGifs(content).map((gif) => ({ start: gif.start, end: gif.end, kind: "token" as const })),
    ...matches.map((match) => ({ start: match.start, end: match.start + match.length, kind: "mark" as const })),
  ].sort((a, b) => a.start - b.start);

  const pieces: Piece[] = [];
  let at = 0;
  for (const span of spans) {
    // overlapping matches, or a match the content has moved away from
    if (span.start < at || span.end > content.length) continue;
    if (span.start > at) pieces.push({ text: content.slice(at, span.start), marked: false });
    pieces.push(
      span.kind === "mark"
        ? { text: content.slice(span.start, span.end), marked: true }
        : { text: tokenText(span.start) ?? "", marked: false },
    );
    at = span.end;
  }
  if (at < content.length) pieces.push({ text: content.slice(at), marked: false });
  return pieces;
}

/** keep only a little text ahead of the first match, so it shows in a clamped preview */
function trimLead(pieces: Piece[]): Piece[] {
  const first = pieces.findIndex((piece) => piece.marked);
  if (first <= 0) return pieces;

  let lead = pieces.slice(0, first).reduce((total, piece) => total + piece.text.length, 0);
  if (lead <= LEAD_CHARS) return pieces;

  const kept = pieces.slice();
  while (kept.length && !kept[0].marked && lead - kept[0].text.length >= LEAD_CHARS) {
    lead -= kept.shift()!.text.length;
  }
  if (!kept[0].marked && lead > LEAD_CHARS) {
    kept[0] = { ...kept[0], text: kept[0].text.slice(lead - LEAD_CHARS) };
  }
  return [{ text: "…", marked: false }, ...kept];
}

/** a search result's text, with what matched marked */
export function MessageSearchSnippet({
  content,
  matches,
  serverId,
  className,
}: {
  content: string;
  matches: ISearchMatch[];
  serverId: number | null;
  className?: string;
}) {
  const roles = useServerRoles(serverId);
  const getDisplayName = useDisplayName();

  const pieces = useMemo(() => {
    const mentions = new Map(parseMentions(content).map((mention) => [mention.start, mention]));
    const tokenText = (start: number) => {
      const mention = mentions.get(start);
      if (!mention) return "GIF";
      return `@${mentionLabel(mention, (userId) => getDisplayName(userId, serverId), roles)}`;
    };
    return trimLead(toPieces(content, matches, tokenText));
  }, [content, matches, serverId, getDisplayName, roles]);

  return (
    <p className={cn("break-words", className)}>
      {pieces.map((piece, index) =>
        piece.marked ? (
          <mark key={index} className="rounded-sm bg-primary/30 px-0.5 text-inherit">
            {piece.text}
          </mark>
        ) : (
          <span key={index}>{piece.text}</span>
        ),
      )}
    </p>
  );
}
