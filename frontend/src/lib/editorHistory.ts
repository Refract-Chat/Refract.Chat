export interface EditorSnapshot<Metadata = unknown> {
  text: string;
  start: number;
  end: number;
  metadata?: Metadata;
}

const HISTORY_LIMIT = 200;
const GROUP_INTERVAL_MS = 1_000;

/** Only plain typing/deletion at a caret can join an earlier edit. */
function canGroupEdit(before: EditorSnapshot, after: EditorSnapshot, kind: string | undefined): boolean {
  if (before.start !== before.end || after.start !== after.end) return false;
  const delta = after.text.length - before.text.length;
  switch (kind) {
    case "insertText":
      return (
        delta > 0 &&
        after.start === before.start + delta &&
        before.text.slice(0, before.start) === after.text.slice(0, before.start) &&
        before.text.slice(before.end) === after.text.slice(after.end)
      );
    case "deleteContentBackward":
      return (
        delta < 0 &&
        after.start === before.start + delta &&
        before.text.slice(0, after.start) === after.text.slice(0, after.start) &&
        before.text.slice(before.end) === after.text.slice(after.end)
      );
    case "deleteContentForward":
      return (
        delta < 0 &&
        after.start === before.start &&
        before.text.slice(0, before.start) === after.text.slice(0, after.start) &&
        before.text.slice(before.end - delta) === after.text.slice(after.end)
      );
    default:
      return false;
  }
}

/** Text history survives replacing the contenteditable DOM with rendered tokens. */
export class EditorHistory<Metadata = unknown> {
  private past: EditorSnapshot<Metadata>[] = [];
  private future: EditorSnapshot<Metadata>[] = [];
  private current: EditorSnapshot<Metadata>;
  private group: { kind: string; time: number } | null = null;

  constructor(initial: EditorSnapshot<Metadata>) {
    this.current = { ...initial };
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  reset(snapshot: EditorSnapshot<Metadata>): void {
    this.past = [];
    this.future = [];
    this.current = { ...snapshot };
    this.breakGroup();
  }

  breakGroup(): void {
    this.group = null;
  }

  record(before: EditorSnapshot<Metadata>, after: EditorSnapshot<Metadata>, kind?: string, time = Date.now()): void {
    // A controlled value change (switching drafts, sending, etc.) starts a new
    // history. Never let Undo bring text from a different message back.
    if (before.text !== this.current.text) this.reset(before);
    if (before.text === after.text) {
      this.current = { ...after };
      this.breakGroup();
      return;
    }

    const groupable = canGroupEdit(before, after, kind);
    const elapsed = this.group ? time - this.group.time : -1;
    const continuesGroup =
      groupable &&
      this.group?.kind === kind &&
      elapsed >= 0 &&
      elapsed <= GROUP_INTERVAL_MS &&
      before.start === this.current.start &&
      before.end === this.current.end;
    if (!continuesGroup) {
      this.past.push({ ...before });
      if (this.past.length > HISTORY_LIMIT) this.past.shift();
    }
    this.future = [];
    this.current = { ...after };
    this.group = groupable && kind ? { kind, time } : null;
  }

  undo(current: EditorSnapshot<Metadata>): EditorSnapshot<Metadata> | null {
    if (current.text !== this.current.text) {
      this.reset(current);
      return null;
    }
    this.breakGroup();
    const previous = this.past.pop();
    if (!previous) return null;
    this.future.push({ ...current });
    this.current = previous;
    return { ...previous };
  }

  redo(current: EditorSnapshot<Metadata>): EditorSnapshot<Metadata> | null {
    if (current.text !== this.current.text) {
      this.reset(current);
      return null;
    }
    this.breakGroup();
    const next = this.future.pop();
    if (!next) return null;
    this.past.push({ ...current });
    this.current = next;
    return { ...next };
  }
}
