import { useEffect, useId, useRef, useState } from "react";
import { api } from "@refract-chat/sdk";
import { useAuth } from "../../contexts/AuthContext";
import { useUserLookup } from "../../hooks/useUsers";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { profileStore } from "../../lib/stores/profileStore";
import { Button } from "../ui/button";
import { TurboProMaxDialog } from "../turbo/TurboProMaxDialog";
import { InfoHint } from "../ui/info-hint";

export function TurboSettings() {
  const { getUser } = useUserLookup();
  const currentUser = useCurrentUser();
  const { token, updateUser } = useAuth();
  const [saving, setSaving] = useState(false);
  const [turboOpen, setTurboOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState<string | null>(null);
  const operation = useRef(0);
  const pending = useRef(false);
  const id = useId();
  const turbo = currentUser && (getUser(currentUser.id) ?? currentUser).turbo === true;

  useEffect(() => {
    pending.current = false;
    setSaving(false);
    setError(null);
    setTurboOpen(false);
    return () => {
      operation.current++;
    };
  }, [token, currentUser?.id]);

  const disable = async () => {
    if (!turbo || pending.current) return;
    pending.current = true;
    const generation = ++operation.current;
    setSaving(true);
    setError(null);
    try {
      const { user } = await api.user.disableTurbo();
      if (operation.current !== generation) return;
      updateUser(user);
      profileStore.invalidate(user.id);
    } catch {
      if (operation.current === generation) setError("Couldn't disable Turbo. Try again.");
    } finally {
      if (operation.current === generation) {
        pending.current = false;
        setSaving(false);
      }
    }
  };

  if (!currentUser) return null;

  return (
    <>
      {turbo ? (
        <section className="mb-6 space-y-3 rounded-xl border border-border bg-card p-5" aria-labelledby={`${id}-label`}>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center">
                <h3 id={`${id}-label`} className="font-medium text-foreground">
                  Turbo status
                </h3>
                <InfoHint>Disable Turbo to remove your gold badge. You can upgrade again here.</InfoHint>
              </div>
            </div>
            <Button
              ref={buttonRef}
              type="button"
              variant="outline"
              disabled={saving}
              aria-describedby={`${id}-description`}
              onClick={() => void disable()}>
              {saving ? "Disabling..." : "Disable Turbo"}
            </Button>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </section>
      ) : (
        <div className="group/turbo-upgrade flex items-center justify-between gap-3 border-t border-border pt-4">
          <p id={`${id}-upgrade-description`} className="text-xs text-muted-foreground">
            want even more features?
          </p>
          <Button
            ref={buttonRef}
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs opacity-0 group-hover/turbo-upgrade:opacity-100 group-focus-within/turbo-upgrade:opacity-100 [@media(hover:none)]:opacity-100"
            aria-describedby={`${id}-upgrade-description`}
            onClick={() => setTurboOpen(true)}>
            Upgrade to Turbo
          </Button>
        </div>
      )}
      {turboOpen && (
        <TurboProMaxDialog
          open={turboOpen}
          onOpenChange={(open) => {
            setTurboOpen(open);
            if (!open) requestAnimationFrame(() => buttonRef.current?.focus());
          }}
        />
      )}
    </>
  );
}
