/**
 * Whether a picker (emoji, reactions) stays open after a pick. Shift-click
 * always keeps it open, so several can be added in a row.
 */
export const keepsPickerOpen = (closeOnSelect: boolean, event?: { shiftKey?: boolean } | null) =>
  !closeOnSelect || !!event?.shiftKey;
