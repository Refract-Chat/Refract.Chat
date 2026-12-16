import {
  CUSTOM_EMOJI_TOKEN_PATTERN_SOURCE,
  gifMediaUrl,
  ICustomEmoji,
  parseGifs,
  parseMentions,
  type MessageGif,
  type MessageMention,
} from "@refract-chat/sdk";

import { getAssetUrl } from "./media";

export const EMOJI_NODE_ATTRIBUTE = "data-emoji-name";
export const MENTION_NODE_ATTRIBUTE = "data-mention-token";
export const GIF_NODE_ATTRIBUTE = "data-gif-token";

/**
 * The token a mention chip or GIF stands for, or null for anything else.
 *
 * Both are single, uneditable nodes that serialise to their token, so the
 * caret arithmetic treats them the same way.
 */
function atomToken(node: Node): string | null {
  if (!(node instanceof HTMLElement)) return null;
  return node.getAttribute(MENTION_NODE_ATTRIBUTE) ?? node.getAttribute(GIF_NODE_ATTRIBUTE);
}

// `:name:` where name follows CUSTOM_EMOJI_NAME_PATTERN
const EMOJI_TOKEN_PATTERN = new RegExp(CUSTOM_EMOJI_TOKEN_PATTERN_SOURCE, "g");

/**
 * Read the composer back out as plain text.
 *
 * Emoji images serialise to `:name:`, so what leaves the composer is exactly
 * what would have been typed - the rich rendering is presentation only and the
 * message body stays a plain string end to end.
 */
export function serializeComposer(root: HTMLElement): string {
  let out = "";

  const walk = (node: Node) => {
    const token = atomToken(node);
    if (token !== null) {
      out += token;
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.nodeValue ?? "";
      return;
    }

    if (node instanceof HTMLImageElement) {
      const name = node.getAttribute(EMOJI_NODE_ATTRIBUTE);
      if (name) out += `:${name}:`;
      return;
    }

    if (node instanceof HTMLBRElement) {
      // a <br> is a real line break, except the bogus trailing one browsers
      // append to keep an element focusable
      if (node !== root.lastChild) out += "\n";
      return;
    }

    node.childNodes.forEach(walk);
  };

  root.childNodes.forEach(walk);
  return out;
}

/** Length this node contributes to the serialized text. */
function serializedLength(node: Node): number {
  const token = atomToken(node);
  if (token !== null) return token.length;

  if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue ?? "").length;

  if (node instanceof HTMLBRElement) {
    return node.parentNode && node === node.parentNode.lastChild ? 0 : 1;
  }

  if (node instanceof HTMLImageElement) {
    const name = node.getAttribute(EMOJI_NODE_ATTRIBUTE);
    return name ? name.length + 2 : 0;
  }

  return Array.from(node.childNodes).reduce((length, child) => length + serializedLength(child), 0);
}

/**
 * The serialized-text offset of a DOM boundary point inside the composer, or
 * null when the point is not inside it.
 *
 * A point inside an uneditable atom - a selection dragged across a mention
 * chip can end in its text - counts as before the atom for the start of a
 * selection and after it for the end, so the atom is all in or all out.
 */
function offsetOfPoint(root: HTMLElement, container: Node, pointOffset: number, side: "start" | "end"): number | null {
  let offset = 0;
  let found = false;

  const walk = (node: Node) => {
    if (found) return;

    if (node === container) {
      if (node.nodeType === Node.TEXT_NODE) {
        offset += pointOffset;
      } else {
        // an element container: count the children before the offset
        for (let index = 0; index < pointOffset && index < node.childNodes.length; index += 1) {
          offset += serializedLength(node.childNodes[index]);
        }
      }
      found = true;
      return;
    }

    if (
      node.nodeType === Node.TEXT_NODE ||
      node instanceof HTMLImageElement ||
      node instanceof HTMLBRElement ||
      atomToken(node) !== null
    ) {
      if (node.contains(container)) {
        if (side === "end") offset += serializedLength(node);
        found = true;
        return;
      }
      offset += serializedLength(node);
      return;
    }

    node.childNodes.forEach(walk);
  };

  // Browsers also place the caret on the root, between its child nodes.
  walk(root);

  return found ? offset : null;
}

/**
 * Where the caret sits, measured against the serialized text rather than the
 * DOM, so callers can reason in the same coordinates as `value`.
 */
export function getComposerCaret(root: HTMLElement): number {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return serializeComposer(root).length;

  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer)) return serializeComposer(root).length;

  return offsetOfPoint(root, range.startContainer, range.startOffset, "start") ?? serializeComposer(root).length;
}

/**
 * What is selected, in serialized-text offsets; start and end are the same
 * when nothing is. A selection outside the composer reads as the caret at the
 * end of the text.
 */
export function getComposerSelection(root: HTMLElement): { start: number; end: number } {
  const selection = window.getSelection();
  const length = serializeComposer(root).length;
  if (!selection || selection.rangeCount === 0) return { start: length, end: length };

  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer)) return { start: length, end: length };

  const start = offsetOfPoint(root, range.startContainer, range.startOffset, "start") ?? length;
  // a selection running past the composer ends with its text
  const end = root.contains(range.endContainer)
    ? (offsetOfPoint(root, range.endContainer, range.endOffset, "end") ?? length)
    : length;
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

/**
 * The DOM boundary point for a serialized-text offset.
 *
 * An offset at an atom's start is before it; one inside its token snaps after
 * it, because a caret cannot sit inside an uneditable node. Past the end is
 * after the last child.
 */
function composerPoint(root: HTMLElement, target: number): { node: Node; offset: number } {
  let remaining = target;
  let point: { node: Node; offset: number } | null = null;
  const besideNode = (node: Node, after: boolean) => ({
    node: node.parentNode!,
    offset: Array.prototype.indexOf.call(node.parentNode!.childNodes, node) + (after ? 1 : 0),
  });

  const walk = (node: Node) => {
    if (point) return;

    if (node.nodeType === Node.TEXT_NODE) {
      const length = (node.nodeValue ?? "").length;

      if (remaining <= length) {
        point = { node, offset: remaining };
        return;
      }

      remaining -= length;
      return;
    }

    if (node instanceof HTMLImageElement || node instanceof HTMLBRElement || atomToken(node) !== null) {
      const length = serializedLength(node);

      if (length > 0 && remaining <= length) {
        point = besideNode(node, remaining !== 0);
        return;
      }

      remaining -= length;
      return;
    }

    node.childNodes.forEach(walk);
  };

  root.childNodes.forEach(walk);
  return point ?? { node: root, offset: root.childNodes.length };
}

/** Put the caret at a serialized-text offset. */
export function setComposerCaret(root: HTMLElement, target: number): void {
  setComposerSelection(root, target, target);
}

/** Select the serialized text from `start` to `end`. */
export function setComposerSelection(root: HTMLElement, start: number, end: number): void {
  const selection = window.getSelection();
  if (!selection) return;

  selection.removeAllRanges();
  selection.addRange(composerRange(root, start, end));
}

/** A DOM range over the serialized text from `start` to `end`, for selecting or underlining it. */
export function composerRange(root: HTMLElement, start: number, end: number): Range {
  const range = document.createRange();
  const from = composerPoint(root, start);
  range.setStart(from.node, from.offset);
  if (end === start) {
    range.collapse(true);
  } else {
    const to = composerPoint(root, end);
    range.setEnd(to.node, to.offset);
  }
  return range;
}

/** Delete an adjacent GIF, mention or custom emoji in one keystroke. */
export function deleteAdjacentComposerAtom(root: HTMLElement, direction: "backward" | "forward"): boolean {
  const selection = window.getSelection();
  if (!selection?.isCollapsed || selection.rangeCount === 0 || !root.contains(selection.anchorNode)) return false;

  const caret = getComposerCaret(root);
  let offset = 0;
  let adjacent: { node: Node; start: number } | undefined;
  const walk = (node: Node) => {
    if (adjacent) return;
    const isAtom =
      atomToken(node) !== null || (node instanceof HTMLImageElement && node.hasAttribute(EMOJI_NODE_ATTRIBUTE));
    if (isAtom || node.nodeType === Node.TEXT_NODE || node instanceof HTMLBRElement) {
      const length = serializedLength(node);
      if (isAtom && caret === (direction === "backward" ? offset + length : offset)) {
        adjacent = { node, start: offset };
      }
      offset += length;
      return;
    }
    node.childNodes.forEach(walk);
  };
  root.childNodes.forEach(walk);
  if (!adjacent) return false;

  // Native contenteditable deletion sometimes selects an image first, leaving
  // the serialized token behind. Remove the atom and restore the same boundary.
  adjacent.node.parentNode!.removeChild(adjacent.node);
  setComposerCaret(root, adjacent.start);
  return true;
}

type ComposerAtom =
  | { kind: "mention"; mention: MessageMention; start: number; end: number }
  | { kind: "gif"; gif: MessageGif; start: number; end: number };

/** Mentions and GIFs in the order they appear. The two token shapes never overlap. */
function parseAtoms(text: string): ComposerAtom[] {
  return [
    ...parseMentions(text).map((mention) => ({
      kind: "mention" as const,
      mention,
      start: mention.start,
      end: mention.end,
    })),
    ...parseGifs(text).map((gif) => ({ kind: "gif" as const, gif, start: gif.start, end: gif.end })),
  ].sort((a, b) => a.start - b.start);
}

function mentionChip(mention: MessageMention, label: (mention: MessageMention) => string): HTMLElement {
  const chip = document.createElement("span");
  chip.textContent = `@${label(mention)}`;
  chip.setAttribute(MENTION_NODE_ATTRIBUTE, mention.token);
  chip.contentEditable = "false";
  chip.className = "rounded bg-primary/20 px-1 text-primary";
  return chip;
}

// how tall a GIF is drawn in the composer
const COMPOSER_GIF_HEIGHT = 48;

/**
 * A small, uneditable thumbnail that serialises back to the GIF's token.
 *
 * It always plays, as the picker's previews do: it is the sender's own draft,
 * and the autoplay setting is about GIFs other people send.
 */
function gifChip(gif: MessageGif): HTMLElement {
  const image = document.createElement("img");
  const url = gifMediaUrl(gif);
  if (url) image.src = url;
  image.alt = "GIF";
  image.title = "GIF";
  image.draggable = false;
  image.setAttribute(GIF_NODE_ATTRIBUTE, gif.token);
  image.setAttribute("contenteditable", "false");
  // reserving the size stops the composer jumping as the image arrives
  image.width = Math.max(1, Math.round((gif.width * COMPOSER_GIF_HEIGHT) / gif.height));
  image.height = COMPOSER_GIF_HEIGHT;
  image.className = "mx-0.5 inline-block h-12 w-auto max-w-40 rounded-md object-cover align-middle";
  return image;
}

/**
 * Rebuild the composer's children from plain text, turning every resolvable
 * `:name:` into an image.
 *
 * Only called when the rendering would actually change, because replacing the
 * children destroys the caret and it has to be restored afterwards.
 */
export function renderComposer(
  root: HTMLElement,
  text: string,
  customEmojiByName: Record<string, ICustomEmoji>,
  label: (mention: MessageMention) => string = (mention) => mention.type,
  trailingCaret = true,
): void {
  const fragment = document.createDocumentFragment();
  const atoms = parseAtoms(text);

  if (atoms.length) {
    let cursor = 0;
    for (const atom of atoms) {
      const segment = document.createElement("span");
      renderComposer(segment, text.slice(cursor, atom.start), customEmojiByName, label, false);
      fragment.append(...Array.from(segment.childNodes));
      fragment.appendChild(atom.kind === "mention" ? mentionChip(atom.mention, label) : gifChip(atom.gif));
      cursor = atom.end;
    }
    const tail = document.createElement("span");
    renderComposer(tail, text.slice(cursor), customEmojiByName, label, false);
    fragment.append(...Array.from(tail.childNodes));
    if (trailingCaret && text.endsWith("\n")) fragment.appendChild(document.createElement("br"));
    root.replaceChildren(fragment);
    return;
  }

  let lastIndex = 0;
  const pattern = new RegExp(EMOJI_TOKEN_PATTERN.source, "g");
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    const emoji = customEmojiByName[match[1].toLowerCase()];
    if (!emoji) continue;

    if (match.index > lastIndex) {
      fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }

    const image = document.createElement("img");
    image.src = getAssetUrl(emoji.media) || "";
    image.alt = `:${emoji.name}:`;
    image.title = `:${emoji.name}:`;
    image.setAttribute(EMOJI_NODE_ATTRIBUTE, emoji.name);
    // the browser must treat it as one indivisible character
    image.setAttribute("contenteditable", "false");
    image.className = "inline-block h-5 w-5 object-contain align-text-bottom";
    fragment.appendChild(image);

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
  }

  // A trailing newline alone has no caret position in Chromium. Its next
  // keystroke can replace that newline, joining the two lines. A final bogus
  // break makes the empty line editable; serialization already ignores it.
  if (trailingCaret && text.endsWith("\n")) fragment.appendChild(document.createElement("br"));
  root.replaceChildren(fragment);
}

/**
 * Whether `text` would render differently from what the composer currently
 * shows - used to avoid rebuilding the DOM on every keystroke.
 */
export function needsRerender(
  root: HTMLElement,
  text: string,
  customEmojiByName: Record<string, ICustomEmoji>,
  label: (mention: MessageMention) => string = (mention) => mention.type,
): boolean {
  if (serializeComposer(root) !== text) return true;

  // a GIF token typed or pasted as text is still plain text until rendered
  const gifs = parseGifs(text);
  const gifNodes = Array.from(root.querySelectorAll(`[${GIF_NODE_ATTRIBUTE}]`));
  if (
    gifNodes.length !== gifs.length ||
    gifNodes.some((node, index) => node.getAttribute(GIF_NODE_ATTRIBUTE) !== gifs[index].token)
  )
    return true;

  const mentions = parseMentions(text);
  const nodes = Array.from(root.querySelectorAll(`[${MENTION_NODE_ATTRIBUTE}]`));
  if (
    nodes.length !== mentions.length ||
    mentions.some((mention, index) => nodes[index]?.textContent !== `@${label(mention)}`)
  )
    return true;

  const renderedNames: string[] = [];
  root.querySelectorAll(`img[${EMOJI_NODE_ATTRIBUTE}]`).forEach((node) => {
    renderedNames.push(node.getAttribute(EMOJI_NODE_ATTRIBUTE) ?? "");
  });

  const expectedNames: string[] = [];
  const pattern = new RegExp(EMOJI_TOKEN_PATTERN.source, "g");
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    const emoji = customEmojiByName[match[1].toLowerCase()];
    if (emoji) expectedNames.push(emoji.name);
  }

  if (renderedNames.length !== expectedNames.length) return true;
  return renderedNames.some((name, index) => name !== expectedNames[index]);
}
