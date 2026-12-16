import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { api, TokenUtils, type IEmojiPack } from "@refract-chat/sdk";
import { AuthProvider, useAuth } from "../../src/contexts/AuthContext.tsx?accountRegression";
import { PreferencesProvider, usePreferences } from "../../src/contexts/PreferencesContext.tsx?accountRegression";
import { DataBootstrap } from "../../src/components/DataBootstrap.tsx?accountRegression";
import { useEmojiPacks } from "../../src/hooks/useEmojiPacks.ts?accountRegression";
import { useUserLookup } from "../../src/hooks/useUsers.ts?accountRegression";
import { useServers } from "../../src/hooks/useServers";
import { serverActions } from "../../src/lib/serverActions";
import { useMovedData } from "./movedData";
import { NotificationSettingsProvider } from "../../src/contexts/NotificationSettingsContext.tsx?accountRegression";
import { AccountBoundary } from "../../src/components/AccountBoundary";
import InterstitialPage from "../../src/pages/InterstitialPage.tsx?accountRegression";
import LoginPage from "../../src/pages/LoginPage.tsx?accountRegression";
import { ThemeProvider } from "../../src/contexts/ThemeContext";

const token = (userId: number) =>
  `e30.${btoa(JSON.stringify({ userId, type: "SESSION", exp: Math.floor(Date.now() / 1000) + 3600 }))}.test`;
const user = (id: number) => ({
  id,
  username: `user-${id}`,
  guid: `user-${id}`,
  instanceRole: "USER",
  activeStatus: "online",
  preferences: { colorTheme: `theme-${id}` },
  authMethods: [],
});
const server = (id: number) => ({
  id,
  name: "Same name",
  createdBy: id,
  members: [{ userId: id * 11, user: user(id * 11), roles: [] }],
});
const channel = (id: number) => ({
  id: id * 10,
  serverId: id,
  name: `channel-${id}`,
  type: "SERVER_TEXT",
  members: [],
});
let owner = 0;
let mounts = 0;
const extras: any[] = [];
const saves: { owner: number; preferences: any; aborted: boolean }[] = [];
let releaseServers = () => {};
let releaseHydration = () => {};
let releaseSave = () => {};
let releaseLogin = () => {};
const statusRequests: ((response: any) => void)[] = [];
const oauthLogin = new URLSearchParams(location.search).has("oauthLogin");
// the desktop app's sign-in: the provider opens in the system browser and the page waits for the server's handoff
const electronLogin = new URLSearchParams(location.search).get("oauthLogin") === "electron";
if (electronLogin) (window as any).electronAPI = { isElectron: true };
const control = {
  auth: null as any,
  data: null as any,
  prefs: null as any,
  mount: 0,
  failHydration: false,
  delayHydration: false,
  delayServers: false,
  delaySave: false,
  delayLogin: false,
  requireApproval: false,
  approve: () => statusRequests.splice(0).forEach((resolve) => resolve({ token: token(1), refreshToken: token(1) })),
  statusRequests,
  oauthExchanges: 0,
  handoffChallenges: [] as string[],
  handoffVerifiers: [] as string[],
  handoffPolls: 0,
  // what the next handoff poll answers once: a sign-in, a refusal, or null to keep it pending
  handoffAnswer: null as null | "signed-in" | { error: string },
  popup: null as Window | null,
  // the instance's sign-in methods; ?noSignIn starts with none turned on
  authMethods: new URLSearchParams(location.search).has("noSignIn")
    ? [{ name: "email", enabled: false }]
    : [{ name: "google", enabled: true }],
  showLogin: (_show: boolean) => {},
  waitingServers: false,
  waitingHydration: false,
  waitingLogin: false,
  loginAttempt: null as Promise<boolean> | null,
  serverResponses: [] as number[],
  unreadRequests: [] as number[],
  unreadCounts: {} as Record<number, number>,
  emojiPacks: [] as IEmojiPack[],
  releaseServers: () => releaseServers(),
  releaseHydration: () => releaseHydration(),
  releaseSave: () => releaseSave(),
  releaseLogin: () => releaseLogin(),
  saves,
  snapshot: () => ({
    userId: control.auth?.user?.id ?? null,
    authenticated: control.auth?.isAuthenticated,
    loading: control.auth?.isLoading || control.data?.isLoadingInitialData,
    servers: control.data?.servers.map((item: any) => item.id),
    messages: control.data?.messages.map((item: any) => item.content),
    previousPeer: control.data?.getUser(11)?.id ?? null,
    mount: control.mount,
  }),
};
Object.assign(window, { accountTest: control });
const setToken = api.setToken.bind(api);
api.setToken = (value) => {
  owner = value ? (TokenUtils.decodeTokenPayload(value)?.userId ?? 0) : 0;
  setToken(value);
};
const clearToken = api.clearToken.bind(api);
api.clearToken = () => {
  owner = 0;
  clearToken();
};
Object.assign(api.auth, {
  login: async (email: string) => {
    if (control.delayLogin) {
      control.delayLogin = false;
      control.waitingLogin = true;
      await new Promise<void>((resolve) => {
        releaseLogin = resolve;
      });
    }
    return control.requireApproval
      ? { interstitial: "pending-approval", loginToken: token(Number(email)), user: user(Number(email)) }
      : { token: token(Number(email)), refreshToken: token(Number(email)) };
  },
  checkLoginStatus: () => new Promise((resolve) => statusRequests.push(resolve)),
  getOAuthLoginUrl: async (_provider: string, challenge?: string) => {
    if (challenge) control.handoffChallenges.push(challenge);
    return { authUrl: "/tests/regression/async-hooks.html" };
  },
  pollLoginHandoff: async (verifier: string) => {
    control.handoffVerifiers.push(verifier);
    control.handoffPolls++;
    const answer = control.handoffAnswer;
    if (!answer) return { success: true, pending: true };
    control.handoffAnswer = null;
    if (answer === "signed-in") return { token: token(1), refreshToken: token(1) };
    throw { code: "unauthorized", message: answer.error };
  },
  oauthCallback: async () => {
    control.oauthExchanges++;
    return { token: token(1), refreshToken: token(1) };
  },
  getCurrentUser: async () => {
    const id = owner;
    if (control.delayHydration) {
      control.delayHydration = false;
      control.waitingHydration = true;
      await new Promise<void>((resolve) => {
        releaseHydration = resolve;
      });
    }
    if (control.failHydration) throw new Error("Offline");
    return { user: user(id), methods: [] };
  },
});
Object.assign(api.instance, {
  getLocalDetails: async () => ({ instanceDetails: { authMethods: control.authMethods } }),
});
if (oauthLogin) {
  const open = window.open.bind(window);
  window.open = (...args) => (control.popup = open(...args));
}
Object.assign(api.emoji, { listEmojis: async () => ({ packs: control.emojiPacks }) });
Object.assign(api.peer, { getPeerSettings: async () => ({ peerSettings: [] }) });
Object.assign(api.notifications, { getSettings: async () => ({ servers: [], channels: [] }) });
Object.assign(api.server, {
  getUserServers: async () => {
    const answer = { servers: [server(owner), ...extras] };
    if (control.delayServers) {
      control.delayServers = false;
      control.waitingServers = true;
      await new Promise<void>((resolve) => {
        releaseServers = resolve;
      });
    }
    control.serverResponses.push(answer.servers[0].id);
    return answer;
  },
  getServerChannels: async (id: number) => ({ channels: [channel(id)], categories: [] }),
  createServer: async () => {
    const created = server(99);
    extras.push(created);
    return { server: created };
  },
});
Object.assign(api.channel, {
  getPrivateChannels: async () => ({ channels: [] }),
  getChannelMembers: async () => ({ members: [] }),
});
Object.assign(api.role, { listServerRoles: async () => ({ roles: [] }) });
Object.assign(api.live, {
  getPrivateLiveData: async () => ({ channels: [] }),
  getServersLiveData: async () => ({ channels: [] }),
  getServerLiveData: async () => ({ channels: [] }),
  getChannelLiveData: async () => ({ channels: [] }),
});
Object.assign(api.friends, {
  getFriends: async () => ({ friendships: [] }),
  getIncomingFriendRequests: async () => ({ requests: [] }),
  getOutgoingFriendRequests: async () => ({ requests: [] }),
  getBlockedUsers: async () => ({ blocked: [] }),
});
Object.assign(api.read, {
  getChannelUnreadCounts: async () => {
    control.unreadRequests.push(owner);
    return { unreadCounts: { ...control.unreadCounts }, serverUnreadCounts: {}, mentionCounts: {} };
  },
  getReadState: async () => ({ channelRead: null }),
});
Object.assign(api.message, {
  getChannelMessages: async (channelId: number) => ({
    items: [{ id: channelId, channelId, content: `private-${owner}`, createdBy: owner, createdAt: 1000 }],
  }),
  getChannelPins: async () => ({ pins: [] }),
});
Object.assign(api.user, {
  updateUserPreferences: async (preferences: any, options: { token?: string; signal?: AbortSignal }) => {
    const saved = { owner: TokenUtils.decodeTokenPayload(options.token!)!.userId, preferences, aborted: false };
    saves.push(saved);
    if (control.delaySave) {
      control.delaySave = false;
      await new Promise<void>((resolve, reject) => {
        releaseSave = resolve;
        options.signal?.addEventListener(
          "abort",
          () => {
            saved.aborted = true;
            reject(new Error("aborted"));
          },
          { once: true },
        );
      });
    }
    return { preferences };
  },
});

function Probe() {
  const [mount] = useState(() => ++mounts);
  control.mount = mount;
  // the data context, with what has moved out of it
  control.data = {
    ...useMovedData(),
    ...useEmojiPacks(),
    ...useUserLookup(),
    servers: useServers(),
    ...serverActions,
  };
  control.prefs = usePreferences();
  return <output>{JSON.stringify(control.snapshot())}</output>;
}

function Harness() {
  const [showLogin, setShowLogin] = useState(true);
  control.showLogin = setShowLogin;
  const auth = useAuth();
  control.auth = auth;
  return (
    <AccountBoundary accountId={auth.user?.id ?? null}>
      <PreferencesProvider>
        <NotificationSettingsProvider>
          <DataBootstrap>
            <Probe />
            {oauthLogin && showLogin && (
              <ThemeProvider>
                <LoginPage />
              </ThemeProvider>
            )}
            {auth.interstitial && <InterstitialPage />}
          </DataBootstrap>
        </NotificationSettingsProvider>
      </PreferencesProvider>
    </AccountBoundary>
  );
}
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MemoryRouter>
      <AuthProvider>
        <Harness />
      </AuthProvider>
    </MemoryRouter>
  </StrictMode>,
);
