import React, { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { Loader2, AlertCircle, CheckCircle2 } from "lucide-react";

import { Alert, AlertDescription } from "../components/ui/alert";
import { storage } from "../lib/storage";
import { api, isHandoffOAuthState } from "@refract-chat/sdk";

export default function OAuthCallbackPage(): React.JSX.Element {
  const { provider } = useParams<{ provider: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // a desktop-app sign-in: the browser's part is done, the app picks the result up itself
  const [handedOff, setHandedOff] = useState(false);

  useEffect(() => {
    const handleCallback = async () => {
      try {
        // validate required parameters
        if (!provider) {
          throw new Error("Missing provider parameter");
        }

        const code = searchParams.get("code");
        const state = searchParams.get("state");
        const providerError = searchParams.get("error");

        // a login started by the desktop app (login handoff): report the outcome to the server.
        // This window has no opener there, and the app holds the secret that collects the result.
        if (isHandoffOAuthState(state)) {
          setSearchParams({}, { replace: true });

          const result = providerError ? { error: providerError } : code ? { code } : null;
          if (!result) {
            throw new Error("Missing required OAuth parameters (code or state)");
          }

          await api.auth.completeOAuthHandoff(provider, state, result);
          setIsLoading(false);
          setHandedOff(true);
          return;
        }

        if (!code || !state) {
          throw new Error("Missing required OAuth parameters (code or state)");
        }

        // remove oauth query params from the url with `setSearchParams`
        setSearchParams({}, { replace: true });

        // store the auth provider, code and state in local storage for the login page to complete the flow
        storage.set("oauthProvider", provider);
        storage.set("oauthCode", code);
        storage.set("oauthState", state);

        // post success message to opener window
        if (window.opener) {
          window.opener.postMessage(
            {
              type: "oauth_success",
            },
            "*",
          );
        }

        // close popup after delay to ensure message delivery
        setTimeout(() => {
          window.close();
        }, 200);
      } catch (err: any) {
        // log error for debugging
        console.error("OAuth callback error:", err);

        // set error message
        const errorMessage = err?.message || err?.error || "OAuth callback failed";
        setError(errorMessage);

        // post error message to opener window so login page can display it
        if (window.opener) {
          window.opener.postMessage(
            {
              type: "oauth_error",
              data: {
                error: "oauth_callback_failed",
                message: errorMessage,
              },
            },
            "*",
          );
        }

        setIsLoading(false);
      }
    };

    handleCallback();
  }, []);

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
      <div className="w-full max-w-md">
        <div className="bg-white/10 glass-surface rounded-lg border border-white/20 shadow-xl p-8">
          {handedOff ? (
            <div className="flex flex-col items-center gap-4">
              <CheckCircle2 className="h-8 w-8 text-primary" />
              <p className="text-center text-white/90">
                Done. Return to Refract Chat to finish, you can close this tab.
              </p>
            </div>
          ) : isLoading && !error ? (
            <div className="flex flex-col items-center gap-4">
              <Loader2 className="h-8 w-8 animate-spin text-primary" />
              <p className="text-center text-white/70">Completing {provider} authentication...</p>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center gap-4">
              <AlertCircle className="h-8 w-8 text-red-500" />
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
              <p className="text-center text-white/70 text-sm">
                The login window will close automatically. If it doesn't, you can close it manually.
              </p>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
