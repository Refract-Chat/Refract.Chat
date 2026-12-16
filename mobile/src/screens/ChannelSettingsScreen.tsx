import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, ScrollView, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  api,
  ChannelType,
  MAX_SLOW_MODE_SECONDS,
  MAX_VOICE_USER_LIMIT,
  toApiErrorResponse,
  type IChannel,
  type IServer,
  type IServerRole,
} from "@refract-chat/sdk";

import { Button } from "../components/Button";
import { Screen } from "../components/Screen";
import { ScreenHeader } from "../components/ScreenHeader";
import { Card, Hint, Row, SectionLabel, SwitchRow } from "../components/SettingsRows";
import { TextField } from "../components/TextField";
import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import {
  canChangeChannelRoleAccess,
  canChangeServerSetting,
  canOpenChannelSettings,
  roleAlwaysSeesChannels,
  settingInteger,
} from "../lib/serverSettings";
import type { RootStackParamList } from "../navigation/types";

type Props = NativeStackScreenProps<RootStackParamList, "ChannelSettings">;
type Update = Parameters<typeof api.channel.updateChannel>[2];
const sameIds = (a: number[], b: number[]) => a.length === b.length && a.every((id) => b.includes(id));

export function ChannelSettingsScreen({ navigation, route }: Props) {
  const { colors } = useTheme();
  const { user } = useSession();
  const { servers, findChannel, loadServerChannels } = useData();
  const { serverId, channelId } = route.params;
  const server = servers.find((entry) => entry.id === serverId);
  const channel = findChannel(channelId);
  const [loading, setLoading] = useState(!channel);

  useEffect(() => {
    if (!channel) void loadServerChannels(serverId).finally(() => setLoading(false));
  }, [channel, serverId, loadServerChannels]);

  return (
    <Screen>
      <ScreenHeader
        label={server?.name ?? "Channel"}
        title="Channel settings"
        onBack={() => navigation.goBack()}
        right={null}
      />
      {loading ? (
        <ActivityIndicator color={colors.accent} />
      ) : server && channel?.serverId === server.id && canOpenChannelSettings(server, user) ? (
        <ChannelSettingsForm key={channel.id} server={server} channel={channel} navigation={navigation} />
      ) : (
        <Hint>You do not have permission to manage this channel, or it is no longer available.</Hint>
      )}
    </Screen>
  );
}

function ChannelSettingsForm({
  server,
  channel,
  navigation,
}: {
  server: IServer;
  channel: IChannel;
  navigation: Props["navigation"];
}) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { user, instanceUrl } = useSession();
  const { channelsByServer, loadServerChannels, updateChannel } = useData();
  const canUpdate = canChangeServerSetting(server, user, "update_channels");
  const canDelete = canChangeServerSetting(server, user, "delete_channels");
  const canAccess = canUpdate && canChangeServerSetting(server, user, "update_roles");
  const voice = channel.type === ChannelType.SERVER_VOICE;
  const [name, setName] = useState(channel.name ?? "");
  const [description, setDescription] = useState(channel.description ?? "");
  const [categoryId, setCategoryId] = useState(channel.categoryId);
  const [limit, setLimit] = useState(String(voice ? (channel.userLimit ?? 0) : (channel.slowModeSeconds ?? 0)));
  const [isPrivate, setPrivate] = useState(!!channel.isPrivate);
  const [isNsfw, setNsfw] = useState(!!channel.isNsfw);
  const [roleIds, setRoleIds] = useState(channel.accessRoleIds ?? []);
  const [roles, setRoles] = useState<IServerRole[] | null>(null);
  const [rolesError, setRolesError] = useState<string | null>(null);
  const [rolesAttempt, setRolesAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const latest = useRef({ server, user });
  latest.current = { server, user };
  useEffect(
    () => () => {
      generation.current++;
    },
    [user?.id, instanceUrl],
  );
  const parsedLimit = settingInteger(limit, voice ? MAX_VOICE_USER_LIMIT : MAX_SLOW_MODE_SECONDS);
  const categories = channelsByServer[server.id]?.categories ?? [];
  const category = categories.find((entry) => entry.id === channel.categoryId);
  const overviewDirty =
    isNsfw !== !!channel.isNsfw ||
    name.trim() !== channel.name ||
    description.trim() !== (channel.description ?? "") ||
    categoryId !== channel.categoryId ||
    parsedLimit !== (voice ? (channel.userLimit ?? 0) : (channel.slowModeSeconds ?? 0));
  const accessDirty =
    isPrivate !== !!channel.isPrivate || (isPrivate && !sameIds(roleIds, channel.accessRoleIds ?? []));
  const ownRoles = server.members?.find((member) => member.userId === user?.id)?.roles ?? [];
  const losesAccess =
    isPrivate &&
    server.createdBy !== user?.id &&
    user?.instanceRole !== "ADMIN" &&
    !ownRoles.some(roleAlwaysSeesChannels) &&
    !ownRoles.some((role) => roleIds.includes(role.id));

  useEffect(() => {
    if (!canAccess) return;
    let active = true;
    setRolesError(null);
    void api.role
      .listServerRoles(server.id)
      .then((response) => {
        if (active) setRoles(response.roles);
      })
      .catch((error) => {
        if (active) setRolesError(toApiErrorResponse(error).message ?? "Couldn't load the server's roles.");
      });
    return () => {
      active = false;
    };
  }, [server.id, canAccess, rolesAttempt]);

  const update = async (changes: Update, success: string) => {
    const allowed = () =>
      canChangeServerSetting(latest.current.server, latest.current.user, "update_channels") &&
      (!(changes.syncWithCategory || changes.isPrivate !== undefined || changes.accessRoleIds !== undefined) ||
        canChangeServerSetting(latest.current.server, latest.current.user, "update_roles"));
    if (busy || !allowed()) return;
    const operation = generation.current;
    const isCurrent = () => operation === generation.current;
    setBusy(true);
    try {
      const updated = await updateChannel(channel, changes);
      if (!isCurrent()) return;
      if (changes.syncWithCategory || changes.isPrivate !== undefined || changes.accessRoleIds !== undefined) {
        setPrivate(!!updated.isPrivate);
        setRoleIds(updated.accessRoleIds ?? []);
      }
      await loadServerChannels(server.id);
      if (isCurrent()) Alert.alert(success);
    } catch (error) {
      if (isCurrent()) Alert.alert("Couldn't save the channel", toApiErrorResponse(error).message ?? "Try again.");
    } finally {
      if (isCurrent()) setBusy(false);
    }
  };

  const saveOverview = () => {
    if (!name.trim() || parsedLimit === null || !canUpdate) return;
    const changes: Update = {};
    if (isNsfw !== !!channel.isNsfw) changes.isNsfw = isNsfw;
    if (name.trim() !== channel.name) changes.name = name.trim();
    if (description.trim() !== (channel.description ?? "")) changes.description = description.trim() || null;
    if (categoryId !== channel.categoryId) changes.categoryId = categoryId;
    if (voice && parsedLimit !== (channel.userLimit ?? 0)) changes.userLimit = parsedLimit;
    if (!voice && parsedLimit !== (channel.slowModeSeconds ?? 0)) changes.slowModeSeconds = parsedLimit;
    void update(changes, "Channel saved");
  };

  const saveAccess = () => {
    if (!canAccess || !roles || !accessDirty) return;
    const changes: Update = {};
    if (isPrivate !== !!channel.isPrivate) changes.isPrivate = isPrivate;
    // Public-channel role rows may contain overrides. Leave them in place unless the access list was edited.
    if (isPrivate && !sameIds(roleIds, channel.accessRoleIds ?? [])) changes.accessRoleIds = roleIds;
    void update(changes, "Channel access saved");
  };

  const confirmSync = () => {
    if (!category || !canAccess || busy) return;
    const operation = generation.current;
    Alert.alert(
      "Sync category permissions?",
      `Replace this channel's access and role overrides with ${category.name}'s?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Sync",
          onPress: () => {
            if (operation === generation.current) void update({ syncWithCategory: true }, "Channel permissions synced");
          },
        },
      ],
    );
  };

  const remove = () => {
    if (!canDelete || busy) return;
    const operation = generation.current;
    const isCurrent = () => operation === generation.current;
    Alert.alert(
      `Delete ${channel.name ?? "this channel"}?`,
      "The channel and its messages will be removed for everyone. This cannot be undone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete channel",
          style: "destructive",
          onPress: () => {
            if (!isCurrent() || !canChangeServerSetting(latest.current.server, latest.current.user, "delete_channels"))
              return;
            setBusy(true);
            void api.channel
              .deleteChannel(server.id, channel.id)
              .then(async () => {
                if (!isCurrent()) return;
                await loadServerChannels(server.id);
                if (isCurrent()) navigation.goBack();
              })
              .catch((error) => {
                if (isCurrent())
                  Alert.alert("Couldn't delete the channel", toApiErrorResponse(error).message ?? "Try again.");
              })
              .finally(() => {
                if (isCurrent()) setBusy(false);
              });
          },
        },
      ],
    );
  };

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}>
      {canUpdate ? (
        <View style={styles.form} pointerEvents={busy ? "none" : "auto"}>
          <SectionLabel>{voice ? "Voice channel" : "Text channel"}</SectionLabel>
          <Card>
            <SwitchRow
              icon="shield"
              label="18+ channel (NSFW)"
              detail="Show a warning before members view this channel."
              value={isNsfw}
              onChange={setNsfw}
              last
            />
          </Card>
          <TextField label="Channel name" value={name} onChangeText={setName} maxLength={100} editable={!busy} />
          <TextField
            label="Topic"
            value={description}
            onChangeText={setDescription}
            maxLength={1024}
            multiline
            editable={!busy}
          />
          <SectionLabel>Category</SectionLabel>
          <Card>
            <Row
              icon="hash"
              label="No category"
              value={categoryId === null ? "Selected" : undefined}
              onPress={() => setCategoryId(null)}
              last={categories.length === 0}
            />
            {categories.map((entry, index) => (
              <Row
                key={entry.id}
                icon="hash"
                label={entry.name}
                value={categoryId === entry.id ? "Selected" : undefined}
                onPress={() => setCategoryId(entry.id)}
                last={index === categories.length - 1}
              />
            ))}
          </Card>
          <TextField
            label={voice ? "User limit" : "Slow mode (seconds)"}
            value={limit}
            onChangeText={setLimit}
            keyboardType="number-pad"
            maxLength={6}
            editable={!busy}
          />
          <Hint>
            {voice
              ? `Use 0 for no limit, or a whole number up to ${MAX_VOICE_USER_LIMIT}.`
              : `Use 0 to turn slow mode off, or a whole number up to ${MAX_SLOW_MODE_SECONDS} seconds.`}
          </Hint>
          <Button
            title="Save channel"
            onPress={saveOverview}
            loading={busy}
            disabled={!overviewDirty || !name.trim() || parsedLimit === null}
          />
        </View>
      ) : (
        <Hint>You can delete this channel. Editing its settings requires the Edit channels permission.</Hint>
      )}
      {canAccess ? (
        <View style={styles.form} pointerEvents={busy ? "none" : "auto"}>
          <SectionLabel>Who can see this channel</SectionLabel>
          {roles ? (
            <>
              <Card>
                <SwitchRow
                  icon="lock"
                  label="Private channel"
                  detail="Only selected roles, the owner and administrators can see it."
                  value={isPrivate}
                  onChange={setPrivate}
                  last
                />
              </Card>
              {isPrivate ? (
                <Card>
                  {roles
                    .filter((role) => !roleAlwaysSeesChannels(role))
                    .map((role, index, choices) =>
                      canChangeChannelRoleAccess(server, user, role) ? (
                        <SwitchRow
                          key={role.id}
                          icon="shield"
                          label={role.name}
                          value={roleIds.includes(role.id)}
                          onChange={(selected) =>
                            setRoleIds((current) =>
                              selected
                                ? [...current.filter((id) => id !== role.id), role.id]
                                : current.filter((id) => id !== role.id),
                            )
                          }
                          last={index === choices.length - 1}
                        />
                      ) : (
                        <Row
                          key={role.id}
                          icon="lock"
                          label={role.name}
                          value={roleIds.includes(role.id) ? "Can see it" : "Hidden"}
                          last={index === choices.length - 1}
                        />
                      ),
                    )}
                </Card>
              ) : null}
              {isPrivate ? (
                <Hint>Roles above your highest role are locked. The owner and administrators always have access.</Hint>
              ) : null}
              {losesAccess ? (
                <Hint>None of your roles are selected. Saving this access list will hide the channel from you.</Hint>
              ) : null}
              <Button title="Save access" onPress={saveAccess} variant="secondary" disabled={!accessDirty || busy} />
            </>
          ) : rolesError ? (
            <>
              <Hint>{rolesError}</Hint>
              <Button
                title="Retry loading roles"
                variant="secondary"
                onPress={() => setRolesAttempt((attempt) => attempt + 1)}
              />
            </>
          ) : (
            <Hint>Loading roles…</Hint>
          )}
          {category ? (
            <>
              <Hint>
                {channel.syncedWithCategory
                  ? `This channel follows ${category.name}'s permissions. Saving access gives it its own permissions.`
                  : `This channel has its own permissions. Syncing replaces them with ${category.name}'s permissions.`}
              </Hint>
              {!channel.syncedWithCategory ? (
                <Button title="Sync category permissions" variant="secondary" disabled={busy} onPress={confirmSync} />
              ) : null}
            </>
          ) : null}
        </View>
      ) : canUpdate ? (
        <Hint>Changing channel access also requires the Edit roles permission.</Hint>
      ) : null}
      {canDelete ? (
        <>
          <SectionLabel>Delete channel</SectionLabel>
          <Button title="Delete channel" icon="trash-2" variant="danger" onPress={remove} disabled={busy} />
        </>
      ) : null}
    </ScrollView>
  );
}

const useStyles = makeStyles(() => ({
  content: { paddingHorizontal: 20, gap: 12 },
  form: { gap: 12 },
}));
