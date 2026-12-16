import { useEffect, useId, useState } from "react";
import { Input } from "./ui/input";
import {
  GlassModal,
  GlassModalContent,
  GlassModalHeader,
  GlassModalTitle,
  GlassModalFooter,
  GlassModalDescription,
} from "./ui/glass-modal";

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  onConfirm: () => void;
  confirmText?: string;
  cancelText?: string;
  /** when set, the confirm button stays off until this is typed (ignoring case), for actions that are hard to undo */
  confirmPhrase?: string;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  onConfirm,
  confirmText = "Delete",
  cancelText = "Cancel",
  confirmPhrase,
}: ConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  const phraseId = useId();
  // a fresh box each time it opens, so a half-typed answer is not carried into the next confirmation
  useEffect(() => {
    if (open) setTyped("");
  }, [open]);
  const waitingForPhrase = confirmPhrase !== undefined && typed.trim().toLowerCase() !== confirmPhrase.toLowerCase();

  return (
    <GlassModal open={open} onOpenChange={onOpenChange}>
      <GlassModalContent className="sm:max-w-[425px] bg-card/90 border-foreground/10">
        <GlassModalHeader>
          <GlassModalTitle className="text-foreground">{title}</GlassModalTitle>
          <GlassModalDescription>{description}</GlassModalDescription>
        </GlassModalHeader>

        {confirmPhrase !== undefined ? (
          <div className="space-y-2">
            <label htmlFor={phraseId} className="text-sm text-foreground/70">
              Type <strong className="text-foreground">{confirmPhrase}</strong> to confirm
            </label>
            <Input
              id={phraseId}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              className="bg-foreground/10 border-foreground/20 text-foreground"
            />
          </div>
        ) : null}

        <GlassModalFooter className="mt-4">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="px-4 py-2 text-sm font-medium text-foreground hover:underline mr-2">
            {cancelText}
          </button>
          <button
            type="button"
            disabled={waitingForPhrase}
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
            className="bg-red-500 hover:bg-red-600 text-foreground px-6 py-2 rounded-md text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-red-500">
            {confirmText}
          </button>
        </GlassModalFooter>
      </GlassModalContent>
    </GlassModal>
  );
}
