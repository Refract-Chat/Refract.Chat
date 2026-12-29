import { useState, type ReactNode } from "react";
import type { InviteLinkTarget } from "@refract-chat/sdk";

import { useFriends } from "../../hooks/useFriends";
import { useServers } from "../../hooks/useServers";
import { InviteLinkJoin } from "./InviteLinkJoin";

/**
 * An invite link in a message, drawn as what it leads to. Looking one up tells
 * its instance who asked, so an invite to an instance this user has no server
 * or friend on stays a link (`children`) until they ask to see it.
 */
export function InviteLinkCard({ link, children }: { link: InviteLinkTarget; children: ReactNode }) {
  const servers = useServers();
  const friends = useFriends();
  const [asked, setAsked] = useState(false);
  const known =
    !link.instance ||
    [...servers, ...friends.map((friend) => friend.user)].some(({ instance }) => instance === link.instance);

  if (!known && !asked) {
    return (
      <>
        {children}{" "}
        <button type="button" onClick={() => setAsked(true)} className="text-xs text-foreground/60 underline">
          Show invite
        </button>
      </>
    );
  }
  return (
    <div data-testid="invite-link-card" className="my-1 w-full max-w-sm whitespace-normal">
      <InviteLinkJoin code={link.code} instance={link.instance} />
    </div>
  );
}
