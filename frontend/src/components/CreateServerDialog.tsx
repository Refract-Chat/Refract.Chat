import { MAX_SERVER_NAME_LENGTH } from "@refract-chat/sdk";
import { GlassModal, GlassModalContent, GlassModalHeader, GlassModalTitle, GlassModalFooter } from "./ui/glass-modal";
import { useState, useEffect } from "react";
import { Input } from "./ui/input";
import { Alert, AlertDescription } from "./ui/alert";

interface CreateServerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreateServer: (name: string) => Promise<void>;
}

export function CreateServerDialog({ open, onOpenChange, onCreateServer }: CreateServerDialogProps) {
  const [name, setName] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // clear form when dialog opens
  useEffect(() => {
    if (open) {
      setName("");
      setError(null);
      setIsLoading(false);
    }
  }, [open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();

    if (!trimmedName) {
      setError("server name is required");
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      await onCreateServer(trimmedName);
      onOpenChange(false);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : "failed to create server";
      setError(errorMsg);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <GlassModal open={open} onOpenChange={onOpenChange}>
      <GlassModalContent className="sm:max-w-[425px] bg-card/90 border-foreground/10">
        <GlassModalHeader>
          <GlassModalTitle className="text-foreground">Create Server</GlassModalTitle>
        </GlassModalHeader>

        <form onSubmit={handleSubmit} className="space-y-6 mt-4">
          {error && (
            <Alert className="bg-red-500/10 border-red-500/30">
              <AlertDescription className="text-red-400 text-sm">{error}</AlertDescription>
            </Alert>
          )}

          <div className="space-y-2">
            <label className="text-xs font-bold text-foreground/70 uppercase tracking-wide">Server Name</label>
            <Input
              value={name}
              maxLength={MAX_SERVER_NAME_LENGTH}
              onChange={(e) => setName(e.target.value)}
              placeholder="my-awesome-server"
              className="bg-foreground/5 border-foreground/10 text-foreground placeholder:text-foreground/30"
              autoFocus
              disabled={isLoading}
            />
          </div>

          <GlassModalFooter>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              disabled={isLoading}
              className="px-4 py-2 text-sm font-medium text-foreground hover:underline mr-2 disabled:opacity-50">
              Cancel
            </button>
            <button
              type="submit"
              disabled={!name.trim() || isLoading}
              className="bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 disabled:cursor-not-allowed text-foreground px-6 py-2 rounded-md text-sm font-medium transition-colors">
              {isLoading ? "Creating..." : "Create Server"}
            </button>
          </GlassModalFooter>
        </form>
      </GlassModalContent>
    </GlassModal>
  );
}
