import React, { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Image, ScrollView, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  api,
  ChannelType,
  DEFAULT_MAX_FILE_SIZE_BYTES,
  getServerAfkTimeout,
  getServerWelcomeChannelId,
  MAX_SERVER_DESCRIPTION_LENGTH,
  MAX_SERVER_NAME_LENGTH,
  MediaType,
  SERVER_AFK_TIMEOUTS,
  toApiErrorResponse,
  type IServer,
} from "@refract-chat/sdk";

import { Avatar } from "../components/Avatar";
import { Button } from "../components/Button";
import { Screen } from "../components/Screen";
import { ScreenHeader } from "../components/ScreenHeader";
import { Card, Hint, Row, SectionLabel } from "../components/SettingsRows";
import { TextField } from "../components/TextField";
import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles } from "../contexts/ThemeContext";
import type { PickedFile } from "../lib/attachments";
import { mediaSource } from "../lib/media";
import { pickProfilePicture, uploadProfilePicture } from "../lib/profileMedia";
import { canChangeServerSetting, canOpenChannelSettings, canOpenServerSettings } from "../lib/serverSettings";
import type { RootStackParamList } from "../navigation/types";

type Props = NativeStackScreenProps<RootStackParamList, "ServerSettings">;

export function ServerSettingsScreen({ navigation, route }: Props) {
  const { servers } = useData();
  const { user, instanceUrl } = useSession();
  const server = servers.find((entry) => entry.id === route.params.serverId);
  return (
    <Screen>
      <ScreenHeader
        label={server?.name ?? "Server"}
        title="Server settings"
        onBack={() => navigation.goBack()}
        right={null}
      />
      {server && canOpenServerSettings(server, user) ? (
        <ServerSettingsForm key={`${instanceUrl}:${user?.id}:${server.id}`} server={server} navigation={navigation} />
      ) : (
        <Hint>You do not have permission to manage this server, or it is no longer available.</Hint>
      )}
    </Screen>
  );
}

function ServerSettingsForm({ server, navigation }: { server: IServer; navigation: Props["navigation"] }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { user, instance, instanceUrl, token } = useSession();
  const { channelsByServer, loadServerChannels, updateServer } = useData();
  const canManage = canChangeServerSetting(server, user, "manage_server");
  const canManageChannels = canOpenChannelSettings(server, user);
  const [name, setName] = useState(server.name);
  const [description, setDescription] = useState(server.description ?? "");
  const [color, setColor] = useState(server.color ?? "");
  const [afk, setAfk] = useState(getServerAfkTimeout(server.config));
  const savedWelcomeChannelId = getServerWelcomeChannelId(server.config);
  const [welcomeChannelId, setWelcomeChannelId] = useState(savedWelcomeChannelId);
  const previousWelcomeChannelId = useRef(savedWelcomeChannelId);
  // undefined leaves the current image alone, null removes it, a file replaces it.
  const [icon, setIcon] = useState<PickedFile | null | undefined>();
  const [banner, setBanner] = useState<PickedFile | null | undefined>();
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [loadingChannels, setLoadingChannels] = useState(false);
  const generation = useRef(0);
  const latest = useRef({ server, user });
  latest.current = { server, user };
  useEffect(
    () => () => {
      generation.current++;
    },
    [user?.id, instanceUrl],
  );
  const channels = channelsByServer[server.id]?.channels ?? [];
  const channelsLoaded = !!channelsByServer[server.id];
  const welcomeChannels = channels.filter(
    (channel) => channel.serverId === server.id && channel.type === ChannelType.SERVER_TEXT,
  );
  const welcomeChannelAvailable = welcomeChannels.some((channel) => channel.id === welcomeChannelId);
  const dirty =
    name.trim() !== server.name ||
    description.trim() !== (server.description ?? "") ||
    color.trim() !== (server.color ?? "") ||
    afk !== getServerAfkTimeout(server.config) ||
    welcomeChannelId !== savedWelcomeChannelId ||
    icon !== undefined ||
    banner !== undefined;
  const colorValid = !color.trim() || /^#[0-9a-f]{6}$/i.test(color.trim());
  const valid =
    channelsLoaded &&
    !!name.trim() &&
    colorValid &&
    (welcomeChannelId === null || welcomeChannelAvailable || welcomeChannelId === savedWelcomeChannelId);
  const currentBanner = server.banner?.posterUrl ? { url: server.banner.posterUrl } : server.banner;
  const bannerSource = banner
    ? { uri: banner.uri }
    : banner === null || !instanceUrl
      ? null
      : mediaSource(instanceUrl, token, currentBanner);

  const loadChoices = useCallback(async () => {
    const operation = generation.current;
    setLoadingChannels(true);
    try {
      await loadServerChannels(server.id);
    } finally {
      if (operation === generation.current) setLoadingChannels(false);
    }
  }, [server.id, loadServerChannels]);

  useEffect(() => {
    if (!channelsLoaded) void loadChoices();
  }, [channelsLoaded, loadChoices]);

  useEffect(() => {
    const previous = previousWelcomeChannelId.current;
    previousWelcomeChannelId.current = savedWelcomeChannelId;
    setWelcomeChannelId((draft) => (draft === previous ? savedWelcomeChannelId : draft));
  }, [savedWelcomeChannelId]);

  const pick = async (field: "icon" | "banner") => {
    if (busy || picking || !canManage) return;
    setPicking(true);
    const operation = generation.current;
    try {
      const file = await pickProfilePicture();
      if (file && operation === generation.current) (field === "icon" ? setIcon : setBanner)(file);
    } catch (error) {
      if (operation === generation.current)
        Alert.alert("Couldn't choose an image", toApiErrorResponse(error).message ?? "Try again.");
    } finally {
      if (operation === generation.current) setPicking(false);
    }
  };

  const save = async () => {
    if (!canManage || busy || picking || !dirty || !valid) return;
    const operation = generation.current;
    const isCurrent = () =>
      operation === generation.current &&
      canChangeServerSetting(latest.current.server, latest.current.user, "manage_server");
    setBusy(true);
    try {
      const updates: Parameters<typeof api.server.updateServer>[1] = {};
      if (name.trim() !== server.name) updates.name = name.trim();
      if (description.trim() !== (server.description ?? "")) updates.description = description.trim() || null;
      if (color.trim() !== (server.color ?? "")) updates.color = color.trim() || null;
      if (afk !== getServerAfkTimeout(server.config)) updates.afkTimeoutSeconds = afk;
      if (welcomeChannelId !== savedWelcomeChannelId) updates.welcomeChannelId = welcomeChannelId;
      const maxBytes = instance?.uploads?.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES;
      if (icon !== undefined)
        updates.icon = icon
          ? (
              await uploadProfilePicture(
                icon,
                MediaType.SERVER_ICON,
                maxBytes,
                instance?.uploads?.imageExtensions,
                isCurrent,
              )
            ).mediaId
          : null;
      if (banner !== undefined)
        updates.banner = banner
          ? (
              await uploadProfilePicture(
                banner,
                MediaType.SERVER_BANNER,
                maxBytes,
                instance?.uploads?.imageExtensions,
                isCurrent,
              )
            ).mediaId
          : null;
      if (!isCurrent()) return;
      const saved = await updateServer(server.id, updates);
      if (!isCurrent()) return;
      setName(saved.name);
      setDescription(saved.description ?? "");
      setColor(saved.color ?? "");
      setAfk(getServerAfkTimeout(saved.config));
      setWelcomeChannelId(getServerWelcomeChannelId(saved.config));
      setIcon(undefined);
      setBanner(undefined);
      Alert.alert("Server saved");
    } catch (error) {
      if (isCurrent()) Alert.alert("Couldn't save the server", toApiErrorResponse(error).message ?? "Try again.");
    } finally {
      if (operation === generation.current) setBusy(false);
    }
  };

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}>
      {canManage ? (
        <View style={styles.form} pointerEvents={busy || picking ? "none" : "auto"}>
          <SectionLabel>Overview</SectionLabel>
          <TextField
            label="Server name"
            value={name}
            onChangeText={setName}
            maxLength={MAX_SERVER_NAME_LENGTH}
            editable={!busy}
          />
          <TextField
            label="Description"
            value={description}
            onChangeText={setDescription}
            maxLength={MAX_SERVER_DESCRIPTION_LENGTH}
            multiline
            editable={!busy}
          />
          <TextField
            label="Colour"
            value={color}
            onChangeText={setColor}
            placeholder="#aabbcc"
            maxLength={7}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
          />
          {!colorValid ? <Hint>Use a six-digit hex colour, such as #aabbcc, or leave it empty.</Hint> : null}
          <SectionLabel>Server icon</SectionLabel>
          <View style={styles.mediaRow}>
            {icon ? (
              <Image source={{ uri: icon.uri }} style={styles.icon} />
            ) : (
              <Avatar name={name || server.name} media={icon === null ? null : server.icon} shape="rounded" size={64} />
            )}
            <View style={styles.buttons}>
              <Button
                title="Choose icon"
                variant="secondary"
                icon="image"
                onPress={() => void pick("icon")}
                disabled={busy || picking}
              />
              {icon || (icon !== null && server.icon) ? (
                <Button title="Remove icon" variant="ghost" onPress={() => setIcon(null)} disabled={busy || picking} />
              ) : null}
            </View>
          </View>
          <SectionLabel>Server banner</SectionLabel>
          {bannerSource ? <Image source={bannerSource} style={styles.banner} resizeMode="cover" /> : null}
          <Button
            title="Choose banner"
            variant="secondary"
            icon="image"
            onPress={() => void pick("banner")}
            disabled={busy || picking}
          />
          {banner || (banner !== null && server.banner) ? (
            <Button title="Remove banner" variant="ghost" onPress={() => setBanner(null)} disabled={busy || picking} />
          ) : null}
          <SectionLabel>Welcome channel</SectionLabel>
          <Hint>
            Send a welcome message here whenever someone joins this server. Choose one text channel, or disable it.
          </Hint>
          <Card>
            <Row
              icon="hash"
              label="Disabled"
              value={welcomeChannelId === null ? "Selected" : undefined}
              onPress={channelsLoaded ? () => setWelcomeChannelId(null) : undefined}
              last={welcomeChannels.length === 0 && welcomeChannelId === null}
            />
            {welcomeChannelId !== null && !welcomeChannelAvailable ? (
              <Row icon="hash" label="Unavailable channel" value="Selected" last={welcomeChannels.length === 0} />
            ) : null}
            {welcomeChannels.map((channel, index) => (
              <Row
                key={channel.id}
                icon="hash"
                label={`#${channel.name ?? "channel"}`}
                value={welcomeChannelId === channel.id ? "Selected" : undefined}
                onPress={() => setWelcomeChannelId(channel.id)}
                last={index === welcomeChannels.length - 1}
              />
            ))}
          </Card>
          {!channelsLoaded ? (
            loadingChannels ? (
              <Hint>Loading text channels…</Hint>
            ) : (
              <>
                <Hint>Couldn't load the text channels. Reload to choose a welcome channel.</Hint>
                <Button title="Reload channels" variant="secondary" onPress={() => void loadChoices()} />
              </>
            )
          ) : null}
          {channelsLoaded && welcomeChannels.length === 0 ? <Hint>No text channels are available.</Hint> : null}
          <SectionLabel>Show inactive voice members as away</SectionLabel>
          <Card>
            {SERVER_AFK_TIMEOUTS.map((seconds, index) => (
              <Row
                key={seconds}
                icon="timer"
                label={seconds === 0 ? "Disabled" : `${seconds / 60} ${seconds === 60 ? "minute" : "minutes"}`}
                value={afk === seconds ? "Selected" : undefined}
                onPress={() => setAfk(seconds)}
                last={index === SERVER_AFK_TIMEOUTS.length - 1}
              />
            ))}
          </Card>
          <Button
            title="Save server"
            onPress={() => void save()}
            loading={busy}
            disabled={!dirty || !valid || picking}
          />
        </View>
      ) : null}
      {canManageChannels ? (
        <>
          <SectionLabel>Channels</SectionLabel>
          <Card>
            {channels.map((channel, index) => (
              <Row
                key={channel.id}
                icon={channel.type === ChannelType.SERVER_VOICE ? "headphones" : "hash"}
                label={channel.name ?? "channel"}
                onPress={() => navigation.navigate("ChannelSettings", { serverId: server.id, channelId: channel.id })}
                last={index === channels.length - 1}
              />
            ))}
          </Card>
          {channels.length === 0 ? <Hint>No channels are available to manage.</Hint> : null}
        </>
      ) : null}
    </ScrollView>
  );
}

const useStyles = makeStyles((colors) => ({
  content: { paddingHorizontal: 20, gap: 12 },
  form: { gap: 12 },
  mediaRow: { flexDirection: "row", alignItems: "center", gap: 16 },
  buttons: { flex: 1, gap: 6 },
  icon: { width: 64, height: 64, borderRadius: 16, backgroundColor: colors.panel },
  banner: { width: "100%", aspectRatio: 2.5, borderRadius: 12, backgroundColor: colors.panel },
}));
