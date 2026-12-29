import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, View, useWindowDimensions } from "react-native";
import * as Clipboard from "expo-clipboard";

import {
  api,
  MAX_PEER_NOTE_LENGTH,
  MAX_NOTICE_LENGTH,
  SocketEventType,
  USER_STATUSES,
  UserActiveStatusLabels,
  toApiErrorResponse,
  type IServerRole,
  type IUserPeerSetting,
  type IUserProfile,
  type IUserSimple,
  type IUserFull,
} from "@refract-chat/sdk";

import { useCall } from "../contexts/CallContext";
import { useSoundboard } from "../contexts/SoundboardContext";
import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { useSocket } from "../contexts/SocketContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import type { UserProfileTarget } from "../contexts/UserProfileContext";
import { useCacheOwner } from "../hooks/useCacheOwner";
import { jsonCache } from "../lib/diskCache";
import { relationshipWith, userActionPermissions, type UserRelationships } from "../lib/userActions";
import { navigationRef } from "../navigation/ref";
import { radius } from "../theme";
import { Avatar, TurboBadge } from "./Avatar";
import { BotBadge } from "./BotBadge";
import { Button } from "./Button";
import { MediaImage } from "./MediaImage";
import { Icon, type IconName } from "./Icon";
import { Sheet, SheetItem, SheetScrollView } from "./Sheet";
import { CustomStatus } from "./StatusEmoji";
import { Text } from "./Text";
import { TextField } from "./TextField";
import { UserPressable } from "./UserPressable";

type Mode = "profile" | "actions" | "status" | "nickname" | "note" | "invite" | "roles" | "timeout" | "ban" | "confirm";
const TIMEOUTS = [
  { label: "1 minute", seconds: 60 },
  { label: "5 minutes", seconds: 300 },
  { label: "1 hour", seconds: 3600 },
  { label: "1 day", seconds: 86400 },
  { label: "1 week", seconds: 604800 },
];

interface Details {
  relationships: UserRelationships;
  peer: IUserPeerSetting | null;
}

function hasPresence(user: IUserSimple | null | undefined): user is IUserFull {
  return !!user && "activeStatus" in user;
}

export function UserProfileSheet({
  target,
  initialMode,
  visible,
  onClose,
  onDismiss,
}: {
  target: UserProfileTarget;
  initialMode: "profile" | "actions";
  visible: boolean;
  onClose: (afterClose?: () => void) => void;
  onDismiss: () => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { height } = useWindowDimensions();
  const { user: me } = useSession();
  const { socket } = useSocket();
  const {
    findUser,
    displayName,
    servers,
    privateChannels,
    can,
    findChannel,
    refresh,
    selectServer,
    createPrivateChannel,
    sendFriendRequest,
    acceptFriendRequest,
    rejectFriendRequest,
    cancelFriendRequest,
    loadFriends,
  } = useData();
  const call = useCall();
  const soundboard = useSoundboard();
  const { userId, serverId = null, channelId } = target;
  const [mode, setMode] = useState<Mode>(initialMode);
  const [profileExpanded, setProfileExpanded] = useState(false);
  const [profile, setProfile] = useState<IUserProfile | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [details, setDetails] = useState<Details | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const alive = useRef(true);
  const profileRequest = useRef(0);
  const detailsRequest = useRef(0);
  const [draft, setDraft] = useState("");
  const [duration, setDuration] = useState(300);
  const [roles, setRoles] = useState<IServerRole[] | null>(null);
  const [inviteIds, setInviteIds] = useState<number[] | null>(null);
  const [confirmation, setConfirmation] = useState<{
    label: string;
    description: string;
    action: () => Promise<unknown>;
    close?: boolean;
  } | null>(null);

  const person = profile?.user ?? findUser(userId, serverId) ?? target.user;
  // how the API names them
  const userGuid = person.guid;
  const cacheOwner = useCacheOwner();
  // profiles as last seen, shown until the instance answers (lib/diskCache)
  const profiles = useMemo(() => (cacheOwner ? jsonCache<IUserProfile>("profiles", cacheOwner) : null), [cacheOwner]);
  const presence = findUser(userId, serverId) ?? (hasPresence(person) ? person : null);
  const name = displayName(userId, serverId, person);
  const self = me?.id === userId;
  const bot = !!person?.isBot;
  const server = servers.find((entry) => entry.id === serverId);
  const membership = server?.members?.find((entry) => entry.userId === userId);
  const permission = userActionPermissions(server, me, userId);
  const relationship = details ? relationshipWith(details.relationships, userId) : null;
  // a conversation you already have opens whatever, and says if you can't send in it
  const hasConversation = privateChannels.some(
    (channel) => channel.members?.length === 2 && channel.members.some((member) => member.userId === userId),
  );
  const canOpenConversation = !!(relationship?.friend || profile?.canMessage || hasConversation);
  const peer = details?.peer;
  const inCall = !!channelId && call.channelId === channelId;
  const canDisconnect =
    permission.disconnect && !!channelId && (permission.admin || can("move_members", findChannel(channelId)));
  const timedOut = !!membership?.timeoutUntil && new Date(membership.timeoutUntil).getTime() > Date.now();
  const status = presence?.activeStatus;
  const hasProfileDetails = !!(
    person?.createdAt ||
    person?.turbo ||
    profile?.bio ||
    presence?.statusMessage ||
    membership?.roles.length ||
    profile?.badges.length ||
    profile?.mutualServers.length ||
    profile?.mutualFriends.length ||
    peer?.note
  );

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const loadProfile = useCallback(async () => {
    const request = ++profileRequest.current;
    try {
      const response = await api.user.getProfile(userGuid);
      if (!alive.current || request !== profileRequest.current) return;
      setProfile(response.profile);
      setProfileError(null);
      profiles?.set(userGuid, response.profile);
    } catch (caught) {
      if (alive.current && request === profileRequest.current) {
        setProfileError(toApiErrorResponse(caught).message || "Couldn't load this profile.");
      }
    }
  }, [userGuid, profiles]);

  const loadDetails = useCallback(async () => {
    if (self) return;
    const request = ++detailsRequest.current;
    try {
      const [friends, incoming, outgoing, blocked, settings] = await Promise.all([
        api.friends.getFriends(),
        api.friends.getIncomingFriendRequests(),
        api.friends.getOutgoingFriendRequests(),
        api.friends.getBlockedUsers(),
        api.peer.getPeerSettings(),
      ]);
      if (!alive.current || request !== detailsRequest.current) return;
      setDetails({
        relationships: {
          friends: friends.friendships,
          incoming: incoming.requests,
          outgoing: outgoing.requests,
          blocked: blocked.blocked,
        },
        peer: settings.peerSettings.find((entry) => entry.peerId === userId) ?? null,
      });
      setDetailsError(null);
    } catch (caught) {
      if (alive.current && request === detailsRequest.current) {
        setDetails(null);
        setDetailsError(toApiErrorResponse(caught).message || "Couldn't load user actions.");
      }
    }
  }, [self, userId]);

  useEffect(() => {
    let current = true;
    // the profile as last seen, unless the instance has answered first
    const held = profiles?.peek(userGuid);
    if (held) setProfile((shown) => shown ?? held);
    else {
      void profiles?.get(userGuid).then((saved) => {
        if (saved && current && alive.current) setProfile((shown) => shown ?? saved);
      });
    }
    void loadProfile();
    void loadDetails();
    const changed = (payload: { userId?: number; user?: { id?: number } }) => {
      if (Number(payload?.userId ?? payload?.user?.id) === userId) void loadProfile();
    };
    const off = [
      socket.on(SocketEventType.USER_PROFILE_UPDATED, changed),
      socket.on(SocketEventType.USER_BADGES_CHANGED, changed),
      socket.on(SocketEventType.BADGE_UPDATED, () => void loadProfile()),
      ...[
        SocketEventType.FRIEND_REQUEST,
        SocketEventType.FRIEND_ACCEPT,
        SocketEventType.FRIEND_REMOVE,
        SocketEventType.USER_BLOCK_CHANGED,
        SocketEventType.PEER_SETTING_UPDATED,
      ].map((event) => socket.on(event, () => void loadDetails())),
    ];
    return () => {
      current = false;
      off.forEach((unsubscribe) => unsubscribe());
    };
  }, [socket, userId, userGuid, profiles, loadProfile, loadDetails]);

  const perform = async (
    action: () => Promise<unknown>,
    options: { reload?: boolean; close?: boolean; success?: string; stay?: boolean } = {},
  ) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (!alive.current) return;
      if (options.reload !== false) await loadDetails();
      if (!alive.current) return;
      if (options.close) onClose();
      else {
        if (!options.stay) setMode("actions");
        setNotice(options.success ?? "Saved.");
      }
    } catch (caught) {
      if (alive.current) setError(toApiErrorResponse(caught).message || "Couldn't complete this action. Try again.");
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const go = (next: Mode) => {
    setError(null);
    setNotice(null);
    setMode(next);
  };
  const confirm = (label: string, description: string, action: () => Promise<unknown>, close = false) => {
    setConfirmation({ label, description, action, close });
    go("confirm");
  };
  const updatePeer = (changes: Parameters<typeof api.peer.updatePeerSetting>[1]) =>
    perform(() => api.peer.updatePeerSetting(userId, changes));
  const openConversation = (startCall: boolean) =>
    perform(
      async () => {
        const channelId = await createPrivateChannel([userGuid]);
        if (!alive.current) return;
        onClose(() => {
          if (startCall) call.startCall(channelId);
          else if (navigationRef.isReady()) {
            navigationRef.navigate("Channel", { channelId, serverId: null });
          }
        });
      },
      { reload: false },
    );
  const action = (label: string, icon: IconName, onPress: () => void, danger = false, disabled = false) => (
    <SheetItem
      key={label}
      label={label}
      icon={<Icon name={icon} color={danger ? colors.danger : colors.muted} />}
      onPress={onPress}
      danger={danger}
      disabled={busy || disabled}
    />
  );
  const changeNickname = () => {
    setDraft(membership?.nickname ?? "");
    go("nickname");
  };
  const serverAction = async (operation: () => Promise<unknown>) => {
    await operation();
    await refresh();
  };
  const changeBlock = async (blocked: boolean) => {
    if (blocked) await api.friends.blockUser(userGuid);
    else await api.friends.unblockUser(userGuid);
    // Private channels carry messagingRefusal; update the composer immediately.
    await refresh();
  };

  const renderActions = () => (
    <>
      {action("View profile", "user", () => go("profile"))}
      {self
        ? action("Edit profile", "pencil", () =>
            onClose(() => {
              if (navigationRef.isReady()) navigationRef.navigate("ProfileSettings");
            }),
          )
        : action(
            soundboard.isPeerMuted(userId) ? "Unmute soundboard" : "Mute soundboard",
            soundboard.isPeerMuted(userId) ? "volume-2" : "volume-x",
            () =>
              void perform(() => soundboard.setPeerMuted(userId, !soundboard.isPeerMuted(userId)), {
                reload: false,
                success: soundboard.isPeerMuted(userId)
                  ? "Soundboard unmuted."
                  : "Soundboard muted. Entrance sounds will still play.",
              }),
          )}
      {!self && !details && !detailsError ? <ActivityIndicator color={colors.accent} style={styles.loading} /> : null}
      {detailsError ? (
        <>
          <Text style={styles.error}>{detailsError}</Text>
          {action("Retry user actions", "refresh-cw", () => void loadDetails())}
        </>
      ) : null}
      {!self && relationship && person ? (
        <>
          {!bot && !relationship.blocked && canOpenConversation ? (
            <>
              {action("Message", "message-circle", () => void openConversation(false))}
              {action("Call", "phone", () => void openConversation(true))}
            </>
          ) : null}
          {relationship.friend && !relationship.blocked && !bot
            ? action("Invite to server", "send", () => {
                setInviteIds(null);
                go("invite");
                void perform(
                  async () => {
                    const response = await api.server.getInvitableServers(userGuid);
                    if (alive.current) {
                      setInviteIds(
                        response.serverIds.filter(
                          (id) => !response.bannedServerIds.includes(id) && !response.pendingServerIds.includes(id),
                        ),
                      );
                    }
                  },
                  { reload: false, stay: true, success: "" },
                );
              })
            : null}
          {action(
            peer?.isMuted ? "Unmute notifications" : "Mute notifications",
            peer?.isMuted ? "bell" : "bell-off",
            () => void updatePeer({ isMuted: !peer?.isMuted }),
          )}
          {action("Set visible status", "eye", () => go("status"))}
          {action("Private note", "pencil", () => {
            setDraft(peer?.note ?? "");
            go("note");
          })}
          {!bot && !relationship.friend && !relationship.blocked ? (
            relationship.incoming ? (
              <>
                {action(
                  "Accept friend request",
                  "user-check",
                  () => void perform(() => acceptFriendRequest(relationship.incoming!.id)),
                )}
                {action(
                  "Decline friend request",
                  "user-x",
                  () => void perform(() => rejectFriendRequest(relationship.incoming!.id)),
                )}
              </>
            ) : relationship.outgoing ? (
              action(
                "Cancel friend request",
                "x",
                () => void perform(() => cancelFriendRequest(relationship.outgoing!.id)),
              )
            ) : (
              action(
                "Add friend",
                "user-plus",
                () => void perform(() => sendFriendRequest(userGuid), { success: "Friend request sent." }),
              )
            )
          ) : null}
          {relationship.friend
            ? action(
                "Remove friend",
                "user-minus",
                () =>
                  confirm("Remove friend", `Remove ${name} from your friends?`, async () => {
                    await api.friends.removeFriendship(relationship.friend!.id);
                    await loadFriends();
                  }),
                true,
              )
            : null}
          {relationship.blocked
            ? action("Unblock", "shield-off", () => void perform(() => changeBlock(false)))
            : action(
                "Block",
                "ban",
                () =>
                  confirm("Block", `Block ${name}? They won't be able to message or call you.`, () =>
                    changeBlock(true),
                  ),
                true,
              )}
        </>
      ) : null}
      {self && inCall ? (
        <>
          {action(
            call.micEnabled ? "Mute microphone" : "Unmute microphone",
            call.micEnabled ? "mic-off" : "mic",
            () => void perform(call.toggleMic, { reload: false }),
          )}
          {action(
            call.deafened ? "Undeafen" : "Deafen",
            call.deafened ? "headphones" : "headphone-off",
            () => void perform(call.toggleDeafen, { reload: false }),
          )}
          {action(
            "Disconnect",
            "phone-off",
            () => {
              call.leave();
              onClose();
            },
            true,
          )}
        </>
      ) : null}
      {permission.nickname ? action("Change nickname", "pencil", changeNickname) : null}
      {permission.roles
        ? action("Roles", "shield", () => {
            setRoles(null);
            go("roles");
            void perform(
              async () => {
                const response = await api.role.listServerRoles(serverId!);
                if (alive.current) setRoles(response.roles.sort((a, b) => a.position - b.position));
              },
              { reload: false, stay: true, success: "" },
            );
          })
        : null}
      {permission.timeout
        ? timedOut
          ? action(
              "Remove timeout",
              "clock",
              () =>
                void perform(() => serverAction(() => api.moderation.removeTimeout(serverId!, userGuid)), {
                  reload: false,
                }),
            )
          : action(
              "Timeout",
              "clock",
              () => {
                setDuration(300);
                setDraft("");
                go("timeout");
              },
              true,
            )
        : null}
      {canDisconnect
        ? action(
            "Disconnect from voice",
            "phone-off",
            () =>
              confirm("Disconnect", `Disconnect ${name} from this call? They can rejoin.`, () =>
                api.moderation.disconnectFromVoice(channelId!, userGuid),
              ),
            true,
          )
        : null}
      {permission.kick
        ? action(
            "Kick from server",
            "user-minus",
            () =>
              confirm(
                "Kick from server",
                `Remove ${name} from ${server!.name}? They can rejoin with an invitation.`,
                () => serverAction(() => api.server.kickMember(serverId!, userGuid)),
                true,
              ),
            true,
          )
        : null}
      {permission.ban
        ? action(
            "Ban from server",
            "gavel",
            () => {
              setDuration(0);
              setDraft("");
              go("ban");
            },
            true,
          )
        : null}
      {person
        ? action(
            "Copy username",
            "copy",
            () =>
              void perform(() => Clipboard.setStringAsync(person.username), {
                reload: false,
                success: "Username copied.",
              }),
          )
        : null}
      {action(
        "Copy user ID",
        "copy",
        () =>
          void perform(() => Clipboard.setStringAsync(String(userId)), { reload: false, success: "User ID copied." }),
      )}
    </>
  );

  const renderProfile = () => {
    // a video banner's still frame stands in for it
    const banner = person?.banner?.posterUrl ? { url: person.banner.posterUrl } : person?.banner;
    return (
      <View style={styles.profile}>
        {banner ? (
          <MediaImage
            media={banner}
            contentFit="cover"
            style={[styles.banner, { height: Math.min(64, height * 0.1) }]}
          />
        ) : null}
        <View style={styles.identity}>
          <Avatar
            name={name}
            media={person?.icon}
            shape={person?.avatarShape}
            turbo={person?.turbo}
            status={status}
            mobilePlatform={presence?.mobilePlatform}
            size={56}
            surface={colors.overlay}
          />
          <View style={styles.identityText}>
            <Text style={styles.name} numberOfLines={profileExpanded ? undefined : 2}>
              {name}
            </Text>
            {person ? (
              <Text selectable style={styles.secondary} numberOfLines={profileExpanded ? undefined : 1}>
                @{person.username}
              </Text>
            ) : null}
            {bot ? <BotBadge /> : null}
            {profile?.pronouns ? <Text style={styles.secondary}>{profile.pronouns}</Text> : null}
          </View>
        </View>
        {status === "online" && presence?.mobilePlatform ? <Text style={styles.secondary}>Online - Mobile</Text> : null}
        {status !== "offline" && presence && (presence.statusEmoji || presence.statusMessage) ? (
          <Text style={styles.body} numberOfLines={profileExpanded ? undefined : 2}>
            <CustomStatus emoji={presence.statusEmoji} message={presence.statusMessage} size={20} />
          </Text>
        ) : status && !(status === "online" && presence?.mobilePlatform) ? (
          <Text style={styles.secondary}>{UserActiveStatusLabels[status]}</Text>
        ) : null}
        {profileError ? (
          <>
            <Text style={styles.error}>{profileError}</Text>
            <Button title="Retry profile" variant="secondary" onPress={() => void loadProfile()} />
          </>
        ) : !profile ? (
          <ActivityIndicator color={colors.accent} style={styles.loading} />
        ) : null}
        {profile?.bio ? (
          <View style={styles.section}>
            <Text style={styles.label}>About me</Text>
            <Text selectable style={styles.body} numberOfLines={profileExpanded ? undefined : 3}>
              {profile.bio}
            </Text>
          </View>
        ) : null}
        {hasProfileDetails ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: profileExpanded }}
            onPress={() => setProfileExpanded((expanded) => !expanded)}
            style={styles.detailsToggle}>
            <Text style={styles.detailsLabel}>{profileExpanded ? "Hide profile details" : "More profile details"}</Text>
            <Icon name={profileExpanded ? "chevron-down" : "chevron-right"} color={colors.muted} size={18} />
          </Pressable>
        ) : null}
        {profileExpanded && person?.createdAt ? (
          <View style={styles.section}>
            <Text style={styles.label}>Member since</Text>
            <Text style={styles.body}>{new Date(person.createdAt).toLocaleDateString()}</Text>
          </View>
        ) : null}
        {profileExpanded && (membership?.roles.length ?? 0) > 0 ? (
          <View style={styles.section}>
            <Text style={styles.label}>Roles in {server?.name}</Text>
            <View style={styles.chips}>
              {membership!.roles.map((role) => (
                <View key={role.id} style={styles.chip}>
                  <View style={[styles.dot, { backgroundColor: role.color || colors.accent }]} />
                  <Text style={[styles.secondary, styles.wrappingText]}>{role.name}</Text>
                </View>
              ))}
            </View>
          </View>
        ) : null}
        {profileExpanded && (person?.turbo || profile?.badges.length) ? (
          <View style={styles.section}>
            <Text style={styles.label}>Badges</Text>
            {person?.turbo ? (
              <View style={styles.badge}>
                <TurboBadge size={28} overlay={false} />
                <View style={styles.identityText}>
                  <Text style={styles.body}>Turbo Pro Max</Text>
                </View>
              </View>
            ) : null}
            {profile?.badges.map((badge) => (
              <View key={badge.badgeId} style={styles.badge}>
                <Avatar
                  name={badge.emoji || badge.name}
                  media={badge.icon}
                  size={28}
                  shape="rounded"
                  color={badge.color}
                />
                <View style={styles.identityText}>
                  <Text style={styles.body}>
                    {badge.emoji ? `${badge.emoji} ` : ""}
                    {badge.name}
                  </Text>
                  {badge.description ? <Text style={styles.secondary}>{badge.description}</Text> : null}
                  {badge.reason ? <Text style={styles.secondary}>{badge.reason}</Text> : null}
                  <Text style={styles.secondary}>{badge.serverName ?? "Instance badge"}</Text>
                </View>
              </View>
            ))}
          </View>
        ) : null}
        {profileExpanded && profile?.mutualServers.length ? (
          <View style={styles.section}>
            <Text style={styles.label}>Mutual servers · {profile.mutualServers.length}</Text>
            {profile.mutualServers.map((mutual) => (
              <Pressable
                key={mutual.id}
                accessibilityRole="button"
                onPress={() => {
                  onClose(() => {
                    selectServer(mutual.id);
                    if (navigationRef.isReady()) navigationRef.navigate("Main", { screen: "Server" });
                  });
                }}
                style={styles.badge}>
                <Avatar name={mutual.name} media={mutual.icon} size={30} shape="rounded" />
                <Text style={[styles.body, styles.wrappingText]}>{mutual.name}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {profileExpanded && profile?.mutualFriends.length ? (
          <View style={styles.section}>
            <Text style={styles.label}>Mutual friends · {profile.mutualFriends.length}</Text>
            {profile.mutualFriends.map((friend) => (
              <UserPressable key={friend.id} target={{ userId: friend.id, user: friend }} style={styles.badge}>
                <Avatar
                  name={friend.displayName || friend.username}
                  media={friend.icon}
                  shape={friend.avatarShape}
                  turbo={friend.turbo}
                  size={28}
                />
                <Text style={[styles.body, styles.wrappingText]}>{friend.displayName || friend.username}</Text>
              </UserPressable>
            ))}
          </View>
        ) : null}
        {profileExpanded && peer?.note ? (
          <View style={styles.section}>
            <Text style={styles.label}>Your private note</Text>
            <Text style={styles.body}>{peer.note}</Text>
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <Sheet
      visible={visible}
      onDismiss={onDismiss}
      onClose={() => {
        if (!busyRef.current) onClose();
      }}>
      <View style={styles.toolbar}>
        {mode !== "profile" && mode !== "actions" ? (
          <Pressable
            accessibilityLabel="Back to user actions"
            disabled={busy}
            onPress={() => go("actions")}
            style={styles.close}>
            <Icon name="chevron-left" color={colors.text} size={22} />
          </Pressable>
        ) : null}
        <Text style={styles.toolbarTitle} numberOfLines={1}>
          {mode === "profile" ? "Profile" : name}
        </Text>
        <Pressable accessibilityLabel="Close profile" disabled={busy} onPress={() => onClose()} style={styles.close}>
          <Icon name="x" color={colors.muted} size={22} />
        </Pressable>
      </View>
      <SheetScrollView
        key={mode}
        style={[styles.scroll, { maxHeight: height * 0.65 }]}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}>
        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}
        {notice ? (
          <Text accessibilityLiveRegion="polite" style={styles.notice}>
            {notice}
          </Text>
        ) : null}
        {mode === "profile" ? renderProfile() : mode === "actions" ? renderActions() : null}
        {mode === "status" ? (
          <>
            <Text style={styles.help}>Choose the status this person sees for you.</Text>
            {action(
              `${!peer?.maskedStatus ? "✓ " : ""}My real status`,
              "eye",
              () => void updatePeer({ maskedStatus: null }),
            )}
            {USER_STATUSES.map((entry) =>
              action(
                `${peer?.maskedStatus === entry ? "✓ " : ""}${UserActiveStatusLabels[entry]}`,
                "user",
                () => void updatePeer({ maskedStatus: entry }),
              ),
            )}
          </>
        ) : null}
        {mode === "nickname" || mode === "note" ? (
          <View style={styles.form}>
            <TextField
              label={
                mode === "note"
                  ? "Private note (only you can see this)"
                  : `Nickname in ${server?.name ?? "this server"}`
              }
              value={draft}
              onChangeText={setDraft}
              maxLength={mode === "note" ? MAX_PEER_NOTE_LENGTH : 32}
              multiline={mode === "note"}
              editable={!busy}
              placeholder={mode === "note" ? "Add a note…" : "Leave empty to use their display name"}
            />
            <Button
              title="Save"
              loading={busy}
              onPress={() => {
                if (mode === "note") void updatePeer({ note: draft.trim() || null });
                else
                  void perform(
                    () => serverAction(() => api.server.setNickname(serverId!, userGuid, draft.trim() || null)),
                    { reload: false },
                  );
              }}
            />
          </View>
        ) : null}
        {mode === "invite" ? (
          <>
            <Text style={styles.help}>Invite {name} to a server.</Text>
            {inviteIds === null && busy ? <ActivityIndicator color={colors.accent} /> : null}
            {inviteIds?.length === 0 ? (
              <Text style={styles.help}>There are no servers available to invite this person to.</Text>
            ) : null}
            {servers
              .filter((entry) => inviteIds?.includes(entry.id))
              .map((entry) =>
                action(
                  entry.name,
                  "server",
                  () =>
                    void perform(() => api.server.sendInvite(entry.id, userGuid), {
                      reload: false,
                      success: `Invited ${name} to ${entry.name}.`,
                    }),
                ),
              )}
          </>
        ) : null}
        {mode === "roles" ? (
          <>
            <Text style={styles.help}>Manage roles in {server?.name}. Roles above your authority are unavailable.</Text>
            {roles === null && busy ? <ActivityIndicator color={colors.accent} /> : null}
            {roles?.map((role) => {
              const held = membership?.roles.some((entry) => entry.id === role.id);
              return action(
                `${held ? "✓ " : ""}${role.name}`,
                "shield",
                () =>
                  void perform(
                    () =>
                      serverAction(() =>
                        held
                          ? api.role.removeRoleFromMember(serverId!, userGuid, role.id)
                          : api.role.assignRoleToMember(serverId!, userGuid, role.id),
                      ),
                    { reload: false, stay: true },
                  ),
                false,
                !permission.roles || !permission.canManageRole(role),
              );
            })}
          </>
        ) : null}
        {mode === "timeout" || mode === "ban" ? (
          <View style={styles.form}>
            <Text style={styles.help}>
              {mode === "timeout"
                ? `Stop ${name} sending messages and joining voice temporarily.`
                : `Remove ${name} from ${server?.name} and prevent them rejoining.`}
            </Text>
            <Text style={styles.label}>Duration</Text>
            <View style={styles.chips}>
              {(mode === "ban" ? [{ label: "Permanent", seconds: 0 }, ...TIMEOUTS.slice(2)] : TIMEOUTS).map((entry) => (
                <Pressable
                  key={entry.seconds}
                  disabled={busy}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: duration === entry.seconds }}
                  onPress={() => setDuration(entry.seconds)}
                  style={[styles.chip, duration === entry.seconds && styles.selected]}>
                  <Text style={styles.body}>{entry.label}</Text>
                </Pressable>
              ))}
            </View>
            <TextField
              label="Message to this person (optional)"
              value={draft}
              onChangeText={setDraft}
              multiline
              maxLength={MAX_NOTICE_LENGTH}
              editable={!busy}
            />
            <Button
              title={mode === "timeout" ? "Apply timeout" : "Ban from server"}
              variant="danger"
              loading={busy}
              onPress={() =>
                void perform(
                  () =>
                    serverAction(() =>
                      mode === "timeout"
                        ? api.moderation.timeoutMember(serverId!, userGuid, duration, draft.trim() || null)
                        : api.moderation.banMember(serverId!, userGuid, {
                            durationSeconds: duration || null,
                            message: draft.trim() || null,
                          }),
                    ),
                  { reload: false, close: mode === "ban" },
                )
              }
            />
          </View>
        ) : null}
        {mode === "confirm" && confirmation ? (
          <View style={styles.form}>
            <Text style={styles.body}>{confirmation.description}</Text>
            <Button
              title={confirmation.label}
              variant="danger"
              loading={busy}
              onPress={() => void perform(confirmation.action, { close: confirmation.close })}
            />
            <Button title="Cancel" variant="ghost" disabled={busy} onPress={() => go("actions")} />
          </View>
        ) : null}
      </SheetScrollView>
      {mode === "profile" ? (
        <View style={styles.profileActions}>
          <Button
            title="Actions"
            icon="users"
            variant="secondary"
            disabled={busy}
            style={styles.profileAction}
            onPress={() => go("actions")}
          />
          {!self && !bot && relationship && !relationship.blocked && canOpenConversation ? (
            <Button
              title="Message"
              icon="message-circle"
              loading={busy}
              style={styles.profileAction}
              onPress={() => void openConversation(false)}
            />
          ) : null}
        </View>
      ) : null}
    </Sheet>
  );
}

const useStyles = makeStyles((colors, type) => ({
  toolbar: { flexDirection: "row", flexShrink: 0, alignItems: "center", gap: 8, marginBottom: 8 },
  toolbarTitle: { ...type.heading, flex: 1, paddingLeft: 8 },
  close: { padding: 10, minHeight: 44, minWidth: 44, alignItems: "center", justifyContent: "center" },
  content: { paddingBottom: 8 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  profile: { gap: 10, padding: 6 },
  banner: { width: "100%", borderRadius: radius.lg },
  identity: { flexDirection: "row", alignItems: "center", gap: 12 },
  identityText: { flex: 1, minWidth: 0, gap: 3 },
  name: { ...type.title, fontSize: 20 },
  secondary: { ...type.small, color: colors.muted },
  label: { ...type.label },
  body: { ...type.body },
  section: { gap: 6 },
  detailsToggle: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
  detailsLabel: { ...type.small, color: colors.accent, flex: 1 },
  profileActions: { flexDirection: "row", flexShrink: 0, gap: 8, paddingHorizontal: 6, paddingTop: 8 },
  profileAction: { flex: 1, paddingHorizontal: 10 },
  wrappingText: { flexShrink: 1 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  selected: { borderColor: colors.accent, backgroundColor: colors.accentBg },
  dot: { width: 8, height: 8, borderRadius: 4 },
  badge: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 4 },
  help: { ...type.small, color: colors.muted, padding: 10 },
  error: { ...type.small, color: colors.danger, padding: 10 },
  notice: { ...type.small, color: colors.accent, padding: 10 },
  form: { gap: 14, padding: 8 },
  loading: { marginVertical: 20 },
}));
