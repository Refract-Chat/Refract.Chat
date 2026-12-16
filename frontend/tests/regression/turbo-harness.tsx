import { Profiler, useState } from "react";
// The suite serves a production build, where <Profiler> onRender never fires;
// the profiling renderer keeps production behaviour and reports commits.
import { createRoot } from "react-dom/profiling";
import { MemoryRouter } from "react-router-dom";
import { api, SocketEventType, type IClientPreferences } from "@refract-chat/sdk";
import { DataBootstrap } from "../../src/components/DataBootstrap";
import { useCurrentUser } from "../../src/hooks/useCurrentUser";
import { useUserLookup } from "../../src/hooks/useUsers";
import { NotificationSettingsProvider } from "../../src/contexts/NotificationSettingsContext";
import { usePreferences } from "../../src/contexts/PreferencesContext";
import { ThemeProvider } from "../../src/contexts/ThemeContext";
import { ShellProfileMenu } from "../../src/components/shell/ShellProfileMenu";
import { TurboProMaxDialog } from "../../src/components/turbo/TurboProMaxDialog";
import { ShellContext, type ShellContextValue } from "../../src/components/shell/ShellContext";
import { ColorThemeSettings } from "../../src/components/settings/ColorThemeSettings";
import { TurboSettings } from "../../src/components/settings/TurboSettings";
import { UserAvatar } from "../../src/components/UserAvatar";
import { ProfileView } from "../../src/components/profile/ProfileView";
import { useProfileViewModel } from "../../src/components/profile/model";
import { Toaster } from "../../src/components/ui/sonner";
import { PreferencesProvider, deliver, user } from "./contexts";
import { useMovedData } from "./movedData";
import "./styles.css";

const STORAGE_KEY = "turbo-regression-account";
const restored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null");
Object.assign(user, {
  guid: "turbo-owner",
  displayName: "MrCel",
  turbo: false,
  icon: null,
  banner: null,
  preferences: new URLSearchParams(location.search).has("hiddenThemes") ? { colorThemesUnlocked: true } : {},
  ...restored,
});
const peer = { id: 2, guid: "turbo-peer", username: "peer", turbo: false, icon: null, banner: null };
const calls: unknown[][] = [];
const disableCalls: unknown[][] = [];
let failUnlock = false;
let failDisable = false;
let delayDisable = false;
let broadcastDisable = true;
let finishDisable: (() => void) | undefined;
let dialogCommits = 0;
const recordDialogCommit = () => {
  dialogCommits++;
};
const saveAccount = () => sessionStorage.setItem(STORAGE_KEY, JSON.stringify(user));
const upgradeAccount = () => ({
  ...user,
  turbo: true,
  updatedAt: "2026-10-27T04:00:00.000Z",
  preferences: { ...(user as any).preferences, colorTheme: "pure-gold", colorCss: "" },
});
const announceUpgrade = (upgraded: ReturnType<typeof upgradeAccount>) => {
  deliver(SocketEventType.USER_UPDATE, { user: upgraded });
  const { preferences: _privatePreferences, ...publicUser } = upgraded;
  deliver(SocketEventType.USER_PROFILE_UPDATED, { userId: user.id, user: publicUser });
};
const disableAccount = () => ({ ...user, turbo: false, updatedAt: "2026-10-27T04:01:00.000Z" });
const announceDisable = (disabled: ReturnType<typeof disableAccount>) => {
  deliver(SocketEventType.USER_UPDATE, { user: disabled });
  const { preferences: _privatePreferences, ...publicUser } = disabled as any;
  deliver(SocketEventType.USER_PROFILE_UPDATED, { userId: user.id, user: publicUser });
};

Object.assign(api.instance, { getLocalDetails: async () => ({ instanceDetails: {} }) });
Object.assign(api.emoji, { listEmojis: async () => ({ packs: [] }) });
Object.assign(api.peer, { getPeerSettings: async () => ({ peerSettings: [] }) });
Object.assign(api.notifications, { getSettings: async () => ({ servers: [], channels: [] }) });
Object.assign(api.server, { getUserServers: async () => ({ servers: [] }) });
Object.assign(api.channel, { getPrivateChannels: async () => ({ channels: [] }) });
Object.assign(api.live, {
  getPrivateLiveData: async () => ({ channels: [] }),
  getServersLiveData: async () => ({ channels: [] }),
});
Object.assign(api.read, {
  getChannelUnreadCounts: async () => ({ unreadCounts: {}, mentionCounts: {} }),
});
Object.assign(api.friends, {
  getFriends: async () => ({ friendships: [] }),
  getIncomingFriendRequests: async () => ({ requests: [] }),
  getOutgoingFriendRequests: async () => ({ requests: [] }),
  getBlockedUsers: async () => ({ blocked: [] }),
});
Object.assign(api.user, {
  unlockTurbo: async (...args: unknown[]) => {
    calls.push(args);
    if (failUnlock) throw new Error("The imaginary gold vault is temporarily closed.");
    const upgraded = upgradeAccount();
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(upgraded));
    // The production endpoint publishes both updates before returning its response.
    announceUpgrade(upgraded);
    return { success: true, user: upgraded };
  },
  disableTurbo: async (...args: unknown[]) => {
    disableCalls.push(args);
    if (delayDisable) await new Promise<void>((resolve) => (finishDisable = resolve));
    if (failDisable) throw new Error("Couldn't disable Turbo. Try again.");
    const disabled = disableAccount();
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(disabled));
    if (broadcastDisable) announceDisable(disabled);
    return { success: true, user: disabled };
  },
  updateUserPreferences: async (preferences: IClientPreferences) => {
    Object.assign(user, { preferences });
    saveAccount();
    return { preferences };
  },
  getProfile: async (userGuid: string) => ({
    profile: {
      userId: userGuid === user.guid ? user.id : peer.id,
      user: userGuid === user.guid ? { ...user } : { ...peer },
      pronouns: null,
      bio: "Already enjoying all the free features.",
      primaryColor: null,
      accentColor: null,
      background: null,
      customCss: null,
      badges: [],
      mutualServers: [],
      mutualFriends: [],
    },
  }),
});

const noop = () => {};
const typingPerf = new URLSearchParams(location.search).has("typingPerf");
const shell: ShellContextValue = {
  page: "friends",
  goHome: noop,
  goFriends: noop,
  goBack: () => false,
  goInbox: noop,
  openServer: noop,
  openChannel: noop,
  openMessage: noop,
  openSplit: noop,
  openSettings: noop,
  openInstanceManage: noop,
  createServer: noop,
  joinServer: noop,
  voiceServerId: null,
};

function Harness() {
  const data = useMovedData();
  const { getUser } = useUserLookup();
  const currentUser = useCurrentUser();
  const { preferences, isLoaded } = usePreferences();
  const profile = useProfileViewModel(user.id);
  Object.assign(window, {
    turboTest: {
      calls,
      disableCalls,
      preferences,
      account: currentUser,
      getDialogCommits: () => dialogCommits,
      upgradeOtherSession: () => announceUpgrade(upgradeAccount()),
      disableOtherSession: () => {
        const disabled = disableAccount();
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(disabled));
        announceDisable(disabled);
      },
      failDisable: (fail: boolean) => {
        failDisable = fail;
      },
      delayDisable: (delay: boolean) => {
        delayDisable = delay;
      },
      broadcastDisable: (broadcast: boolean) => {
        broadcastDisable = broadcast;
      },
      finishDisable: () => finishDisable?.(),
      failUnlock: (fail: boolean) => {
        failUnlock = fail;
      },
      cachePeer: () => deliver(SocketEventType.USER_PROFILE_UPDATED, { userId: peer.id, user: { ...peer } }),
      upgradePeer: () => {
        deliver(SocketEventType.USER_PROFILE_UPDATED, { userId: peer.id, user: { ...peer, turbo: true } });
      },
      disablePeer: () => {
        deliver(SocketEventType.USER_PROFILE_UPDATED, { userId: peer.id, user: { ...peer, turbo: false } });
      },
    },
  });
  return (
    <ShellContext.Provider value={shell}>
      <main style={{ maxWidth: 960, margin: "0 auto", padding: 24 }}>
        <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <h1>Turbo regression</h1>
          <Profiler id="turbo-profile-menu" onRender={recordDialogCommit}>
            <ShellProfileMenu />
          </Profiler>
        </header>
        <output data-testid="ready">{String(isLoaded && !data.isLoadingInitialData && !data.initialDataError)}</output>
        <output data-testid="peer-turbo">{String(getUser(peer.id)?.turbo)}</output>
        <div style={{ display: "flex", gap: 28, alignItems: "center", margin: "24px 0" }}>
          <div data-testid="own-message-avatar">
            <UserAvatar user={currentUser} size="sm" />
          </div>
          <div data-testid="own-member-avatar">
            <UserAvatar userId={user.id} size="md" showStatus />
          </div>
          <div data-testid="own-friend-avatar">
            <UserAvatar user={currentUser} size="lg" showStatus />
          </div>
          <div data-testid="peer-avatar">
            <UserAvatar user={peer as any} size="md" showStatus />
          </div>
        </div>
        <section aria-label="Appearance">
          <ColorThemeSettings />
          <TurboSettings />
        </section>
        <div data-testid="own-profile" style={{ maxWidth: 360 }}>
          {profile && <ProfileView model={profile} surface="card" scope="turbo-regression" />}
        </div>
      </main>
      <Toaster />
    </ShellContext.Provider>
  );
}

/** Isolate input work from the menu/avatar/profile requests exercised by the other cases. */
function TypingPerfHarness() {
  const data = useMovedData();
  const currentUser = useCurrentUser();
  const { preferences, isLoaded } = usePreferences();
  const [open, setOpen] = useState(true);
  const ready = isLoaded && !data.isLoadingInitialData && !data.initialDataError;
  Object.assign(window, {
    turboTest: {
      calls,
      preferences,
      account: currentUser,
      getDialogCommits: () => dialogCommits,
    },
  });
  return (
    <>
      <output data-testid="ready">{String(ready)}</output>
      {ready && (
        <Profiler id="turbo-dialog-typing" onRender={recordDialogCommit}>
          <TurboProMaxDialog open={open} onOpenChange={setOpen} />
        </Profiler>
      )}
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <MemoryRouter>
    <PreferencesProvider>
      <ThemeProvider>
        <NotificationSettingsProvider>
          <DataBootstrap>{typingPerf ? <TypingPerfHarness /> : <Harness />}</DataBootstrap>
        </NotificationSettingsProvider>
      </ThemeProvider>
    </PreferencesProvider>
  </MemoryRouter>,
);
