import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@refract-chat/sdk";
import { usePageTitle } from "../hooks/usePageTitle";
import { useEmailLink } from "../hooks/useEmailLink";
import { useAuth } from "../contexts/AuthContext";
import { EmailLinkStatus } from "../components/EmailLinkStatus";

/**
 * Lands from the confirmation link for adding an email sign-in. The account keeps its sessions,
 * so a signed-in browser just sees the new method appear.
 */
export default function AddEmailPage() {
  usePageTitle("Adding Email Sign-in");
  const navigate = useNavigate();
  const { isAuthenticated, refreshUser } = useAuth();
  const link = useEmailLink((token) => api.auth.completeAddEmail(token));
  const added = link.tone === "success";

  useEffect(() => {
    if (added && isAuthenticated) void refreshUser();
    // refreshUser is a new function each render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [added, isAuthenticated]);

  if (link.tone === "success") {
    return (
      <EmailLinkStatus
        tone="success"
        title="Email sign-in added"
        action={{ label: "Continue", onClick: () => navigate("/") }}>
        <p>You can now sign in to this account with that address and the password you chose.</p>
      </EmailLinkStatus>
    );
  }
  if (link.tone === "error") {
    return (
      <EmailLinkStatus
        tone="error"
        title="Email sign-in not added"
        action={{ label: "Return home", onClick: () => navigate("/") }}>
        <p>{link.message}</p>
      </EmailLinkStatus>
    );
  }
  return (
    <EmailLinkStatus tone="loading" title="Adding your email sign-in">
      <p>Please wait while we confirm the address…</p>
    </EmailLinkStatus>
  );
}
