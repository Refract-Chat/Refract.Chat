import React, { useState, useEffect } from "react";
import { Loader2, AlertCircle, CheckCircle } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { TokenUtils, type IResetTokenPayload } from "@refract-chat/sdk";

import { useAuth } from "../contexts/AuthContext";
import { useMotion } from "../contexts/ThemeContext";
import { usePageTitle } from "../hooks/usePageTitle";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Alert, AlertDescription } from "../components/ui/alert";

const appIcon = `${import.meta.env.BASE_URL}brand/standard/icon-256.png`;

export default function ResetPasswordPage(): React.JSX.Element {
  const { resetPassword, blockPasswordResets, isAuthenticated } = useAuth();
  // the backdrop drifts only when nothing asks for stillness; a hidden page pauses it (styles/motion.css)
  const animationsEnabled = !useMotion().still;
  const location = useLocation();
  const navigate = useNavigate();

  const [resetToken, setResetToken] = useState<string | null>(null);
  const [resetEmailUsername, setResetEmailUsername] = useState("");
  const [resetIp, setResetIp] = useState<string | null>(null);
  const [resetUa, setResetUa] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [blockDays, setBlockDays] = useState<number>(0);

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [isSuccess, setIsSuccess] = useState(false);

  // determine if this is a block details page or password reset page
  const isBlockDetailsPage = location.pathname === "/reset/block";
  usePageTitle(isBlockDetailsPage ? "Block Password Resets" : "Reset Password");

  // parse the reset token from URL
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const token = params.get("resetToken");
    if (!token) {
      setError("invalid reset link - no token provided");
      return;
    }

    setResetToken(token);
    try {
      const decoded = TokenUtils.decodeTokenPayload(token) as IResetTokenPayload | null;
      if (!decoded) throw new Error("invalid reset token");
      if (decoded.email) setResetEmailUsername(decoded.email || "");
      if (decoded.username) setResetEmailUsername(decoded.username || "");
      if (decoded.ip) setResetIp(decoded.ip);
      if (decoded.userAgent) setResetUa(decoded.userAgent);
    } catch {
      setError("invalid reset token");
    }
  }, [location.search]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    // block details page
    if (isBlockDetailsPage) {
      if (!isAuthenticated) {
        setError("please log in to block resets");
        return;
      }
      if (blockDays <= 0) {
        setError("please enter a valid number of days");
        return;
      }

      setIsLoading(true);
      try {
        const ok = await blockPasswordResets(blockDays);
        if (ok) {
          setIsSuccess(true);
        } else {
          setError("failed to block resets");
        }
      } catch (err) {
        setError("failed to block resets");
      }
      setIsLoading(false);
      return;
    }

    // password reset page
    if (!newPassword.trim() || !confirmNewPassword.trim()) {
      setError("please fill out both password fields");
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError("passwords do not match");
      return;
    }
    if (newPassword.length < 8) {
      setError("password must be at least 8 characters");
      return;
    }

    setIsLoading(true);
    const ok = await resetPassword(resetToken || "", resetEmailUsername, newPassword);

    if (ok) {
      setIsSuccess(true);
    } else {
      setError("failed to reset password");
      setIsLoading(false);
    }
  };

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

      {/* Reset Card */}
      <div className="relative z-10 w-full max-w-md">
        <div className="flex flex-col items-center mb-6">
          <img src={appIcon} alt="app chat icon" className="w-24 h-24 rounded mb-4" />
          <h1 className="text-2xl font-semibold text-center text-white">
            {isBlockDetailsPage ? "Block Password Resets" : "Reset Password"}
          </h1>
        </div>

        <div className="bg-white/10 glass-surface rounded-lg border border-white/20 shadow-xl p-8">
          {/* Success State */}
          {isSuccess && (
            <div className="flex flex-col items-center justify-center py-8 space-y-4">
              <CheckCircle className="w-16 h-16 text-green-400" />
              <h2 className="text-xl font-semibold text-white text-center">
                {isBlockDetailsPage ? "Resets Blocked Successfully" : "Password Reset Successfully"}
              </h2>
              <p className="text-white/70 text-center text-sm">
                {isBlockDetailsPage
                  ? `Password resets will be blocked for ${blockDays} days.`
                  : "Your password has been updated. Sign in again on your devices."}
              </p>
              <Button
                type="button"
                onClick={() => navigate("/")}
                className="mt-4 bg-primary hover:bg-primary/90 text-primary-foreground">
                go to login
              </Button>
            </div>
          )}

          {/* Form State */}
          {!isSuccess && (
            <>
              {/* Feedback Alerts */}
              {error && (
                <Alert variant="destructive" className="mb-4">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}

              <form onSubmit={handleSubmit} className="space-y-4">
                {isBlockDetailsPage ? (
                  <>
                    {/* Block Details Form */}
                    <div className="space-y-2">
                      <Label className="text-white/90">detected details</Label>
                      <div className="text-white/80 text-sm bg-white/5 rounded p-3 border border-white/10">
                        <div className="truncate">ip address: {resetIp || "unknown"}</div>
                        <div className="truncate text-xs mt-2">user agent: {resetUa || "unknown"}</div>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="blockDays" className="text-white/90">
                        block resets (days)
                      </Label>
                      <Input
                        id="blockDays"
                        type="number"
                        min="1"
                        max="365"
                        value={blockDays}
                        onChange={(e) => setBlockDays(parseInt(e.target.value, 10) || 0)}
                        disabled={isLoading || !isAuthenticated}
                        placeholder="e.g. 7"
                        className="bg-white/5 border-white/20 text-white placeholder:text-white/40 disabled:opacity-50"
                      />
                    </div>

                    {!isAuthenticated && (
                      <Alert variant="default" className="bg-blue-900/30 border-blue-400/30">
                        <AlertDescription className="text-blue-200">
                          you must be logged in to block password resets
                        </AlertDescription>
                      </Alert>
                    )}

                    <Button
                      type="submit"
                      disabled={!isAuthenticated || blockDays <= 0 || isLoading}
                      className="w-full mt-6 bg-primary hover:bg-primary/90 text-primary-foreground disabled:opacity-50 disabled:cursor-not-allowed">
                      {isLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                      {isLoading ? "blocking..." : "block resets"}
                    </Button>
                  </>
                ) : (
                  <>
                    {/* Password Reset Form */}
                    {resetEmailUsername && (
                      <div className="space-y-2">
                        <Label className="text-white/90">email/username</Label>
                        <Input
                          type="text"
                          value={resetEmailUsername}
                          disabled
                          className="bg-white/5 border-white/20 text-white/70"
                        />
                      </div>
                    )}

                    <div className="space-y-2">
                      <Label htmlFor="newPassword" className="text-white/90">
                        new password
                      </Label>
                      <Input
                        id="newPassword"
                        type="password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        disabled={isLoading}
                        placeholder="minimum 8 characters"
                        autoComplete="new-password"
                        className="bg-white/5 border-white/20 text-white placeholder:text-white/40 disabled:opacity-50"
                      />
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="confirmNewPassword" className="text-white/90">
                        confirm password
                      </Label>
                      <Input
                        id="confirmNewPassword"
                        type="password"
                        value={confirmNewPassword}
                        onChange={(e) => setConfirmNewPassword(e.target.value)}
                        disabled={isLoading}
                        placeholder="re-enter your password"
                        autoComplete="new-password"
                        className="bg-white/5 border-white/20 text-white placeholder:text-white/40 disabled:opacity-50"
                      />
                    </div>

                    {newPassword && confirmNewPassword && newPassword !== confirmNewPassword && (
                      <Alert variant="default" className="bg-orange-900/30 border-orange-400/30">
                        <AlertDescription className="text-orange-200">passwords do not match</AlertDescription>
                      </Alert>
                    )}

                    <Button
                      type="submit"
                      disabled={isLoading}
                      className="w-full mt-6 bg-primary hover:bg-primary/90 text-primary-foreground disabled:opacity-50 disabled:cursor-not-allowed">
                      {isLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                      {isLoading ? "resetting..." : "reset password"}
                    </Button>
                  </>
                )}

                <div className="flex justify-center mt-4">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => navigate("/")}
                    className="text-white/70 hover:text-white hover:bg-white/10 border border-white/20">
                    back to login
                  </Button>
                </div>
              </form>
            </>
          )}
        </div>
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
