import { AudioVideoSettings } from "./settings/AudioVideoSettings";
import { NotificationsSettings } from "./settings/NotificationsSettings";
import { AccountSettings } from "./settings/AccountSettings";
import { AccessibilitySettings } from "./settings/AccessibilitySettings";
import { GlassModal, GlassModalContent, GlassModalHeader, GlassModalTitle } from "./ui/glass-modal";
import { cn } from "./ui/utils";
import { OptionTab, OptionTabList } from "./ui/option-tabs";
import { EmojiPackSettings } from "./EmojiPackSettings";
import { BeamSettings } from "./beam/BeamSettings";
import { User, UserPen, Bell, Volume2, Palette, Accessibility, Keyboard, Monitor, Info } from "lucide-react";
import { useState, useRef, useEffect, useId } from "react";

import { useAuth } from "../contexts/AuthContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { usePushDevices } from "../hooks/usePushDevices";
import { electronAPI } from "../lib/electron";

import { ProfileSettings } from "./settings/ProfileSettings";
import { SessionsSettings } from "./settings/SessionsSettings";
import { BlockedUsersSettings } from "./settings/BlockedUsersSettings";
import { DesktopAppSettings } from "./settings/DesktopAppSettings";
import { NsfwChannelSettings } from "./settings/NsfwChannelSettings";
import { ColorCssSettings } from "./settings/ColorCssSettings";
import { ColorThemeSettings } from "./settings/ColorThemeSettings";
import { TurboSettings } from "./settings/TurboSettings";
import { SpellcheckSettings } from "./settings/SpellcheckSettings";
import { QuickReactionSettings } from "./settings/QuickReactionSettings";
import { HotkeySettings } from "./settings/HotkeySettings";
import { PushNotificationSettings } from "./settings/PushNotificationSettings";
import { AboutSettings } from "./settings/AboutSettings";
import { VaultSettings } from "./settings/VaultSettings";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const TABS = [
  { id: "account", label: "Account", icon: User },
  { id: "profile", label: "Profile", icon: UserPen },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "audio", label: "Audio and Video", icon: Volume2 },
  { id: "typing", label: "Typing & Input", icon: Keyboard },
  { id: "accessibility", label: "Accessibility", icon: Accessibility },
  { id: "desktop", label: "Desktop App", icon: Monitor },
  { id: "about", label: "About", icon: Info },
] as const;

// Keep existing entry points working after their panels move into a parent section.
export type SettingsTab =
  | (typeof TABS)[number]["id"]
  | "video"
  | "sessions"
  | "vault"
  | "blocked"
  | "mobile"
  | "hotkeys";
const sectionForTab = (tab: SettingsTab) =>
  tab === "sessions" || tab === "vault" || tab === "blocked"
    ? "account"
    : tab === "mobile"
      ? "notifications"
      : tab === "video"
        ? "audio"
        : tab === "hotkeys"
          ? "typing"
          : tab;

type SubTab = { id: SettingsTab; label: string };

const ACCOUNT_TABS: readonly SubTab[] = [
  { id: "account", label: "Overview" },
  { id: "sessions", label: "Sessions" },
  { id: "vault", label: "Vault" },
  { id: "blocked", label: "Blocked Users" },
];

const NOTIFICATION_TABS: readonly SubTab[] = [
  { id: "notifications", label: "Preferences" },
  { id: "mobile", label: "Mobile" },
];

const AUDIO_VIDEO_TABS: readonly SubTab[] = [
  { id: "audio", label: "Audio" },
  { id: "video", label: "Video" },
];

// Hotkeys are heard from anywhere on the computer, which only the desktop app can do;
// a browser has the typing settings alone, and so no tabs to choose between
const TYPING_TABS: readonly SubTab[] = [
  { id: "typing", label: "Typing" },
  { id: "hotkeys", label: "Hotkeys" },
];

// the desktop app's own settings (window, updates, hotkeys) are offered only inside it, never in a browser
const tabAvailable = (tab: SettingsTab) =>
  tab === "hotkeys"
    ? electronAPI.isElectron()
    : tab !== "desktop" ||
      electronAPI.hasCloseToTray() ||
      electronAPI.hasDisableGpuCompositing() ||
      electronAPI.hasLaunchAtLogin() ||
      electronAPI.hasAppUpdates();

// the branch and commit this build came from, under its version (vite.config.js)

const buildRef = [import.meta.env.BUILD_GIT_BRANCH, import.meta.env.BUILD_GIT_COMMIT].filter(Boolean).join(" · ");

let showUserSettings: ((tab?: SettingsTab) => void) | null = null;

/**
 * Open these settings from anywhere, at a tab: the profile card's edit button
 * opens the Profile tab. The dialog is mounted once, in ChatArea.
 */
export function openUserSettings(tab?: SettingsTab) {
  showUserSettings?.(tab);
}

export function SettingsDialog({ open, onOpenChange }: SettingsDialogProps) {
  const { logout } = useAuth();
  const { preferences } = usePreferences();
  const [activeTab, setActiveTab] = useState<SettingsTab>("account");
  const tabId = useId();
  const activeSection = sectionForTab(activeTab);
  const subTabs =
    activeSection === "account"
      ? ACCOUNT_TABS
      : activeSection === "notifications"
        ? NOTIFICATION_TABS
        : activeSection === "audio"
          ? AUDIO_VIDEO_TABS
          : activeSection === "typing" && tabAvailable("hotkeys")
            ? TYPING_TABS
            : null;
  // loaded for either Notifications tab, so Mobile shows how many phones there are from Preferences too
  const { devices: phones, reload: reloadPhones } = usePushDevices(open && activeSection === "notifications");
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    contentRef.current?.scrollTo({ top: 0 });
  }, [open, activeTab]);
  const wasOpen = useRef(open);
  const cityAtOpen = useRef(preferences.beamLocation?.id ?? null);
  useEffect(() => {
    if (!wasOpen.current && open) cityAtOpen.current = preferences.beamLocation?.id ?? null;
    if (wasOpen.current && !open) {
      if (cityAtOpen.current !== (preferences.beamLocation?.id ?? null)) {
        window.dispatchEvent(new Event("beam-city-changed"));
      }
      window.dispatchEvent(new Event("beam-weather-refresh"));
    }
    wasOpen.current = open;
  }, [open, preferences.beamLocation?.id]);

  useEffect(() => {
    showUserSettings = (tab) => {
      if (tab && tabAvailable(tab)) setActiveTab(tab);
      onOpenChange(true);
    };
    return () => {
      showUserSettings = null;
    };
  }, [onOpenChange]);

  return (
    <GlassModal open={open} onOpenChange={onOpenChange}>
      <GlassModalContent className="settings-dialog max-w-4xl h-[80vh] p-0 gap-0 overflow-hidden flex sm:max-w-[1000px]">
        {/* Sidebar */}
        <div className="settings-sidebar w-64 bg-foreground/5 border-r border-foreground/10 flex flex-col p-4">
          <GlassModalHeader className="mb-4 px-2 shrink-0">
            <GlassModalTitle className="text-xl">Settings</GlassModalTitle>
          </GlassModalHeader>

          {/* the sections scroll on a short window; the title and the footer below them stay put.
              The padding keeps a hovered first or last section clear of the scroll edges. */}
          <nav
            className="space-y-1 min-h-0 flex-1 overflow-y-auto py-2 custom-scrollbar"
            aria-label="Settings sections">
            {TABS.filter((tab) => tabAvailable(tab.id)).map((tab) => (
              <button
                type="button"
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                aria-current={activeSection === tab.id ? "page" : undefined}
                className={cn(
                  "w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200",
                  activeSection === tab.id
                    ? "bg-foreground/20 text-foreground shadow-sm"
                    : "text-foreground/60 hover:text-foreground hover:bg-foreground/10",
                )}>
                <tab.icon size={18} />
                {tab.label}
              </button>
            ))}
          </nav>

          <div className="settings-sidebar-footer mt-2 shrink-0">
            <button
              onClick={() => {
                logout();
                onOpenChange(false);
              }}
              className="w-full bg-red-600 text-foreground hover:bg-red-700 px-3 py-2 rounded-md font-medium text-sm transition-colors mb-4 text-center">
              Log Out
            </button>
            <div className="pt-4 border-t border-foreground/10 px-3 text-xs text-foreground/30 select-text">
              <div>Version {import.meta.env.BUILD_VERSION ?? "1.0.0"}</div>
              {buildRef && <div className="font-mono truncate">{buildRef}</div>}
            </div>
          </div>
        </div>

        {/* Content Area */}
        <div ref={contentRef} className="settings-content flex-1 min-w-0 overflow-y-auto p-8 custom-scrollbar">
          <div className={cn("mx-auto", activeTab === "profile" ? "max-w-4xl" : "max-w-2xl")}>
            <h2 className="text-2xl font-bold text-foreground mb-6">
              {TABS.find((t) => t.id === activeSection)?.label}
            </h2>

            {subTabs && (
              <OptionTabList
                className="mb-6"
                aria-label={
                  activeSection === "account"
                    ? "Account settings"
                    : activeSection === "audio"
                      ? "Audio and video settings"
                      : activeSection === "typing"
                        ? "Typing and input settings"
                        : "Notification settings"
                }>
                {subTabs.map((tab) => (
                  <OptionTab
                    key={tab.id}
                    id={`${tabId}-tab-${tab.id}`}
                    aria-controls={`${tabId}-panel-${tab.id}`}
                    onClick={() => setActiveTab(tab.id)}
                    selected={activeTab === tab.id}>
                    {tab.label}
                    {tab.id === "mobile" && !!phones?.length && (
                      <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-foreground/15 px-1.5 text-[11px] font-semibold leading-none text-foreground tabular-nums">
                        {phones.length}
                      </span>
                    )}
                  </OptionTab>
                ))}
              </OptionTabList>
            )}
            <div
              role={subTabs ? "tabpanel" : undefined}
              id={subTabs ? `${tabId}-panel-${activeTab}` : undefined}
              aria-labelledby={subTabs ? `${tabId}-tab-${activeTab}` : undefined}>
              {activeSection === "audio" && <AudioVideoSettings tab={activeTab === "video" ? "video" : "audio"} />}
              {activeTab === "typing" && (
                <div className="space-y-8">
                  <SpellcheckSettings />
                  <QuickReactionSettings />
                  <EmojiPackSettings />
                </div>
              )}
              {activeTab === "hotkeys" && tabAvailable("hotkeys") && <HotkeySettings />}
              {activeSection === "appearance" && (
                <>
                  <ColorThemeSettings />
                  <NsfwChannelSettings />
                  <BeamSettings />
                  <ColorCssSettings />
                  <TurboSettings />
                </>
              )}
              {activeTab === "account" && <AccountSettings onEditProfile={() => setActiveTab("profile")} />}
              {activeTab === "sessions" && <SessionsSettings />}
              {activeTab === "profile" && <ProfileSettings />}
              {activeTab === "notifications" && <NotificationsSettings />}
              {activeTab === "mobile" && (
                <PushNotificationSettings devices={phones} onChanged={() => void reloadPhones()} />
              )}
              {activeTab === "vault" && <VaultSettings />}
              {activeTab === "blocked" && <BlockedUsersSettings />}
              {activeTab === "accessibility" && <AccessibilitySettings />}
              {activeTab === "desktop" && tabAvailable("desktop") && <DesktopAppSettings />}
              {activeTab === "about" && <AboutSettings />}
            </div>
          </div>
        </div>
      </GlassModalContent>
    </GlassModal>
  );
}
