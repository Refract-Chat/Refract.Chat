import React, { createContext, useContext, useEffect, useRef, useState } from "react";

import {
  TokenUtils,
  api,
  IUserInstanceRole,
  IInterstitialReason,
  IAuthResponse,
  IUserOwn,
  IAuthMethod,
  ISessionRevokedEvent,
  toApiErrorResponse,
} from "@refract-chat/sdk";
import { storage } from "../lib/storage";
import { authSession } from "../lib/authSession";
import { clearAnimationCache } from "../lib/animatedImage";
import { showCredentialChangeWarning } from "../lib/credentialChange";

export interface IAuthContextValue {
  token: string | null;

  user: IUserOwn | null; // full user object returned from backend
  userId: number | null;

  username: string | null;

  instanceRole: IUserInstanceRole | null;

  // interstitial reason if user needs to verify email or wait for approval
  interstitial: IInterstitialReason | null;

  // temporary LOGIN token used for interstitial flows
  loginToken: string | null;

  // auth methods available to the user (email, google, etc)
  authMethods: IAuthMethod[];

  isAuthenticated: boolean;
  isLoading: boolean;
  bootstrapError: string | null;

  // specific login error reasons (e.g. "account_denied")
  loginError: string | null;

  login: (username: string, password: string) => Promise<boolean>;
  /** "check-inbox": the instance sent a link to the address (or told its owner they already have an account) */
  register: (email: string, password: string) => Promise<boolean | "check-inbox">;
  logout: () => void;
  handleSessionRevoked: (event: ISessionRevokedEvent) => void;
  // the socket's handshake refused the session token: renew it, or end the session if that's refused too
  renewRefusedSession: () => void;

  requestPasswordReset: (email: string) => Promise<boolean>;
  resetPassword: (token: string, username: string, password: string) => Promise<boolean>;
  blockPasswordResets: (days: number) => Promise<boolean>;

  // request a fresh copy of the user from API (updates `user` and `authMethods`)
  refreshUser: () => Promise<void>;
  updateUser: (patch: Partial<IUserOwn>) => void;

  // exchange OAuth callback params for a full auth session
  completeOAuthLogin: (provider: string, code: string, state: string) => Promise<string | null>;
  // finish a sign-in that the system browser completed for this window (login handoff)
  completeLoginHandoff: (response: IAuthResponse) => Promise<string | null>;
  completeInterstitialLogin: (loginToken: string, response: IAuthResponse) => Promise<string | null>;

  retryAuthBootstrap: () => Promise<void>;
}

const AuthContext = createContext<IAuthContextValue>({} as IAuthContextValue);

const RESTORE_FAILED_MESSAGE =
  "We couldn't restore your session from the API. Check the connection and retry, or sign out.";
const SESSION_EXPIRED_MESSAGE = "Your session expired. Please sign in again.";
const SESSION_REVOKED_MESSAGES: Record<ISessionRevokedEvent["reason"], string> = {
  session_expired_or_revoked: SESSION_EXPIRED_MESSAGE,
  session_revoked: "This sign-in was ended. Please sign in again.",
  credentials_changed: "Your account's sign-ins were ended. Please sign in again.",
};

export const useAuth = (): IAuthContextValue => {
  return useContext(AuthContext);
};

interface IAuthProviderProps {
  children: React.ReactNode;
}

export const AuthProvider: React.FC<IAuthProviderProps> = ({ children }) => {
  const sessionGeneration = useRef(0);
  const activeLoginTokenRef = useRef<string | null>(null);
  const [token, setToken] = useState<string | null>(null);

  const [userId, setUserId] = useState<number | null>(null);
  const [user, setUser] = useState<IUserOwn | null>(null);
  const userRevision = useRef(0);
  const updateUser = React.useCallback((patch: Partial<IUserOwn>) => {
    userRevision.current++;
    setUser((previous) => previous && { ...previous, ...patch });
  }, []);

  const [username, setUsername] = useState<string | null>(null);

  const [instanceRole, setInstanceRole] = useState<IUserInstanceRole | null>(null);

  // track if user needs to verify email or wait for approval
  const [interstitial, setInterstitial] = useState<IInterstitialReason | null>(null);

  // temporary LOGIN token used during interstitial flows (from sessionStorage)
  const [loginToken, setLoginToken] = useState<string | null>(null);

  // track auth methods returned by the backend (email, google, etc)
  const [authMethods, setAuthMethods] = useState<IUserOwn["authMethods"]>([]);

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);

  // track specific login errors (e.g. "account_denied")
  const [loginError, setLoginError] = useState<string | null>(null);

  const clearPendingLogin = () => {
    activeLoginTokenRef.current = null;
    setInterstitial(null);
    setLoginToken(null);
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.removeItem("loginToken");
    }
  };

  const beginAuthAttempt = () => {
    clearPendingLogin();
    return ++sessionGeneration.current;
  };

  const resetSession = () => {
    sessionGeneration.current++;
    clearAnimationCache();
    clearPendingLogin();
    authSession.clear();
    storage.remove("oauthProvider");
    storage.remove("oauthCode");
    storage.remove("oauthState");

    setToken(null);
    setUser(null);
    setUserId(null);
    setUsername(null);
    setInstanceRole(null);
    setAuthMethods([]);
    setBootstrapError(null);
  };

  const setAuthTokens = async (accessToken: string, refreshToken: string): Promise<string | null> => {
    const generation = sessionGeneration.current;
    const accessTokenPayload = TokenUtils.decodeTokenPayload(accessToken);
    const refreshTokenPayload = TokenUtils.decodeTokenPayload(refreshToken);

    if (!accessTokenPayload || !refreshTokenPayload) {
      setLoginError("Invalid token payload");
      return "Invalid token payload";
    }

    if (user?.id !== accessTokenPayload.userId) {
      clearAnimationCache();
      setUser(null);
      setUserId(null);
      setUsername(null);
      setInstanceRole(null);
      setAuthMethods([]);
    }

    setToken(accessToken);
    authSession.adopt(accessToken, refreshToken);
    setBootstrapError(null);

    const refreshResult = await refreshCurrentUser();
    if (generation !== sessionGeneration.current) return "Sign-in was cancelled";
    if (refreshResult) {
      resetSession();
      return refreshResult;
    }

    return null;
  };

  const refreshCurrentUser = async (options?: { preserveSessionOnError?: boolean }): Promise<string | null> => {
    const generation = sessionGeneration.current;
    const revision = userRevision.current;
    try {
      const response = await api.auth.getCurrentUser();
      if (generation !== sessionGeneration.current) return "Sign-in was cancelled";
      const nextUser = response.user
        ? {
            ...response.user,
            authMethods: response.methods || response.user.authMethods || [],
          }
        : null;

      if (!nextUser) {
        throw new Error("The session did not return a user");
      }

      // get().setCurrentUser(nextUser);
      setUser((previous) =>
        revision === userRevision.current || !previous
          ? nextUser
          : {
              ...nextUser,
              activeStatus: previous.activeStatus,
              statusMessage: previous.statusMessage,
              statusEmoji: previous.statusEmoji,
            },
      );
      setUserId(nextUser.id);
      setUsername(nextUser.username);
      setInstanceRole(nextUser.instanceRole || "USER");
      setAuthMethods(response.methods || nextUser.authMethods || []);
      setBootstrapError(null);

      return null;
    } catch (error) {
      if (generation !== sessionGeneration.current) return "Sign-in was cancelled";
      console.error("Failed to refresh user:", toApiErrorResponse(error).code);

      if (!options?.preserveSessionOnError) {
        resetSession();
      }

      return "Failed to refresh user";
    }
  };

  // the server already ended this sign-in: end it here and say why on the login page
  const endSession = (reason: string) => {
    resetSession();
    setLoginError(reason);
    setIsLoading(false);
  };

  // Renews the session token, returning the new one. Only the instance refusing the sign-in ends
  // it; while it can't be reached the session stays as it is and renewal is retried.
  const ensureFreshSession = async (): Promise<string | null> => {
    const generation = sessionGeneration.current;
    const result = await authSession.renew();
    if (generation !== sessionGeneration.current) return null;
    if (result.status === "renewed") {
      setToken(result.token);
      return result.token;
    }
    if (result.status === "ended") endSession(SESSION_EXPIRED_MESSAGE);
    return null;
  };

  const restoreSessionFromStorage = async (): Promise<void> => {
    const generation = beginAuthAttempt();
    setIsLoading(true);
    setBootstrapError(null);

    let storedToken = authSession.restore();

    if (!storedToken) {
      setIsLoading(false);
      return;
    }

    if (TokenUtils.isTokenExpired(storedToken)) {
      const result = await authSession.renew();
      if (generation !== sessionGeneration.current) return;
      if (result.status === "ended") {
        resetSession();
        setIsLoading(false);
        return;
      }
      if (result.status === "unavailable") {
        setToken(storedToken);
        setBootstrapError(RESTORE_FAILED_MESSAGE);
        setIsLoading(false);
        return;
      }
      storedToken = result.token;
    }

    setToken(storedToken);

    try {
      const refreshError = await refreshCurrentUser({ preserveSessionOnError: true });
      if (generation !== sessionGeneration.current) return;
      if (refreshError) {
        setBootstrapError(RESTORE_FAILED_MESSAGE);
      }
    } finally {
      if (generation === sessionGeneration.current) setIsLoading(false);
    }
  };

  // hold sign-in at an interstitial (email verification or admin approval). Only what the
  // interstitial page needs is kept: the LOGIN token it polls with and the auth methods that
  // hold the email address. `user` stays empty until it clears, so providers and bridges that
  // load app data for a signed-in user don't fire requests without a session token.
  const enterInterstitial = (authResponse: IAuthResponse) => {
    setInterstitial(authResponse.interstitial ?? null);
    setAuthMethods(authResponse.user?.authMethods || []);
    setLoginError(null);

    if (authResponse.loginToken) {
      activeLoginTokenRef.current = authResponse.loginToken;
      setLoginToken(authResponse.loginToken);
      if (typeof sessionStorage !== "undefined") {
        sessionStorage.setItem("loginToken", authResponse.loginToken);
      }
    }
  };

  const processAuthResponse = async (authResponse: IAuthResponse): Promise<string | null> => {
    if (authResponse.interstitial) {
      enterInterstitial(authResponse);
      return null;
    }

    const authToken = authResponse.token;
    const refreshToken = authResponse.refreshToken;

    if (!authToken || !refreshToken) {
      const errorMessage = "Authentication failed: missing token";
      setLoginError(errorMessage);
      return errorMessage;
    }

    const result = await setAuthTokens(authToken, refreshToken);
    if (result) {
      return result;
    }

    clearPendingLogin();
    setLoginError(null);
    setBootstrapError(null);
    return null;
  };

  const completeInterstitialLogin = async (expectedLoginToken: string, response: IAuthResponse) => {
    if (activeLoginTokenRef.current !== expectedLoginToken) return "Sign-in was cancelled";
    // Only one response can consume this pending sign-in. Completion belongs to
    // the auth provider, which outlives the account tree replaced by hydration.
    activeLoginTokenRef.current = null;
    return processAuthResponse(response);
  };

  // load and validate token from storage
  const completeOAuthLogin = async (provider: string, code: string, state: string): Promise<string | null> => {
    const generation = beginAuthAttempt();
    setLoginError(null);

    try {
      const authResponse = await api.auth.oauthCallback(provider, code, state, {
        persistent: authSession.remembered(),
      });
      if (generation !== sessionGeneration.current) return "Sign-in was cancelled";
      const result = await processAuthResponse(authResponse);

      if (!result) {
        storage.remove("oauthProvider");
        storage.remove("oauthCode");
        storage.remove("oauthState");
      }

      return result;
    } catch (error: any) {
      if (generation !== sessionGeneration.current) return "Sign-in was cancelled";
      const errorMessage = error?.response?.data?.message || "OAuth login failed";
      setLoginError(errorMessage);
      return errorMessage;
    }
  };

  const completeLoginHandoff = async (authResponse: IAuthResponse): Promise<string | null> => {
    beginAuthAttempt();
    setLoginError(null);
    return processAuthResponse(authResponse);
  };

  // restore any persisted session on startup
  useEffect(() => {
    restoreSessionFromStorage();
  }, []);

  // renew ahead of expiry, and as soon as the app wakes or reconnects rather than at the next tick
  useEffect(() => {
    if (!token) return;

    const check = () => {
      if (authSession.dueForRenewal()) void ensureFreshSession();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    const onOnline = () => {
      authSession.resetBackoff();
      check();
    };

    const interval = setInterval(check, 60000);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
    };
  }, [token]);

  useEffect(() => {
    api.setUnauthorizedHandler(ensureFreshSession);
    const stopWatching = authSession.onRemovedElsewhere(() => endSession("You signed out in another window."));
    return () => {
      api.setUnauthorizedHandler(null);
      stopWatching();
    };
  }, []);

  // refresh the current user info (including auth methods) from the server
  const refreshUser = async (): Promise<void> => {
    await refreshCurrentUser({ preserveSessionOnError: true });
  };

  const login = async (email: string, password: string): Promise<boolean> => {
    const generation = beginAuthAttempt();
    try {
      setLoginError(null);
      const data = await api.auth.login(email, password, { persistent: authSession.remembered() });
      if (generation !== sessionGeneration.current) return false;

      // if there's an interstitial, store loginToken and interstitial, don't set auth token
      if (data.interstitial) {
        enterInterstitial(data);
        return false; // not fully authenticated yet
      }

      return (await processAuthResponse(data)) === null;
    } catch (error: any) {
      if (generation !== sessionGeneration.current) return false;
      console.error("login failed:", toApiErrorResponse(error).code);

      // check if this is an account_denied error
      if (error?.response?.data?.code === "account_denied") {
        setLoginError("your account has been denied access");
      } else {
        setLoginError(null); // clear specific error if it's a generic failure
      }

      return false;
    }
  };

  // register new user via api then automatically log them in on success
  const register = async (email: string, password: string): Promise<boolean | "check-inbox"> => {
    const generation = beginAuthAttempt();
    try {
      const data = await api.auth.register(email, password, { persistent: authSession.remembered() });
      if (generation !== sessionGeneration.current) return false;
      if (!data?.success) return false;

      // verification: the same answer whether or not the address already had an account, with no
      // sign-in to hold; the person follows the link, then signs in
      if (data.interstitial === "pending-email-verification" && !data.loginToken) return "check-inbox";

      // approval: hold there with its LOGIN token
      if (data.interstitial && data.user) {
        enterInterstitial({ ...data, user: data.user });
        return false; // not fully authenticated yet
      }

      // after successful registration, attempt to log the user in
      const ok = await login(email, password);
      // if login returned a user, ensure `user` state is set (login already handles this)
      return ok;
    } catch (error) {
      console.error("register failed:", toApiErrorResponse(error).code);
      return false;
    }
  };

  const logout = () => {
    // end the sign-in on the server as well; best effort, so signing out still works offline
    const refreshToken = authSession.refreshToken();
    if (refreshToken) void api.auth.logout(refreshToken).catch(() => undefined);
    resetSession();
    setLoginError(null);
    setIsLoading(false);
  };

  // the socket outliving its session token is not the end of the sign-in: renew before giving up
  const handleSessionRevoked = ({ reason }: ISessionRevokedEvent) => {
    if (reason === "session_expired_or_revoked") void ensureFreshSession();
    else endSession(SESSION_REVOKED_MESSAGES[reason] ?? SESSION_EXPIRED_MESSAGE);
  };

  const blockPasswordResets = async (days: number): Promise<boolean> => {
    try {
      const data = await api.auth.blockPasswordResets(days);
      return !!data.success;
    } catch (err) {
      console.error("blockPasswordResets failed", toApiErrorResponse(err).code);
      return false;
    }
  };

  const requestPasswordReset = async (email: string): Promise<boolean> => {
    try {
      await api.auth.requestPasswordReset(email);
      return true;
    } catch (err) {
      console.error("requestPasswordReset failed", toApiErrorResponse(err).code);
      return false;
    }
  };

  const resetPassword = async (token: string, _username: string, password: string): Promise<boolean> => {
    const generation = sessionGeneration.current;
    try {
      const response = await api.auth.resetPassword(token, password);
      if (generation !== sessionGeneration.current) return false;
      resetSession();
      showCredentialChangeWarning(response);
      return true;
    } catch (err) {
      console.error("resetPassword failed", toApiErrorResponse(err).code);
      return false;
    }
  };

  const contextValue: IAuthContextValue = {
    token,
    user,
    userId,
    username,
    instanceRole,
    interstitial,
    loginToken,
    authMethods,
    // whether a token has run out is the server's to say, not this device's clock
    isAuthenticated: !!token,
    isLoading,
    bootstrapError,
    loginError,
    login,
    register,
    logout,
    handleSessionRevoked,
    renewRefusedSession: () => void ensureFreshSession(),
    requestPasswordReset,
    resetPassword,
    blockPasswordResets,
    refreshUser,
    updateUser,
    completeOAuthLogin,
    completeLoginHandoff,
    completeInterstitialLogin,
    retryAuthBootstrap: restoreSessionFromStorage,
  };

  return <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>;
};
