import { useEffect, useState } from "react";

import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalHeader,
  GlassModalTitle,
} from "../ui/glass-modal";
import { Input } from "../ui/input";
import { InviteLinkJoin } from "./InviteLinkJoin";
import { enteredInvite, serverInviteLinkUrl } from "../../lib/invites";

/** paste an invite link someone sent, see where it leads, and join */
export function JoinServerDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [value, setValue] = useState("");
  const link = enteredInvite(value);
  const code = link?.code ?? null;

  useEffect(() => {
    if (open) setValue("");
  }, [open]);

  return (
    <GlassModal open={open} onOpenChange={onOpenChange}>
      <GlassModalContent className="sm:max-w-[440px] bg-card/90 border-foreground/10">
        <GlassModalHeader>
          <GlassModalTitle className="text-foreground">Join a server</GlassModalTitle>
          <GlassModalDescription>Paste an invite link, or just its code.</GlassModalDescription>
        </GlassModalHeader>
        <div className="space-y-3">
          <Input
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={serverInviteLinkUrl("Ab3dE5gH7j")}
            aria-label="Invite link"
            autoFocus
          />
          {value.trim() && !code ? (
            <p className="text-xs text-foreground/50">That doesn't look like an invite link.</p>
          ) : null}
          {link ? (
            <InviteLinkJoin
              key={`${link.instance ?? ""}/${link.code}`}
              code={link.code}
              instance={link.instance}
              onJoined={() => onOpenChange(false)}
            />
          ) : null}
        </div>
      </GlassModalContent>
    </GlassModal>
  );
}
