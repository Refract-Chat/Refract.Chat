import React, { lazy, Suspense, useEffect, useState } from "react";

import { BrowserRouter, HashRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";

import { AuthProvider, useAuth } from "./contexts/AuthContext";
import { SocketProvider } from "./contexts/SocketContext";
import { PreferencesProvider } from "./contexts/PreferencesContext";
import { LivekitProvider, useLivekit } from "./contexts/LivekitContext";
import { ThemeProvider } from "./contexts/ThemeContext";
import { DataBootstrap } from "./components/DataBootstrap";
import { NotificationSettingsProvider } from "./contexts/NotificationSettingsContext";

import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { AccountBoundary } from "./components/AccountBoundary";
import ElectronTitleBar from "./components/ElectronTitleBar";
import { AudioEventsBridge } from "./components/AudioEventsBridge";
import { ActivityNotificationsBridge } from "./components/activities/ActivityNotificationsBridge";
import { MessageNotificationsBridge } from "./components/MessageNotificationsBridge";
import { DesktopBadgeBridge } from "./components/DesktopBadgeBridge";
import { ClientActivityBridge } from "./components/ClientActivityBridge";
import { IncomingCallBridge } from "./components/IncomingCallBridge";
import { BuzzBridge } from "./components/BuzzBridge";
import { UrgentMessageBridge } from "./components/UrgentMessageBridge";
import { VoiceMoveBridge } from "./components/VoiceMoveBridge";
import { VoiceRejoinBridge } from "./components/VoiceRejoinBridge";
import { VoiceAfkBridge } from "./components/VoiceAfkBridge";
import { VoiceStateBridge } from "./components/VoiceStateBridge";
import { HotkeysBridge } from "./components/HotkeysBridge";
import { LocalControlBridge } from "./components/LocalControlBridge";
import { ModerationNoticeBridge } from "./components/ModerationNoticeBridge";
import { CalendarInvitationBridge } from "./components/CalendarInvitationBridge";
import { CalendarReminderBridge } from "./components/CalendarReminderBridge";
import { ServerJoinedBridge } from "./components/ServerJoinedBridge";
import { ServerDeletedBridge } from "./components/ServerDeletedBridge";
import { BadgeAwardBridge } from "./components/badges/BadgeAwardBridge";
import { Toaster } from "./components/ui/sonner";
import ProtectedRoute from "./components/ProtectedRoute";
import { electronAPI } from "./lib/electron";
import { prefetchVoiceEngine } from "./lib/voice/loadEngine";
import { canPopOut, popOuts } from "./lib/popOut";

import { AppLoading, AppLoadingProvider } from "./components/AppLoading";

const ChatArea = lazy(() => import("./pages/ChatArea"));
// pages reached by a link from an email or a sign-in, not by using the app
const OAuthCallbackPage = lazy(() => import("./pages/OAuthCallbackPage"));
const VerifyEmailPage = lazy(() => import("./pages/VerifyEmailPage"));
const ChangeEmailPage = lazy(() => import("./pages/ChangeEmailPage"));
const AddEmailPage = lazy(() => import("./pages/AddEmailPage"));
const PrivacyPolicyPage = lazy(() => import("./pages/PrivacyPolicyPage"));
// dialogs that outlive the menus opening them: loaded just after the app draws, not before
const ModerationDialogs = lazy(() =>
  import("./components/ModerationDialogs").then((module) => ({ default: module.ModerationDialogs })),
);
const ServerSettingsHost = lazy(() =>
  import("./components/ServerSettingsDialog").then((module) => ({ default: module.ServerSettingsHost })),
);
const ServerActionDialogs = lazy(() =>
  import("./components/ServerActionDialogs").then((module) => ({ default: module.ServerActionDialogs })),
);
const ScreenSharePickerBridge = lazy(() =>
  import("./components/ScreenSharePickerBridge").then((module) => ({ default: module.ScreenSharePickerBridge })),
);
const DevAudioPanel = lazy(() =>
  import("./components/DevAudioPanel").then((module) => ({ default: module.DevAudioPanel })),
);
// the voice stack: loaded with the first call (see CallRoomHost)
const CallRoom = lazy(() => import("./components/LiveKitBridge").then((module) => ({ default: module.CallRoom })));
const FloatingStreamPlayer = lazy(() =>
  import("./components/FloatingStreamPlayer").then((module) => ({ default: module.FloatingStreamPlayer })),
);
const ActivityHost = lazy(() =>
  import("./components/activities/ActivityHost").then((module) => ({ default: module.ActivityHost })),
);
const PopOutHost = lazy(() => import("./components/PopOutHost").then((module) => ({ default: module.PopOutHost })));
const InviteLinkPage = lazy(() => import("./pages/InviteLinkPage"));
const MessageLinkPage = lazy(() => import("./pages/MessageLinkPage"));
const RouteCallBar = lazy(() =>
  import("./components/shell/FloatingCallBar").then((module) => ({ default: module.FloatingCallBar })),
);

/**
 * The call's room and the bridges that follow it. Nothing of livekit loads
 * until the first call has a token; from then on it stays mounted, as a call
 * ending and another starting reuse it. Once the app is idle the engine is
 * fetched ahead of time, so joining rarely waits for the download.
 */
function CallRoomHost() {
  const { livekitToken } = useLivekit();
  const [started, setStarted] = useState(false);
  useEffect(() => {
    if (livekitToken) setStarted(true);
  }, [livekitToken]);
  useEffect(() => {
    if (typeof window.requestIdleCallback !== "function") {
      const timer = window.setTimeout(prefetchVoiceEngine, 5000);
      return () => window.clearTimeout(timer);
    }
    const idle = window.requestIdleCallback(prefetchVoiceEngine, { timeout: 10_000 });
    return () => window.cancelIdleCallback(idle);
  }, []);
  return started ? (
    <Suspense fallback={null}>
      <CallRoom />
    </Suspense>
  ) : null;
}

/** a page reached from a link, loaded when it is opened */
const linkPage = (element: React.ReactNode) => <Suspense fallback={<AppLoading stage="session" />}>{element}</Suspense>;

function PersistentCallSurface() {
  const { pathname } = useLocation();
  const { connectedChannelId } = useLivekit();
  // windows popped out of a call close with it
  useEffect(() => popOuts.closeWhere((target) => target.channelId !== connectedChannelId), [connectedChannelId]);
  return (
    <>
      {connectedChannelId !== null && (
        <Suspense fallback={null}>
          <FloatingStreamPlayer />
          {/* the call's activity, on its stage or as a mini window away from it */}
          <ActivityHost />
          {/* streams and cameras popped out into windows of their own (desktop app) */}
          {canPopOut() && <PopOutHost />}
        </Suspense>
      )}
      {/* the shell on / has its own call bar */}
      {pathname !== "/" && (
        <Suspense fallback={null}>
          <RouteCallBar />
        </Suspense>
      )}
    </>
  );
}

// The packaged Electron app serves one page, refract://app/index.html (or loads it from disk, its way back),
// where path routing would navigate away from it.
const Router =
  window.location.protocol === "http:" || window.location.protocol === "https:" ? BrowserRouter : HashRouter;

export default function App(): React.JSX.Element {
  return (
    <Router>
      <LiveApplication />
    </Router>
  );
}

function LiveApplication(): React.JSX.Element {
  return (
    <AuthProvider>
      <AppLoadingProvider>
        <AccountApplication />
      </AppLoadingProvider>
    </AuthProvider>
  );
}

function AccountApplication(): React.JSX.Element {
  const { user } = useAuth();
  // Every cache, pending write and call belongs to one account. Refreshing the
  // same user's profile keeps the tree; signing out or switching replaces it.
  return (
    <AccountBoundary accountId={user?.id ?? null}>
      <SocketProvider>
        <PreferencesProvider>
          <NotificationSettingsProvider>
            <DataBootstrap>
              <ThemeProvider>
                <LivekitProvider>
                  <AudioEventsBridge />
                  <ActivityNotificationsBridge />
                  {/* notifications need the data, Livekit and Theme, so they sit
                      inside every provider rather than beside the router */}
                  <MessageNotificationsBridge />
                  <DesktopBadgeBridge />
                  <ClientActivityBridge />
                  <IncomingCallBridge />
                  <BuzzBridge />
                  <UrgentMessageBridge />
                  <VoiceMoveBridge />
                  <VoiceRejoinBridge />
                  <VoiceAfkBridge />
                  <VoiceStateBridge />
                  {/* the call's controls from the desktop app's hotkeys; a browser has none */}
                  {electronAPI.isElectron() && <HotkeysBridge />}
                  {/* and from other programs on the computer, where this desktop build has local control */}
                  {electronAPI.hasLocalControl() && <LocalControlBridge />}
                  <ModerationNoticeBridge />
                  <CalendarReminderBridge />
                  <CalendarInvitationBridge />
                  <ServerJoinedBridge />
                  <ServerDeletedBridge />
                  <BadgeAwardBridge />
                  <Suspense fallback={null}>
                    <ModerationDialogs />
                    <ServerSettingsHost />
                    <ServerActionDialogs />
                    {electronAPI.hasScreenSharePicker() && <ScreenSharePickerBridge />}
                  </Suspense>
                  <Toaster />
                  <Routes>
                    {/* OAuth callback route - must be outside ProtectedRoute for accessibility during login */}
                    <Route path="/oauth/:provider/callback" element={linkPage(<OAuthCallbackPage />)} />

                    {/* Email verification route - must be outside ProtectedRoute for accessibility during registration */}
                    <Route path="/verify-email" element={linkPage(<VerifyEmailPage />)} />

                    {/* Links from account settings: the new address (changes the email), and a new email sign-in.
                        Outside ProtectedRoute, as the emailed link may be opened in any browser */}
                    <Route path="/change-email" element={linkPage(<ChangeEmailPage />)} />
                    <Route path="/add-email" element={linkPage(<AddEmailPage />)} />

                    {/* Public legal page - outside ProtectedRoute so it renders without signing in */}
                    <Route path="/privacy-policy" element={linkPage(<PrivacyPolicyPage />)} />

                    {/* Protected routes */}
                    <Route
                      path="/*"
                      element={
                        <div className="flex flex-col h-screen">
                          <ElectronTitleBar />
                          <div className="flex-1 overflow-hidden">
                            <AppErrorBoundary>
                              <ProtectedRoute>
                                <Routes>
                                  <Route
                                    path="/"
                                    element={
                                      <Suspense fallback={<AppLoading stage="application" />}>
                                        <ChatArea />
                                      </Suspense>
                                    }
                                  />
                                  <Route
                                    path="/invite/:code"
                                    element={
                                      <Suspense fallback={<AppLoading stage="invite" />}>
                                        <InviteLinkPage />
                                      </Suspense>
                                    }
                                  />
                                  <Route
                                    path="/message/:guid"
                                    element={
                                      <Suspense fallback={<AppLoading stage="message" />}>
                                        <MessageLinkPage />
                                      </Suspense>
                                    }
                                  />
                                  <Route path="/*" element={<Navigate to="/" replace />} />
                                </Routes>
                                <CallRoomHost />
                                <PersistentCallSurface />
                              </ProtectedRoute>
                            </AppErrorBoundary>
                          </div>
                        </div>
                      }
                    />
                  </Routes>
                  <Suspense fallback={null}>
                    <DevAudioPanel />
                  </Suspense>
                </LivekitProvider>
              </ThemeProvider>
            </DataBootstrap>
          </NotificationSettingsProvider>
        </PreferencesProvider>
      </SocketProvider>
    </AccountBoundary>
  );
}
