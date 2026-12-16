/** Insert through the browser's editor so custom Tab indentation stays in native undo history. */
export function insertTextareaText(
  textarea: HTMLTextAreaElement,
  text: string,
  onChange: (value: string) => void,
): void {
  if (textarea.ownerDocument.execCommand("insertText", false, text)) return;

  // Keep editing usable in browsers that do not expose the native edit command.
  const { selectionStart, selectionEnd, value } = textarea;
  onChange(value.slice(0, selectionStart) + text + value.slice(selectionEnd));
  requestAnimationFrame(() => textarea.setSelectionRange(selectionStart + text.length, selectionStart + text.length));
}
