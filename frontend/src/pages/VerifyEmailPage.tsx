import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@refract-chat/sdk";
import { usePageTitle } from "../hooks/usePageTitle";
import { useEmailLink } from "../hooks/useEmailLink";
import { EmailLinkStatus } from "../components/EmailLinkStatus";

export default function VerifyEmailPage() {
  usePageTitle("Verifying Email");
  const navigate = useNavigate();
  const link = useEmailLink((token) => api.auth.verifyEmail(token));
  const verified = link.tone === "success";

  useEffect(() => {
    if (!verified) return;
    // email verified, redirect to home which will show InterstitialPage if still pending
    const timer = setTimeout(() => navigate("/"), 2000);
    return () => clearTimeout(timer);
  }, [verified, navigate]);

  if (link.tone === "success") {
    return (
      <EmailLinkStatus tone="success" title="Email Verified!">
        <p>Your email has been successfully verified. Redirecting...</p>
      </EmailLinkStatus>
    );
  }
  if (link.tone === "error") {
    return (
      <EmailLinkStatus
        tone="error"
        title="Verification Failed"
        action={{ label: "Return Home", onClick: () => navigate("/") }}>
        <p>{link.message}</p>
      </EmailLinkStatus>
    );
  }
  return (
    <EmailLinkStatus tone="loading" title="Verifying Your Email">
      <p>Please wait while we verify your email address...</p>
    </EmailLinkStatus>
  );
}
