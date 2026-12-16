import React from "react";
import { useNavigate, useParams } from "react-router-dom";

import { InviteLinkJoin } from "../components/invites/InviteLinkJoin";
import { Button } from "../components/ui/button";

/**
 * Where an invite link lands, once signed in: where it leads, and a button to
 * join. Joining, or giving up, goes on to the app.
 */
export default function InviteLinkPage(): React.JSX.Element {
  const { code = "" } = useParams<{ code: string }>();
  const navigate = useNavigate();

  return (
    <div className="flex h-full items-center justify-center bg-background p-4">
      <div className="w-full max-w-sm space-y-4">
        <h2 className="text-center text-xl font-semibold text-foreground">You've been invited</h2>
        <InviteLinkJoin code={code} onJoined={() => navigate("/", { replace: true })} />
        <div className="flex justify-center">
          <Button variant="ghost" size="sm" onClick={() => navigate("/", { replace: true })}>
            Not now
          </Button>
        </div>
      </div>
    </div>
  );
}
