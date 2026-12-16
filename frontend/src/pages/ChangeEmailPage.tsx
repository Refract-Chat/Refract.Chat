import { useNavigate } from "react-router-dom";
import { api } from "@refract-chat/sdk";
import { toast } from "sonner";
import { usePageTitle } from "../hooks/usePageTitle";
import { useEmailLink } from "../hooks/useEmailLink";
import { useAuth } from "../contexts/AuthContext";
import { showCredentialChangeWarning, toastAfterSignOut } from "../lib/credentialChange";
import { EmailLinkStatus } from "../components/EmailLinkStatus";

/**
 * Lands from the confirmation link sent to the new address. Completing it changes the address and
 * ends every sign-in, this device's included, so the page goes to the login screen with a notice.
 */
export default function ChangeEmailPage() {
  usePageTitle("Changing Email");
  const navigate = useNavigate();
  const { logout } = useAuth();
  const link = useEmailLink(async (token) => {
    const response = await api.auth.completeEmailChange(token);
    // every sign-in has ended, so say what happened on the login screen, then sign out here
    toastAfterSignOut(() => toast.success("Your email address was changed. Sign in with the new address."));
    showCredentialChangeWarning(response);
    navigate("/", { replace: true });
    logout();
  });

  if (link.tone === "error") {
    return (
      <EmailLinkStatus
        tone="error"
        title="Email not changed"
        action={{ label: "Return home", onClick: () => navigate("/") }}>
        <p>{link.message}</p>
      </EmailLinkStatus>
    );
  }
  return (
    <EmailLinkStatus tone="loading" title="Changing your email">
      <p>Please wait while we confirm the new address…</p>
    </EmailLinkStatus>
  );
}
