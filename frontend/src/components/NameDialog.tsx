import { MAX_NAME_LENGTH } from "@refract-chat/sdk";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { GlassModal, GlassModalContent, GlassModalFooter, GlassModalHeader, GlassModalTitle } from "./ui/glass-modal";
import { Input } from "./ui/input";
import { describeRoleError } from "../lib/roles";

interface NameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  label: string;
  initialValue?: string;
  placeholder?: string;
  confirmText: string;
  maxLength?: number;
  /** a line under the title */
  description?: string;
  /** an empty name is allowed - clearing a nickname - and submitted as an empty string */
  allowEmpty?: boolean;
  /** a rejection keeps the dialog open and says why */
  onSubmit: (name: string) => Promise<void>;
}

/** asks for one name - a new category, a renamed one - and saves it */
export function NameDialog({
  open,
  onOpenChange,
  title,
  label,
  initialValue = "",
  placeholder,
  confirmText,
  maxLength = MAX_NAME_LENGTH,
  description,
  allowEmpty = false,
  onSubmit,
}: NameDialogProps) {
  const [name, setName] = useState(initialValue);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (open) setName(initialValue);
  }, [open, initialValue]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() && !allowEmpty) return;
    setIsSaving(true);
    try {
      await onSubmit(name.trim());
      onOpenChange(false);
    } catch (error) {
      toast.error(describeRoleError(error, "That didn't save. Try again."));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <GlassModal open={open} onOpenChange={onOpenChange}>
      <GlassModalContent className="sm:max-w-[400px] bg-card/90 border-foreground/10">
        <GlassModalHeader>
          <GlassModalTitle className="text-foreground">{title}</GlassModalTitle>
          {description ? <p className="text-sm text-foreground/60">{description}</p> : null}
        </GlassModalHeader>
        <form onSubmit={(event) => void submit(event)} className="space-y-4 mt-2">
          <div className="space-y-2">
            <label htmlFor="name-dialog-input" className="text-xs font-bold text-foreground/70 uppercase tracking-wide">
              {label}
            </label>
            <Input
              id="name-dialog-input"
              value={name}
              maxLength={maxLength}
              placeholder={placeholder}
              onChange={(event) => setName(event.target.value)}
              autoFocus
            />
          </div>
          <GlassModalFooter>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="px-4 py-2 text-sm font-medium text-foreground hover:underline mr-2">
              Cancel
            </button>
            <button
              type="submit"
              disabled={(!name.trim() && !allowEmpty) || isSaving}
              className="bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed px-6 py-2 rounded-md text-sm font-medium transition-opacity">
              {isSaving ? "Saving..." : confirmText}
            </button>
          </GlassModalFooter>
        </form>
      </GlassModalContent>
    </GlassModal>
  );
}
