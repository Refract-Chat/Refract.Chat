import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../contexts/AuthContext";
import { usePageTitle } from "../hooks/usePageTitle";
import { Button } from "../components/ui/button";
import { api, IAuthResponse, TokenUtils, toApiErrorResponse } from "@refract-chat/sdk";
import { RefreshCw, Check, Mail } from "lucide-react";
import { formatResendCountdown, isTerminalLoginStatusError, nextLoginStatusPollDelay } from "../lib/interstitialStatus";

const appIcon = `${import.meta.env.BASE_URL}brand/standard/icon-256.png`;

// result of one status check: still waiting, failed in a way worth retrying, or finished
// (signed in, or the LOGIN token can no longer be used)
type StatusCheckOutcome = "pending" | "transient" | "done";

export default function InterstitialPage() {
  usePageTitle("Verification Required");
  const navigate = useNavigate();
  const { interstitial, loginToken, authMethods, completeInterstitialLogin, logout } = useAuth();
  const [isCheckingStatus, setIsCheckingStatus] = useState(false);
  const [isResendingEmail, setIsResendingEmail] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [isSuccess, setIsSuccess] = useState(false);
  // when the server will accept another verification email request (ms epoch), null when it can be sent now
  const [resendAvailableAt, setResendAvailableAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const activeLoginToken = loginToken || sessionStorage.getItem("loginToken");
  const currentToken = useRef(activeLoginToken);
  currentToken.current = activeLoginToken;
  const mounted = useRef(false);
  const redirectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (redirectTimer.current !== null) clearTimeout(redirectTimer.current);
    };
  }, []);
  const isCurrent = (token: string) => mounted.current && currentToken.current === token;

  const emailAddress = useMemo(() => {
    const emailAuthMethod = authMethods.find((method) => method.method === "email");
    return emailAuthMethod?.methodIdent ?? null;
  }, [authMethods]);

  const handleSessionExpired = (message = "Your sign-in session expired. Please log in again.") => {
    if (!activeLoginToken || !isCurrent(activeLoginToken)) return;
    setStatusMessage(message);
    setIsSuccess(false);

    if (redirectTimer.current !== null) clearTimeout(redirectTimer.current);
    redirectTimer.current = setTimeout(() => {
      if (!isCurrent(activeLoginToken)) return;
      logout();
      navigate("/");
    }, 2000);
  };

  // ask the server whether the interstitial has cleared, exchanging the LOGIN token for a session if so
  const checkStatus = async (token: string, manual: boolean): Promise<StatusCheckOutcome> => {
    setIsCheckingStatus(true);
    try {
      const response: IAuthResponse = await api.auth.checkLoginStatus(token);
      if (!isCurrent(token)) return "done";

      if (response.token && response.refreshToken) {
        setIsSuccess(true);
        const error = await completeInterstitialLogin(token, response);
        if (error && isCurrent(token)) handleSessionExpired(error);
        return "done";
      }

      if (response.verificationResendAvailableAt !== undefined) {
        setResendAvailableAt(
          response.verificationResendAvailableAt ? Date.parse(response.verificationResendAvailableAt) : null,
        );
      }

      if (response.interstitial) {
        const waitingFor =
          response.interstitial === "pending-email-verification" ? "email verification" : "admin approval";
        setStatusMessage(`${manual ? "Still waiting" : "Waiting"} for ${waitingFor}...`);
      }
      return "pending";
    } catch (error) {
      if (!isCurrent(token)) return "done";
      const { code } = toApiErrorResponse(error);
      if (isTerminalLoginStatusError(code)) {
        console.error("Sign-in status check failed:", code);
        handleSessionExpired(code === "account_denied" ? "Your account has been denied access." : undefined);
        return "done";
      }

      // throttled, offline or a server hiccup: the LOGIN token is still good, so keep waiting
      console.warn("Sign-in status check will retry:", code);
      setStatusMessage("Having trouble reaching the server, still checking...");
      return "transient";
    } finally {
      if (isCurrent(token)) setIsCheckingStatus(false);
    }
  };

  // no interstitial means user is fully approved, redirect to chat
  useEffect(() => {
    if (!interstitial) {
      navigate("/");
      return;
    }
  }, [interstitial]);

  // give up exactly when the LOGIN token expires, since the server rejects it from then on
  useEffect(() => {
    if (!interstitial || isSuccess || !activeLoginToken) return;

    const expiresAt = TokenUtils.decodeTokenPayload(activeLoginToken)?.exp;
    if (!expiresAt) return;

    const timeout = setTimeout(() => handleSessionExpired(), Math.max(0, expiresAt * 1000 - Date.now()));
    return () => clearTimeout(timeout);
  }, [interstitial, isSuccess, activeLoginToken]);

  // poll with the LOGIN token until verified or approved, backing off while checks fail transiently
  useEffect(() => {
    if (!interstitial || isSuccess || !activeLoginToken) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;

    const poll = async () => {
      const outcome = await checkStatus(activeLoginToken, false);
      if (cancelled || outcome === "done") return;
      failures = outcome === "transient" ? failures + 1 : 0;
      timer = setTimeout(poll, nextLoginStatusPollDelay(failures));
    };

    // check immediately on mount, then keep checking
    poll();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [interstitial, isSuccess, activeLoginToken]);

  // tick once a second while the resend button is cooling down so its countdown stays current
  useEffect(() => {
    if (!resendAvailableAt || resendAvailableAt <= Date.now()) return;

    setNow(Date.now());
    const tick = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= resendAvailableAt) clearInterval(tick);
    }, 1000);
    return () => clearInterval(tick);
  }, [resendAvailableAt]);

  const resendWaitMs = resendAvailableAt ? Math.max(0, resendAvailableAt - now) : 0;

  // resend verification email, authorised by the LOGIN token since there is no session yet
  const handleResendEmail = async () => {
    if (!emailAddress || !activeLoginToken || isResendingEmail || resendWaitMs > 0) return;

    setIsResendingEmail(true);
    setStatusMessage(null);
    try {
      const response = await api.auth.requestEmailVerification(emailAddress, activeLoginToken);
      if (!isCurrent(activeLoginToken)) return;
      if (response.resendAvailableAt) setResendAvailableAt(Date.parse(response.resendAvailableAt));
      setStatusMessage("Verification email sent! Check your inbox.");
    } catch (error) {
      if (!isCurrent(activeLoginToken)) return;
      const apiError = toApiErrorResponse(error);
      console.error("Failed to resend email:", apiError.code);
      // a cooldown refusal carries the wait in its message; the next status check re-syncs the countdown
      setStatusMessage(
        apiError.code === "email_verification_cooldown" && apiError.message
          ? apiError.message
          : "Failed to resend email. Please try again.",
      );
    } finally {
      if (isCurrent(activeLoginToken)) setIsResendingEmail(false);
    }
  };

  // manual check button
  const handleCheckAgain = async () => {
    if (!activeLoginToken || isCheckingStatus) return;
    await checkStatus(activeLoginToken, true);
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        {/* Header */}
        <div className="text-center mb-8">
          <img src={appIcon} alt="Refract" className="w-16 h-16 mx-auto mb-4 rounded-lg" />
          <h1 className="text-3xl font-bold text-white mb-2">Refract</h1>
        </div>

        {/* Success state */}
        {isSuccess && (
          <div className="bg-slate-800/40 rounded-lg p-8 border border-emerald-500/30 space-y-6 text-center">
            <div className="mx-auto w-12 h-12 bg-emerald-500/20 rounded-full flex items-center justify-center">
              <Check className="w-6 h-6 text-emerald-400" />
            </div>
            <div>
              <h2 className="text-2xl font-bold text-white mb-2">Verified!</h2>
              <p className="text-white/70">Your account is ready. Redirecting...</p>
            </div>
          </div>
        )}

        {/* Pending state */}
        {!isSuccess && (
          <div className="bg-slate-800/40 rounded-lg p-8 border border-white/10 space-y-6 text-center">
            {interstitial === "pending-email-verification" && (
              <>
                <div className="mx-auto w-12 h-12 bg-blue-500/20 rounded-full flex items-center justify-center">
                  <div className="w-6 h-6 border-2 border-blue-400 border-t-blue-600 rounded-full animate-spin" />
                </div>
                <div>
                  <h2 className="text-2xl font-bold text-white mb-2">Check Your Email</h2>
                  <p className="text-white/70">
                    {emailAddress ? (
                      <>
                        We've sent a verification link to <span className="font-medium text-white">{emailAddress}</span>
                        .
                      </>
                    ) : (
                      "We've sent a verification link to your email address."
                    )}
                  </p>
                </div>
              </>
            )}

            {interstitial === "pending-approval" && (
              <>
                <div className="mx-auto w-12 h-12 bg-amber-500/20 rounded-full flex items-center justify-center">
                  <div className="text-xl">⏳</div>
                </div>
                <div>
                  <h2 className="text-2xl font-bold text-white mb-2">Waiting for Admin Approval</h2>
                  <p className="text-white/70">Your account is pending review by the instance administrators.</p>
                </div>
              </>
            )}

            {statusMessage && (
              <div className="rounded-md bg-blue-500/10 border border-blue-500/30 p-3">
                <p className="text-sm text-blue-400">{statusMessage}</p>
              </div>
            )}

            <div className="flex gap-3">
              <Button
                onClick={handleCheckAgain}
                disabled={isCheckingStatus}
                className="flex-1 bg-white text-slate-900 hover:bg-white/90 font-medium">
                {isCheckingStatus ? (
                  <>
                    <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                    Checking...
                  </>
                ) : (
                  <>
                    <RefreshCw className="mr-2 h-4 w-4" />
                    Check Again
                  </>
                )}
              </Button>
              {interstitial === "pending-email-verification" && (
                <Button
                  onClick={handleResendEmail}
                  disabled={isResendingEmail || resendWaitMs > 0}
                  variant="outline"
                  className="flex-1 border-white/30 text-white hover:bg-white/10">
                  {isResendingEmail ? (
                    <>
                      <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                      Sending...
                    </>
                  ) : resendWaitMs > 0 ? (
                    <>
                      <Mail className="mr-2 h-4 w-4" />
                      Resend in {formatResendCountdown(resendWaitMs)}
                    </>
                  ) : (
                    <>
                      <Mail className="mr-2 h-4 w-4" />
                      Resend Email
                    </>
                  )}
                </Button>
              )}
            </div>

            <p className="text-xs text-white/50">
              {interstitial === "pending-email-verification"
                ? "Click the verification link in your email when you receive it."
                : "An admin will review your account shortly."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
