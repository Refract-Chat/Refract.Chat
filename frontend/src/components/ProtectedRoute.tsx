import React, { lazy, Suspense } from "react";
import { useLocation } from "react-router-dom";

import { LoadFailureView } from "./LoadFailureView";
import { AppLoading } from "./AppLoading";
import { useAuth } from "../contexts/AuthContext";
import { electronAPI } from "../lib/electron";
import { storage } from "../lib/storage";

// signed-in sessions never show these, so they load only when they are shown
const ServerSetupPage = lazy(() => import("../pages/ServerSetupPage"));
const LoginPage = lazy(() => import("../pages/LoginPage"));
const ResetPasswordPage = lazy(() => import("../pages/ResetPasswordPage"));
const InterstitialPage = lazy(() => import("../pages/InterstitialPage"));

const page = (element: React.ReactNode) => <Suspense fallback={<AppLoading stage="session" />}>{element}</Suspense>;

interface IProtectedRouteProps {
  children: React.ReactNode;
}

export default function ProtectedRoute({ children }: IProtectedRouteProps): React.JSX.Element {
  const { isAuthenticated, isLoading, interstitial, bootstrapError, retryAuthBootstrap, logout } = useAuth();
  const location = useLocation();

  // Keep the startup progress visible while checking auth state.
  if (isLoading) {
    return <AppLoading stage="session" />;
  }

  // show server setup page if in electron and no server url set, or if explicitly navigating to /setup
  const isSetupRoute = location.pathname === "/setup";
  if (electronAPI.isElectron() && (isSetupRoute || !storage.has("serverUrl"))) {
    return page(<ServerSetupPage />);
  }

  // show reset page for reset routes (accessible without auth)
  const isResetRoute = location.pathname === "/reset/complete" || location.pathname === "/reset/block";
  if (isResetRoute) {
    return page(<ResetPasswordPage />);
  }

  if (bootstrapError && isAuthenticated) {
    return (
      <LoadFailureView
        title="Couldn't restore your session"
        description={bootstrapError}
        onRetry={retryAuthBootstrap}
        retryLabel="Retry session check"
        secondaryAction={{
          label: "Sign out",
          onClick: logout,
          variant: "outline",
        }}
        className="min-h-screen bg-background"
      />
    );
  }

  // show interstitial if user needs to verify email or wait for approval (check before auth)
  if (interstitial) {
    return page(<InterstitialPage />);
  }

  // redirect to login if not authenticated
  if (!isAuthenticated) {
    return page(<LoginPage />);
  }

  // render protected content
  return <>{children}</>;
}
