import React, { useState, useMemo, useEffect, useRef } from "react";
import { Loader2, AlertCircle } from "lucide-react";
import { useAuth } from "../contexts/AuthContext";
import { useMotion } from "../contexts/ThemeContext";
import { usePageTitle } from "../hooks/usePageTitle";
import { useNavigate } from "react-router-dom";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Checkbox } from "../components/ui/checkbox";
import { Alert, AlertDescription } from "../components/ui/alert";
import { electronAPI } from "../lib/electron";
import { getCurrentServerUrl, resolvePublicAppUrl, storage } from "../lib/storage";
import { openOAuthPopup } from "../lib/oauthPopup";
import { awaitLoginHandoff } from "../lib/loginHandoff";
import {
  displayInstanceDomain,
  api,
  createHandoffVerifier,
  handoffChallenge,
  IInstanceDetails,
} from "@refract-chat/sdk";

const appIcon = `${import.meta.env.BASE_URL}brand/standard/icon-256.png`;

interface FormInputProps {
  id: string;
  name?: string;
  label: string;
  type?: string;
  value: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  disabled?: boolean;
  placeholder?: string;
  autoComplete?: string;
  autoFocus?: boolean;
}

function FormInput({
  id,
  name,
  label,
  type = "text",
  value,
  onChange,
  disabled = false,
  autoComplete,
  placeholder,
  autoFocus = false,
}: FormInputProps): React.JSX.Element {
  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="text-white/90">
        {label}
      </Label>
      <Input
        id={id}
        name={name}
        type={type}
        value={value}
        onChange={onChange}
        disabled={disabled}
        placeholder={placeholder}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        className="bg-white/5 border-white/20 text-white placeholder:text-white/40"
      />
    </div>
  );
}

function SkeletonLoader(): React.JSX.Element {
  return (
    <div className="space-y-4">
      <div className="h-10 bg-white/10 rounded animate-pulse" />
      <div className="h-24 bg-white/10 rounded animate-pulse" />
      <div className="h-10 bg-white/10 rounded animate-pulse" />
    </div>
  );
}

export default function LoginPage(): React.JSX.Element {
  const { login, register, requestPasswordReset, completeOAuthLogin, completeLoginHandoff, loginError } = useAuth();
  // the backdrop drifts only when nothing asks for stillness; a hidden page pauses it (styles/motion.css)
  const animationsEnabled = !useMotion().still;
  const navigate = useNavigate();
  usePageTitle("Login");

  const inElectron = electronAPI.isElectron();

  // instance details
  const [instanceDetails, setInstanceDetails] = useState<IInstanceDetails | null>(null);
  const [instanceLoading, setInstanceLoading] = useState(true);
  const [instanceError, setInstanceError] = useState<string | null>(null);

  // form states
  // the address is kept only when "remember me" was ticked last time
  const [email, setEmail] = useState(() => storage.get("rememberedEmail") ?? "");
  const [rememberMe, setRememberMe] = useState(() => storage.get("rememberMe") !== "false");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isRegister, setIsRegister] = useState(false);
  const [showResetRequest, setShowResetRequest] = useState(false);
  const [resetEmail, setResetEmail] = useState("");

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [oauthError, setOauthError] = useState("");
  // set while the desktop app waits for the system browser to finish a provider sign-in
  const [oauthWaiting, setOauthWaiting] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState("");
  const oauthAttempt = useRef(0);
  const cleanupOAuth = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      oauthAttempt.current++;
      cleanupOAuth.current?.();
    },
    [],
  );

  const loadInstance = async (): Promise<void> => {
    setInstanceLoading(true);
    setInstanceError(null);

    try {
      const response = await api.instance.getLocalDetails();
      setInstanceDetails(response.instanceDetails);
    } catch (err: any) {
      console.error("Failed to fetch instance details:", err);
      setInstanceError(
        err?.message
          ? `Unable to connect to server: ${err.message} ${api.getBaseURL()}`
          : `Unable to connect to server: ${api.getBaseURL()}`,
      );
      setInstanceDetails(null);
    } finally {
      setInstanceLoading(false);
    }
  };

  // fetch instance details on mount
  useEffect(() => {
    loadInstance();
  }, []);

  useEffect(() => {
    if (loginError) {
      setError(loginError);
    }
  }, [loginError]);

  // AuthContext reads this when it stores the session, for email and OAuth sign-ins alike
  const saveRememberChoice = () => {
    storage.set("rememberMe", rememberMe ? "true" : "false");
    if (!rememberMe) storage.remove("rememberedEmail");
  };

  const rememberEmail = (address: string) => {
    if (rememberMe) storage.set("rememberedEmail", address);
  };

  // Electron can't host the provider's login: providers refuse embedded browsers, and the user's
  // existing sign-in lives in their own browser. So the login opens there, and this window waits
  // for the browser to report back through the server (lib/loginHandoff.ts). The verifier that
  // proves this window started the login stays in this closure only.
  const loginInSystemBrowser = async (provider: string, attempt: number) => {
    const verifier = createHandoffVerifier();
    let authUrl: string;
    try {
      ({ authUrl } = await api.auth.getOAuthLoginUrl(provider, await handoffChallenge(verifier)));
    } catch (err) {
      if (attempt !== oauthAttempt.current) return;
      console.error(`Failed to get OAuth URL for ${provider}:`, err);
      setOauthError(`Failed to initiate ${provider} login`);
      setIsLoading(false);
      return;
    }
    if (attempt !== oauthAttempt.current) return;

    // Electron hands this to the system browser and reports no window back, so the null result is expected
    window.open(authUrl, "_blank");

    const handoff = awaitLoginHandoff(verifier);
    cleanupOAuth.current = handoff.cancel;
    setOauthWaiting(provider);

    const outcome = await handoff.outcome;
    if (attempt !== oauthAttempt.current) return;
    cleanupOAuth.current = null;
    setOauthWaiting(null);

    if (outcome.status === "signed-in") {
      // isLoading stays true; ProtectedRoute moves on once the session is stored
      const loginError = await completeLoginHandoff(outcome.response);
      if (attempt !== oauthAttempt.current) return;
      if (loginError) {
        setOauthError(loginError);
        setIsLoading(false);
      }
      return;
    }

    if (outcome.status === "cancelled") return;
    setOauthError(
      outcome.status === "timed-out" ? `${provider} sign-in timed out. Please try again.` : outcome.message,
    );
    setIsLoading(false);
  };

  const cancelOAuth = () => {
    oauthAttempt.current++;
    cleanupOAuth.current?.();
    cleanupOAuth.current = null;
    setOauthWaiting(null);
    setIsLoading(false);
  };

  // OAuth provider button handler
  const handleOAuthPopup = async (provider: string) => {
    const attempt = ++oauthAttempt.current;
    cleanupOAuth.current?.();
    saveRememberChoice();
    setOauthError("");
    setOauthWaiting(null);
    setIsLoading(true);

    if (inElectron) {
      await loginInSystemBrowser(provider, attempt);
      return;
    }

    try {
      // Get OAuth authorization URL from server (with frontend callback redirect URI)
      const { authUrl } = await api.auth.getOAuthLoginUrl(provider);
      if (attempt !== oauthAttempt.current) return;

      const popup = openOAuthPopup({
        authUrl,
        provider,
        callbackOrigin: new URL(resolvePublicAppUrl()).origin,
      });
      cleanupOAuth.current = popup.cancel;
      const result = await popup.outcome;
      if (cleanupOAuth.current === popup.cancel) cleanupOAuth.current = null;
      if (attempt !== oauthAttempt.current) return;

      if (result.status === "blocked") {
        setOauthError(`Failed to open ${provider} login window - popup may be blocked`);
        setIsLoading(false);
        return;
      }
      if (result.status === "failed") {
        setOauthError(result.message);
        setIsLoading(false);
        return;
      }
      if (result.status === "closed" || result.status === "cancelled") {
        setIsLoading(false);
        return;
      }

      // isLoading stays true until completeOAuthLogin finishes
      const oauthLoginError = await completeOAuthLogin(result.provider, result.code, result.state);
      if (attempt !== oauthAttempt.current) return;
      if (oauthLoginError) {
        setOauthError(oauthLoginError);
        setIsLoading(false);
      }

      // auth context will detect token + user, ProtectedRoute routes to /
    } catch (err) {
      if (attempt !== oauthAttempt.current) return;
      console.error(`Failed to get OAuth URL for ${provider}:`, err);
      setOauthError(`Failed to initiate ${provider} login`);
      setIsLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setOauthError("");
    setInfoMessage("");

    // password reset request mode
    if (showResetRequest) {
      if (!resetEmail.trim() || !resetEmail.includes("@")) {
        setError("please enter a valid email to receive reset link");
        return;
      }
      setIsLoading(true);
      const ok = await requestPasswordReset(resetEmail.trim());
      setIsLoading(false);
      if (ok) {
        setInfoMessage("if that email exists, a reset link has been sent");
        setResetEmail("");
      } else {
        setError("failed to send reset email");
      }
      return;
    }

    // registration mode
    if (isRegister) {
      if (!email.trim() || !password.trim() || !confirmPassword.trim()) {
        setError("please fill out all fields");
        return;
      }
      if (password !== confirmPassword) {
        setError("passwords do not match");
        return;
      }
      if (!email.includes("@")) {
        setError("please enter a valid email address");
        return;
      }

      setIsLoading(true);
      saveRememberChoice();
      const result = await register(email.trim(), password);

      if (result === "check-inbox") {
        rememberEmail(email.trim());
        setIsRegister(false);
        setPassword("");
        setConfirmPassword("");
        setInfoMessage("check your inbox for a link to finish signing up, then sign in");
      } else if (!result) {
        setError("registration failed — email may already be registered");
      } else {
        rememberEmail(email.trim());
      }

      setIsLoading(false);
      return;
    }

    // normal login
    if (!email.trim() || !password.trim()) {
      setError("please enter both email and password");
      return;
    }

    setIsLoading(true);
    const trimmedEmail = email.trim();
    saveRememberChoice();
    const success = await login(trimmedEmail, password);

    if (success) {
      rememberEmail(trimmedEmail);
    } else {
      // check if there's a specific login error (e.g. account_denied)
      if (loginError) {
        setError(loginError);
      } else {
        setError("invalid email or password");
      }
    }

    setIsLoading(false);
  };

  const oauthProviders = useMemo(() => {
    if (!instanceDetails) return [];
    return instanceDetails.authMethods.filter((m) => m.name !== "email" && m.enabled);
  }, [instanceDetails]);

  const hasEmailAuth = useMemo(() => {
    return instanceDetails?.authMethods.some((m) => m.name === "email" && m.enabled) ?? false;
  }, [instanceDetails]);

  // when the server can't be signed in to as it stands: try it again, or (desktop app) pick another
  const serverActions = (
    <div className="flex justify-center gap-2">
      <Button
        type="button"
        onClick={loadInstance}
        className="bg-white/10 hover:bg-white/20 text-white border border-white/20">
        retry
      </Button>
      {inElectron ? (
        <Button
          type="button"
          variant="ghost"
          className="text-white/70 hover:text-white hover:bg-white/10 border border-white/20"
          onClick={() => navigate("/setup")}>
          configure server
        </Button>
      ) : null}
    </div>
  );

  return (
    <div className="min-h-screen flex items-center justify-center p-4 relative overflow-hidden bg-[var(--background)]">
      {/* Animated Liquid Gradient Background */}
      <div
        className="absolute inset-0 opacity-100 transition-colors duration-500"
        style={{
          background: `linear-gradient(to bottom right, var(--app-bg-gradient-from), var(--app-bg-gradient-via), var(--app-bg-gradient-to))`,
        }}>
        {animationsEnabled && (
          <div
            className="absolute inset-0 animate-[gradient_15s_ease_infinite]"
            style={{
              background:
                "radial-gradient(circle at 20% 50%, rgba(20, 50, 90, 0.4) 0%, transparent 50%), radial-gradient(circle at 80% 80%, rgba(10, 30, 60, 0.4) 0%, transparent 50%), radial-gradient(circle at 40% 20%, rgba(5, 15, 30, 0.3) 0%, transparent 50%)",
              backgroundSize: "200% 200%",
            }}
          />
        )}
      </div>

      {/* Login Card */}
      <div className="relative z-10 w-full max-w-md">
        <div className="flex flex-col items-center mb-6">
          <img src={appIcon} alt="app chat icon" className="w-24 h-24 rounded mb-4" />
          <h1 className="text-2xl font-semibold text-center text-white">
            {showResetRequest ? "Reset Password" : isRegister ? "Create Account" : "Login"}
          </h1>
        </div>

        <div className="bg-white/10 glass-surface rounded-lg border border-white/20 shadow-xl p-8">
          {instanceLoading ? (
            <SkeletonLoader />
          ) : instanceError ? (
            <div className="space-y-4">
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>{instanceError}</AlertDescription>
              </Alert>
              {serverActions}
            </div>
          ) : !hasEmailAuth && oauthProviders.length === 0 ? (
            // the server answered but offers no way in, so there is no form to show
            <div className="space-y-4">
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>
                  This server has no sign-in method turned on. Ask its admin to turn email sign-in or a sign-in provider
                  back on.
                </AlertDescription>
              </Alert>
              {serverActions}
            </div>
          ) : (
            <>
              {/* OAuth Providers Row */}
              {oauthProviders.length > 0 && (
                <>
                  <div className="mb-4 flex gap-2 justify-center">
                    {oauthProviders.map((provider) => (
                      <Button
                        key={provider.name}
                        type="button"
                        onClick={() => handleOAuthPopup(provider.name)}
                        disabled={isLoading}
                        className="flex-1 bg-white/10 hover:bg-white/20 text-white border border-white/20 capitalize">
                        {isLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                        {provider.name}
                      </Button>
                    ))}
                  </div>

                  {/* waiting for the system browser (desktop app) */}
                  {oauthWaiting && (
                    <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-white/20 bg-white/5 p-3 text-sm text-white/80">
                      <span>Finish signing in with {oauthWaiting} in your browser…</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={cancelOAuth}
                        className="text-white/70 hover:text-white hover:bg-white/10">
                        Cancel
                      </Button>
                    </div>
                  )}

                  {/* OAuth Error */}
                  {oauthError && (
                    <Alert variant="destructive" className="mb-4">
                      <AlertCircle className="h-4 w-4" />
                      <AlertDescription>{oauthError}</AlertDescription>
                    </Alert>
                  )}

                  {/* Divider */}
                  {hasEmailAuth && (
                    <div className="my-6 flex items-center gap-4">
                      <div className="flex-1 h-px bg-white/10" />
                      <span className="text-xs text-white/50">or</span>
                      <div className="flex-1 h-px bg-white/10" />
                    </div>
                  )}
                </>
              )}

              {/* Email Auth Form */}
              {hasEmailAuth && !instanceLoading && (
                <>
                  <form onSubmit={handleSubmit} className="space-y-4">
                    {showResetRequest ? (
                      <FormInput
                        id="resetEmail"
                        label="email"
                        type="email"
                        value={resetEmail}
                        onChange={(e) => setResetEmail(e.target.value)}
                        disabled={isLoading}
                        autoComplete="email"
                        autoFocus
                      />
                    ) : (
                      <>
                        <FormInput
                          id="email"
                          name="email"
                          label="email"
                          type="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          disabled={isLoading}
                          autoComplete={isRegister ? "email" : "username"}
                          autoFocus={isRegister || !email}
                        />

                        {!isRegister && (
                          <FormInput
                            id="password"
                            name="password"
                            label="password"
                            type="password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            disabled={isLoading}
                            autoComplete="current-password"
                            autoFocus={!!email}
                          />
                        )}

                        {isRegister && (
                          <>
                            <FormInput
                              id="password"
                              name="password"
                              label="password"
                              type="password"
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              disabled={isLoading}
                              autoComplete="new-password"
                            />
                            <FormInput
                              id="confirmPassword"
                              name="confirmPassword"
                              label="confirm password"
                              type="password"
                              value={confirmPassword}
                              onChange={(e) => setConfirmPassword(e.target.value)}
                              disabled={isLoading}
                              autoComplete="new-password"
                            />
                          </>
                        )}

                        <div className="flex items-center gap-2">
                          <Checkbox
                            id="rememberMe"
                            checked={rememberMe}
                            onCheckedChange={(checked) => setRememberMe(checked === true)}
                            disabled={isLoading}
                            className="border-white/30"
                          />
                          <Label htmlFor="rememberMe" className="text-sm font-normal text-white/80">
                            remember me
                          </Label>
                        </div>
                      </>
                    )}

                    {/* Messages and Errors */}
                    {infoMessage && (
                      <Alert variant="default">
                        <AlertDescription>{infoMessage}</AlertDescription>
                      </Alert>
                    )}
                    {error && (
                      <Alert variant="destructive">
                        <AlertCircle className="h-4 w-4" />
                        <AlertDescription>{error}</AlertDescription>
                      </Alert>
                    )}

                    {/* Submit Button */}
                    <Button
                      type="submit"
                      disabled={isLoading}
                      className="w-full mt-6 bg-primary hover:bg-primary/90 text-primary-foreground">
                      {isLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                      {showResetRequest ? "send reset email" : isRegister ? "create account" : "login"}
                    </Button>

                    {/* Secondary Actions */}
                    {!showResetRequest && !isRegister && (
                      <div className="flex justify-center mt-4 space-x-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setIsRegister(true);
                            setError("");
                          }}
                          className="text-white/70 hover:text-white hover:bg-white/10 border border-white/20">
                          create account
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setShowResetRequest(true);
                            setError("");
                          }}
                          className="text-white/70 hover:text-white hover:bg-white/10 border border-white/20">
                          forgot password
                        </Button>
                      </div>
                    )}

                    {showResetRequest && (
                      <div className="flex justify-center mt-4">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setShowResetRequest(false);
                            setError("");
                            setInfoMessage("");
                          }}
                          className="text-white/70 hover:text-white hover:bg-white/10 border border-white/20">
                          back to login
                        </Button>
                      </div>
                    )}

                    {isRegister && (
                      <div className="flex justify-center mt-4">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setIsRegister(false);
                            setError("");
                            setEmail("");
                            setPassword("");
                            setConfirmPassword("");
                          }}
                          className="text-white/70 hover:text-white hover:bg-white/10 border border-white/20">
                          back to login
                        </Button>
                      </div>
                    )}
                  </form>
                </>
              )}
            </>
          )}
        </div>

        {/* Server Indicator (Electron) - Outside the card */}
        {inElectron && (
          <div className="text-center mt-8">
            <button
              onClick={() => navigate("/setup")}
              className="text-xs text-white/50 hover:text-white/70 transition-colors underline decoration-dotted">
              Server:{" "}
              {getCurrentServerUrl()?.replace(
                /^(https?:\/\/)([^/]+)/,
                (_, scheme, host) => scheme + displayInstanceDomain(host),
              ) || "undefined"}
            </button>
          </div>
        )}
      </div>

      {/* Gradient Animation Keyframes */}
      <style>{`
        @keyframes gradient {
          0%, 100% {
            background-position: 0% 50%;
          }
          50% {
            background-position: 100% 50%;
          }
        }
      `}</style>
    </div>
  );
}
