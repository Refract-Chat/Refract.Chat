import { useState } from "react";
import { api, type IClientPreferences, type IMedia } from "@refract-chat/sdk";
import { PreferencesProvider, user } from "./contexts";
import { usePreferences } from "../../src/contexts/PreferencesContext";
import { useServers } from "../../src/hooks/useServers";
import { ThemeProvider } from "../../src/contexts/ThemeContext";
import { ProfileView } from "../../src/components/profile/ProfileView";
import { useProfileViewModel, type ProfileDraft, type ProfileSurface } from "../../src/components/profile/model";
import { profileScopeKey } from "../../src/lib/profileStyle";
import { userStore } from "../../src/lib/stores/userStore";
import { ServerMenu } from "../../src/components/ServerMenu";
import { UserMenu } from "../../src/components/UserMenu";
import { SettingsDialog, openUserSettings } from "../../src/components/SettingsDialog";
import { UserAvatar } from "../../src/components/UserAvatar";
import { useMovedData } from "./movedData";

const STORAGE_KEY = "css-preferences-saved";
const saves: IClientPreferences[] = [];
const enabled = new URLSearchParams(location.search).has("cssPreferences");

if (enabled) {
  Object.assign(user, { preferences: JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null") });
  api.user.updateUserPreferences = async (preferences) => {
    saves.push(structuredClone(preferences));
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    return { preferences } as any;
  };
}

function ProfileProbe({
  id,
  userId = 2,
  serverId,
  surface,
  preview = false,
  media,
  draft,
  speaking = false,
}: {
  id: string;
  userId?: number;
  serverId?: number;
  surface: ProfileSurface;
  preview?: boolean;
  media?: IMedia;
  draft?: ProfileDraft;
  speaking?: boolean;
}) {
  const model = useProfileViewModel(userId, {
    serverId,
    draft: {
      customCss: ".profile-avatar { outline: 7px solid rgb(1, 2, 3); }",
      primaryColor: "#aa3300",
      accentColor: "#440077",
      ...(media ? { icon: media, banner: media, background: media } : {}),
      ...draft,
    },
  });
  return (
    <div data-testid={id} style={{ width: 230, height: 190, overflow: "hidden" }}>
      {model && (
        <ProfileView
          model={model}
          surface={surface}
          scope={profileScopeKey(userId, preview ? "preview" : undefined)}
          forceStyles={preview}
          speaking={speaking}
        />
      )}
    </div>
  );
}

function CssPreferencesProbe() {
  const data = useMovedData();
  const servers = useServers();
  const { preferences, updatePreferences, isLoaded } = usePreferences();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [media, setMedia] = useState<IMedia>();
  const [profileDraft, setProfileDraft] = useState<ProfileDraft>();
  const [speaking, setSpeaking] = useState(false);
  const [avatarGeneration, setAvatarGeneration] = useState(0);
  (window as any).cssPreferences = {
    preferences,
    updatePreferences,
    saves,
    setMedia,
    setProfileDraft,
    setSavedPictures: (pictures: { icon: IMedia | null; banner: IMedia | null }) => {
      userStore.add(
        [1, 2].map((id) => ({
          ...userStore.get(id)!,
          ...pictures,
          updatedAt: "2030-01-01T00:00:00.000Z",
        })),
      );
    },
    setSpeaking,
    remountAvatar: () => setAvatarGeneration((generation) => generation + 1),
  };
  return (
    <>
      <output data-testid="ready">{String(isLoaded && !data.isLoadingInitialData)}</output>
      <nav style={{ display: "flex", gap: 20 }}>
        {servers.map((server) => (
          <ServerMenu key={server.id} server={server}>
            <button type="button">Server {server.id} menu</button>
          </ServerMenu>
        ))}
        <UserMenu userId={2} card={false}>
          <button type="button">Peer CSS menu</button>
        </UserMenu>
        <UserMenu userId={1} card={false}>
          <button type="button">Own CSS menu</button>
        </UserMenu>
        <UserMenu userId={2}>
          <button type="button">Open peer profile</button>
        </UserMenu>
        <button type="button" onClick={() => data.selectServer(1)}>
          Select server 1
        </button>
        <output data-testid="selected-server">{data.selectedServerId}</output>
        <button type="button" onClick={() => openUserSettings("accessibility")}>
          CSS settings
        </button>
      </nav>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
        <ProfileProbe id="server-one-card" serverId={1} surface="card" media={media} draft={profileDraft} />
        <ProfileProbe
          id="server-one-call"
          serverId={1}
          surface="call"
          media={media}
          draft={profileDraft}
          speaking={speaking}
        />
        <ProfileProbe id="server-two-card" serverId={2} surface="card" />
        <ProfileProbe id="private-panel" surface="panel" media={media} draft={profileDraft} />
        <ProfileProbe id="private-full" surface="full" media={media} draft={profileDraft} />
        <ProfileProbe id="own-profile" userId={1} surface="card" media={media} draft={profileDraft} />
        <ProfileProbe id="own-preview" userId={1} surface="card" draft={profileDraft} preview />
        <div data-testid="peer-avatar" data-avatar-generation={avatarGeneration}>
          <UserAvatar key={avatarGeneration} userId={2} icon={media ?? null} speaking={speaking} />
        </div>
      </div>
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
    </>
  );
}

export function CssPreferencesFixture() {
  return (
    <PreferencesProvider>
      <ThemeProvider>
        <CssPreferencesProbe />
      </ThemeProvider>
    </PreferencesProvider>
  );
}
