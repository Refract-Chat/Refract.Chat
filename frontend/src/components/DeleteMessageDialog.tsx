import { IMessage, replaceGifTokens } from "@refract-chat/sdk";

import { GlassModal, GlassModalContent, GlassModalHeader, GlassModalTitle } from "./ui/glass-modal";
import { Button } from "./ui/button";

interface DeleteMessageDialogProps {
  message: IMessage | null;
  onCancel: () => void;
  onConfirm: (message: IMessage) => void;
}

/**
 * Confirmation before deleting a message.
 *
 * Always shown; the only way past it is shift-clicking delete, which the
 * caller handles by never opening this at all.
 */
export function DeleteMessageDialog({ message, onCancel, onConfirm }: DeleteMessageDialogProps) {
  return (
    <GlassModal open={message !== null} onOpenChange={(open) => !open && onCancel()}>
      <GlassModalContent className="max-w-md">
        <GlassModalHeader>
          <GlassModalTitle>Delete message?</GlassModalTitle>
        </GlassModalHeader>

        <p className="text-sm text-foreground/60">This cannot be undone.</p>

        {message && (
          <div className="max-h-32 overflow-y-auto rounded-lg border border-foreground/10 bg-foreground/5 px-3 py-2">
            <p className="text-sm break-words whitespace-pre-wrap text-foreground/80">
              {replaceGifTokens(message.content ?? "") || (
                <span className="italic text-foreground/40">attachment only</span>
              )}
            </p>
          </div>
        )}

        <p className="text-xs text-foreground/40">Tip: hold Shift while clicking delete to skip this confirmation.</p>

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={() => message && onConfirm(message)}>
            Delete
          </Button>
        </div>
      </GlassModalContent>
    </GlassModal>
  );
}
