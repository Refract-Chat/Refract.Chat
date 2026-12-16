import { lazy, memo, Suspense, useCallback, useState, useEffect, useRef, type ReactNode, type RefObject } from "react";
import { Activity, Users, Settings, CheckCircle, Smile, ShieldBan, Award, Gamepad2, Globe } from "lucide-react";
import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalHeader,
  GlassModalTitle,
} from "./ui/glass-modal";
import { Button } from "./ui/button";
import { useAuth } from "../contexts/AuthContext";
import { useInstanceConfig, usePendingApprovals } from "../hooks/useInstanceConfig";
import { UnreadBadge } from "./UnreadBadge";
import { api, isApiErrorResponse, type IAdminStatsResponse, type IAdminPendingUsersResponse } from "@refract-chat/sdk";
import { UserAvatar } from "./UserAvatar";
import { EmojiManager } from "./EmojiManager";
import { InstanceConfigSettings } from "./InstanceConfigSettings";
import { ActivityManager } from "./activities/ActivityManager";
// light, without the charts: shown while the dialog flies in and the dashboard downloads
import { AnalyticsSkeleton } from "./analytics/AnalyticsSkeleton";
// only fetched when its page is opened
const BadgeManager = lazy(() => import("./badges/BadgeManager").then((module) => ({ default: module.BadgeManager })));
const InstanceAnalyticsDashboard = lazy(() =>
  import("./analytics/InstanceAnalyticsDashboard").then((module) => ({ default: module.InstanceAnalyticsDashboard })),
);
import { IpBanManager } from "./IpBanManager";
import { InstanceUsersManager } from "./admin/InstanceUsersManager";
import { InstanceFederationManager } from "./admin/InstanceFederationManager";
import { needsDecision } from "../lib/federationInstances";
import type { UserOrigin } from "../lib/instanceRoles";

const dashboardLoading = <AnalyticsSkeleton />;

interface InstanceManageDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type PageType =
  | "activity"
  | "users"
  | "federation"
  | "approval"
  | "emoji"
  | "badges"
  | "activities"
  | "ipbans"
  | "config";

/** where a link between the Users and Federation pages points: accounts from one instance, or that instance */
type PageLink = { origin?: UserOrigin; instance?: string };

/**
 * Holds a heavy page back until the dialog has finished flying in: rendering
 * the charts mid-animation, under the moving glass, drops frames. It sits inside
 * the content, so each open starts it afresh.
 */
function AfterOpen({
  contentRef,
  fallback,
  children,
}: {
  contentRef: RefObject<HTMLDivElement | null>;
  fallback: ReactNode;
  children: ReactNode;
}) {
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    let live = true;
    // with no animation this settles straight away; closing part-way cancels it, and the content goes anyway
    Promise.all((contentRef.current?.getAnimations() ?? []).map((animation) => animation.finished))
      .then(() => live && setSettled(true))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [contentRef]);

  return settled ? children : fallback;
}

// memo: ChatArea re-renders with what is open and loading, and none of that concerns this dialog
export const InstanceManageDialog = memo(function InstanceManageDialog({
  open,
  onOpenChange,
}: InstanceManageDialogProps) {
  const { token, instanceRole, user: currentUser } = useAuth();
  const { activitiesSupported } = useInstanceConfig();
  const { pendingApprovalCount, updatePendingApprovalCount } = usePendingApprovals();
  const isAdmin = instanceRole === "ADMIN";
  const [currentPage, setCurrentPage] = useState<PageType>("activity");
  const [stats, setStats] = useState<IAdminStatsResponse["stats"] | null>(null);
  const [pendingUsers, setPendingUsers] = useState<IAdminPendingUsersResponse["users"]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // the users page is part-way through changing accounts; closing now would lose its outcome
  const [usersBusy, setUsersBusy] = useState(false);
  // instances waiting on an admin to let them in or accept a new key
  const [federationDecisions, setFederationDecisions] = useState(0);
  const [link, setLink] = useState<PageLink | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open && token) {
      fetchData();
    }
  }, [open, token]);

  const fetchData = async (showLoading = true) => {
    if (showLoading) setIsLoading(true);
    setError(null);
    // only for the badge, so the rest of the page doesn't wait on it or fail with it
    if (isAdmin) {
      api.admin
        .getFederation()
        .then(({ instances }) => setFederationDecisions(instances.filter(needsDecision).length))
        .catch(() => {});
    }
    try {
      // an admin's activity page is the analytics dashboard, which brings its own totals
      const [statsRes, pendingRes] = await Promise.all([
        isAdmin ? null : api.admin.getAdminStats(),
        api.admin.getPendingUsers(),
      ]);

      if (statsRes) setStats(statsRes.stats);
      setPendingUsers(pendingRes.users || []);
      updatePendingApprovalCount(pendingRes.users.length);
    } catch (err) {
      setError(
        isApiErrorResponse(err) && err.message ? err.message : "Couldn't refresh instance data. Try refreshing again.",
      );
      console.error("admin fetch error:", err);
    } finally {
      setIsLoading(false);
    }
  };

  // picking a page from the menu starts it afresh; following a link starts it at what the link names
  const goTo = (page: PageType) => {
    setLink(null);
    setCurrentPage(page);
  };
  const showUsersFrom = useCallback((domain: string) => {
    setLink({ origin: `instance:${domain}` });
    setCurrentPage("users");
  }, []);
  const openInstance = useCallback((domain: string) => {
    setLink({ instance: domain });
    setCurrentPage("federation");
  }, []);

  const decideUser = async (userGuid: string, role: "USER" | "DENIED") => {
    try {
      await api.admin.updateUserRole(userGuid, role);
      await fetchData(false);
    } catch (err) {
      console.error(`failed to ${role === "USER" ? "approve" : "deny"} user:`, err);
      setError(err instanceof Error ? err.message : `failed to ${role === "USER" ? "approve" : "deny"} user`);
    }
  };

  return (
    <GlassModal open={open} onOpenChange={(next) => !usersBusy && onOpenChange(next)}>
      <GlassModalContent
        ref={contentRef}
        className={`h-[90dvh] w-[96vw] p-0 gap-0 overflow-hidden flex flex-col md:flex-row ${
          isAdmin ? "max-w-[1480px] sm:max-w-[1480px]" : "max-w-[1000px] sm:max-w-[1000px]"
        }`}>
        {/* Sidebar Navigation */}
        <div className="shrink-0 bg-foreground/5 border-b md:border-b-0 md:border-r border-foreground/10 flex flex-col p-3 md:p-4 md:w-56">
          <GlassModalHeader className="mb-3 md:mb-6 px-2 text-left pr-8 md:pr-0">
            <GlassModalTitle className="text-xl">Instance Management</GlassModalTitle>
            <GlassModalDescription className="sr-only">
              Manage instance members, shared content and settings.
            </GlassModalDescription>
            <p className="text-foreground/50 text-xs font-medium uppercase tracking-wider mt-1">Admin Console</p>
          </GlassModalHeader>

          <nav className="flex gap-1 overflow-x-auto md:block md:space-y-1 [&>button]:shrink-0 [&>button]:w-auto md:[&>button]:w-full">
            <button
              onClick={() => goTo("activity")}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${
                currentPage === "activity"
                  ? "bg-foreground/20 text-foreground shadow-sm"
                  : "text-foreground/60 hover:text-foreground hover:bg-foreground/10"
              }`}>
              <Activity size={18} />
              <span>{isAdmin ? "Stats for nerds" : "Activity"}</span>
            </button>
            <button
              onClick={() => goTo("users")}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${
                currentPage === "users"
                  ? "bg-foreground/20 text-foreground shadow-sm"
                  : "text-foreground/60 hover:text-foreground hover:bg-foreground/10"
              }`}>
              <Users size={18} />
              <span>Users</span>
            </button>
            {isAdmin && (
              <button
                onClick={() => goTo("federation")}
                className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 relative ${
                  currentPage === "federation"
                    ? "bg-foreground/20 text-foreground shadow-sm"
                    : "text-foreground/60 hover:text-foreground hover:bg-foreground/10"
                }`}>
                <Globe size={18} />
                <span>Federation</span>
                <span className="ml-auto">
                  <UnreadBadge
                    count={federationDecisions}
                    label={`${federationDecisions} ${federationDecisions === 1 ? "instance" : "instances"} waiting on you`}
                  />
                </span>
              </button>
            )}
            <button
              onClick={() => goTo("approval")}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 relative ${
                currentPage === "approval"
                  ? "bg-foreground/20 text-foreground shadow-sm"
                  : "text-foreground/60 hover:text-foreground hover:bg-foreground/10"
              }`}>
              <CheckCircle size={18} />
              <span>Approval</span>
              <span className="ml-auto">
                <UnreadBadge count={pendingApprovalCount} label={`${pendingApprovalCount} pending account approvals`} />
              </span>
            </button>
            <button
              onClick={() => goTo("emoji")}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${
                currentPage === "emoji"
                  ? "bg-foreground/20 text-foreground shadow-sm"
                  : "text-foreground/60 hover:text-foreground hover:bg-foreground/10"
              }`}>
              <Smile size={18} />
              <span>Emoji</span>
            </button>
            {isAdmin && (
              <button
                onClick={() => goTo("badges")}
                className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${
                  currentPage === "badges"
                    ? "bg-foreground/20 text-foreground shadow-sm"
                    : "text-foreground/60 hover:text-foreground hover:bg-foreground/10"
                }`}>
                <Award size={18} />
                <span>Badges</span>
              </button>
            )}
            {isAdmin && activitiesSupported && (
              <button
                onClick={() => goTo("activities")}
                className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${
                  currentPage === "activities"
                    ? "bg-foreground/20 text-foreground shadow-sm"
                    : "text-foreground/60 hover:text-foreground hover:bg-foreground/10"
                }`}>
                <Gamepad2 size={18} />
                <span>Activities</span>
              </button>
            )}
            {isAdmin && (
              <button
                onClick={() => goTo("ipbans")}
                className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${
                  currentPage === "ipbans"
                    ? "bg-foreground/20 text-foreground shadow-sm"
                    : "text-foreground/60 hover:text-foreground hover:bg-foreground/10"
                }`}>
                <ShieldBan size={18} />
                <span>IP Bans</span>
              </button>
            )}
            <button
              onClick={() => goTo("config")}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${
                currentPage === "config"
                  ? "bg-foreground/20 text-foreground shadow-sm"
                  : "text-foreground/60 hover:text-foreground hover:bg-foreground/10"
              }`}>
              <Settings size={18} />
              <span>Config</span>
            </button>
          </nav>

          <div className="hidden md:block mt-auto pt-4 border-t border-foreground/10">
            <div className="text-xs text-foreground/30 px-3">Admin Tools</div>
          </div>
        </div>

        {/* Content Area */}
        <div className="flex-1 min-w-0 min-h-0 overflow-y-auto p-4 md:p-6 custom-scrollbar">
          <div
            className={
              isAdmin && currentPage === "activity"
                ? "mx-auto max-w-6xl"
                : currentPage === "users" || currentPage === "federation" || currentPage === "config"
                  ? "mx-auto max-w-4xl"
                  : "max-w-2xl mx-auto"
            }>
            {currentPage === "activity" && isAdmin ? (
              <AfterOpen contentRef={contentRef} fallback={dashboardLoading}>
                <Suspense fallback={dashboardLoading}>
                  <InstanceAnalyticsDashboard />
                </Suspense>
              </AfterOpen>
            ) : currentPage === "activity" ? (
              <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
                <h2 className="text-2xl font-bold text-foreground">Activity</h2>
                {isLoading ? (
                  <div className="flex flex-col items-center gap-3 py-12">
                    <div className="relative w-8 h-8">
                      <div className="absolute inset-0 border-2 border-white/[0.08] rounded-full" />
                      <div
                        className="absolute inset-0 border-2 border-transparent border-t-[var(--primary)] rounded-full animate-spin"
                        style={{ filter: "drop-shadow(0 0 4px var(--primary))" }}
                      />
                    </div>
                    <p className="text-foreground/40 text-sm tracking-wide">loading...</p>
                  </div>
                ) : error ? (
                  <div className="flex items-center justify-center py-12 text-red-400">
                    <p>{error}</p>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                      <div className="bg-foreground/5 border border-foreground/10 rounded-lg p-6">
                        <h3 className="text-sm font-semibold text-foreground/60 mb-2">Total Users</h3>
                        <p className="text-4xl font-bold text-foreground">{stats?.totalUsers || 0}</p>
                        <p className="text-xs text-foreground/50 mt-2">all registered users</p>
                      </div>
                      <div className="bg-foreground/5 border border-foreground/10 rounded-lg p-6">
                        <h3 className="text-sm font-semibold text-foreground/60 mb-2">Total Servers</h3>
                        <p className="text-4xl font-bold text-foreground">{stats?.totalServers || 0}</p>
                        <p className="text-xs text-foreground/50 mt-2">active servers</p>
                      </div>
                      <div className="bg-foreground/5 border border-foreground/10 rounded-lg p-6">
                        <h3 className="text-sm font-semibold text-foreground/60 mb-2">Total Channels</h3>
                        <p className="text-4xl font-bold text-foreground">{stats?.totalChannels || 0}</p>
                        <p className="text-xs text-foreground/50 mt-2">across all servers</p>
                      </div>
                      <div className="bg-foreground/5 border border-foreground/10 rounded-lg p-6">
                        <h3 className="text-sm font-semibold text-foreground/60 mb-2">Pending Approvals</h3>
                        <p className="text-4xl font-bold text-foreground">{pendingApprovalCount}</p>
                        <p className="text-xs text-foreground/50 mt-2">awaiting review</p>
                      </div>
                    </div>
                  </>
                )}
              </div>
            ) : currentPage === "federation" && isAdmin ? (
              <InstanceFederationManager
                focusDomain={link?.instance}
                onShowUsers={showUsersFrom}
                onDecisionCountChange={setFederationDecisions}
              />
            ) : currentPage === "approval" ? (
              <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
                <h2 className="text-2xl font-bold text-foreground">User Approvals</h2>

                {isLoading ? (
                  <div className="flex flex-col items-center gap-3 py-12">
                    <div className="relative w-8 h-8">
                      <div className="absolute inset-0 border-2 border-white/[0.08] rounded-full" />
                      <div
                        className="absolute inset-0 border-2 border-transparent border-t-[var(--primary)] rounded-full animate-spin"
                        style={{ filter: "drop-shadow(0 0 4px var(--primary))" }}
                      />
                    </div>
                    <p className="text-foreground/40 text-sm tracking-wide">loading pending users...</p>
                  </div>
                ) : error ? (
                  <div className="flex items-center justify-center py-12 text-red-400">
                    <p>{error}</p>
                  </div>
                ) : pendingUsers.length === 0 ? (
                  <div className="bg-foreground/5 border border-foreground/10 rounded-lg p-12 text-center">
                    <p className="text-foreground/60">no pending approvals</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {pendingUsers.map((user) => (
                      <div key={user.id} className="bg-foreground/5 border border-foreground/10 rounded-lg p-4">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-3">
                            <UserAvatar userId={user.id} size="md" />
                            <div>
                              <p className="text-foreground font-semibold">{user.username}</p>
                              <p className="text-foreground/50 text-xs">
                                joined {new Date(user.createdAt).toLocaleDateString()}
                              </p>
                            </div>
                          </div>
                          <div className="flex gap-2">
                            <Button
                              onClick={() => decideUser(user.guid, "USER")}
                              variant="default"
                              size="sm"
                              className="bg-green-600 hover:bg-green-700 text-foreground">
                              approve
                            </Button>
                            <Button
                              onClick={() => decideUser(user.guid, "DENIED")}
                              variant="outline"
                              size="sm"
                              className="hover:bg-red-900/30 border-red-600/50 text-red-400 hover:text-red-300">
                              deny
                            </Button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : currentPage === "emoji" ? (
              <EmojiManager />
            ) : currentPage === "badges" && isAdmin ? (
              <div className="space-y-6">
                <h2 className="text-2xl font-bold text-foreground">Badges</h2>
                <Suspense fallback={<p className="text-sm text-foreground/50">Loading badges…</p>}>
                  <BadgeManager scope={{ kind: "instance" }} />
                </Suspense>
              </div>
            ) : currentPage === "activities" && isAdmin && activitiesSupported ? (
              <ActivityManager />
            ) : currentPage === "ipbans" && isAdmin ? (
              <IpBanManager />
            ) : currentPage === "config" ? (
              <InstanceConfigSettings />
            ) : (
              <InstanceUsersManager
                isAdmin={isAdmin}
                currentUserId={currentUser?.id}
                onUsersChanged={() => fetchData(false)}
                onBusyChange={setUsersBusy}
                initialOrigin={link?.origin}
                onOpenInstance={isAdmin ? openInstance : undefined}
              />
            )}
          </div>
        </div>
      </GlassModalContent>
    </GlassModal>
  );
});
