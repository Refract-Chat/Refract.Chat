import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, ScrollView, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  api,
  AVATAR_SHAPES,
  DEFAULT_MAX_FILE_SIZE_BYTES,
  DEFAULT_PROFILE_AVATAR_MAX_KB,
  DEFAULT_PROFILE_BACKGROUND_MAX_KB,
  DEFAULT_PROFILE_BANNER_MAX_KB,
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_PRONOUNS_LENGTH,
  MediaType,
  PROFILE_COLOR_PATTERN,
  toApiErrorResponse,
  USERNAME_PATTERN,
  type IAvatarShape,
  type IMedia,
  type IProfileUpdate,
  type IUserProfile,
  type IUserMessagePolicy,
  type IUserSearchVisibility,
} from "@refract-chat/sdk";

import { Avatar } from "../components/Avatar";
import { Button } from "../components/Button";
import { Screen } from "../components/Screen";
import { ScreenHeader } from "../components/ScreenHeader";
import { Card, ChoiceRow, Hint, SectionLabel } from "../components/SettingsRows";
import { Text } from "../components/Text";
import { TextField } from "../components/TextField";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { mediaSource } from "../lib/media";
import { pickProfilePicture, uploadProfilePicture, type PendingProfilePicture } from "../lib/profileMedia";
import type { RootStackParamList } from "../navigation/types";
import { radius } from "../theme";

type Props = NativeStackScreenProps<RootStackParamList, "ProfileSettings">;
type PictureField = "icon" | "banner" | "background";
interface Draft {
  username: string;
  displayName: string;
  pronouns: string;
  bio: string;
  avatarShape: IAvatarShape;
  primaryColor: string;
  accentColor: string;
  searchVisibility: IUserSearchVisibility;
  messagePolicy: IUserMessagePolicy;
}
/** the settings kept on the account rather than the profile */
type Privacy = Pick<Draft, "searchVisibility" | "messagePolicy">;
const privacyOf = (user: Partial<Privacy>): Privacy => ({
  searchVisibility: user.searchVisibility ?? "mutual_servers",
  messagePolicy: user.messagePolicy ?? "friends",
});
const PICTURES = [
  { field: "icon", label: "Profile picture", mediaType: MediaType.USER_ICON },
  { field: "banner", label: "Banner", mediaType: MediaType.USER_BANNER },
  { field: "background", label: "Profile background", mediaType: MediaType.USER_BACKGROUND },
] as const;
const SHAPES = AVATAR_SHAPES.map((value) => ({ value, label: value[0].toUpperCase() + value.slice(1) }));
const SEARCH_VISIBILITY: { value: IUserSearchVisibility; label: string }[] = [
  { value: "everyone", label: "Everyone" },
  { value: "mutual_servers", label: "Shared servers" },
  { value: "nobody", label: "Nobody" },
];
const MESSAGE_POLICY: { value: IUserMessagePolicy; label: string }[] = [
  { value: "friends", label: "Friends" },
  { value: "friends_of_friends", label: "Friends of friends" },
  { value: "mutual_servers", label: "Shared servers" },
  { value: "everyone", label: "Everyone" },
];

function profileDraft(profile: IUserProfile, privacy: Privacy): Draft {
  return {
    username: profile.user.username,
    displayName: profile.user.displayName ?? "",
    pronouns: profile.pronouns ?? "",
    bio: profile.bio ?? "",
    avatarShape: profile.user.avatarShape ?? "circle",
    primaryColor: profile.primaryColor ?? "",
    accentColor: profile.accentColor ?? "",
    ...privacy,
  };
}

/** Account profile fields and pictures use the same profile API as the web editor. */
export function ProfileSettingsScreen({ navigation }: Props) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { user, instance, instanceUrl, token, updateUser } = useSession();
  const [profile, setProfile] = useState<IUserProfile | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [savedPrivacy, setSavedPrivacy] = useState<Privacy>(privacyOf({}));
  const [pending, setPending] = useState<Partial<Record<PictureField, PendingProfilePicture | null>>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<PictureField | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const generation = useRef(0);
  const working = useRef(false);

  const load = useCallback(async () => {
    if (!user) return;
    const operation = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const response = await api.user.getProfile(user.guid);
      if (operation !== generation.current) return;
      setProfile(response.profile);
      const privacy = privacyOf(user);
      setSavedPrivacy(privacy);
      setDraft(profileDraft(response.profile, privacy));
      setPending({});
    } catch (caught) {
      if (operation === generation.current)
        setError(toApiErrorResponse(caught).message || "Couldn't load your profile.");
    } finally {
      if (operation === generation.current) setLoading(false);
    }
  }, [user?.id, instanceUrl]);
  useEffect(() => {
    working.current = false;
    setBusy(null);
    setProfile(null);
    setDraft(null);
    void load();
    return () => {
      generation.current++;
    };
  }, [load]);

  const change = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((previous) => (previous ? { ...previous, [key]: value } : previous));
    setSaved(false);
    setError(null);
  };
  const picture = (field: PictureField): IMedia | null => {
    if (Object.prototype.hasOwnProperty.call(pending, field)) return pending[field]?.preview ?? null;
    return field === "background" ? (profile?.background ?? null) : (profile?.user[field] ?? null);
  };

  const pick = async (field: PictureField) => {
    if (working.current || !profile) return;
    working.current = true;
    const operation = generation.current;
    setBusy(field);
    setError(null);
    setSaved(false);
    try {
      const file = await pickProfilePicture();
      if (!file || operation !== generation.current) return;
      const defaultBytes = {
        icon: DEFAULT_PROFILE_AVATAR_MAX_KB * 1024,
        banner: DEFAULT_PROFILE_BANNER_MAX_KB * 1024,
        background: DEFAULT_PROFILE_BACKGROUND_MAX_KB * 1024,
      }[field];
      const profileBytes = instance?.profiles
        ? {
            icon: instance.profiles.avatarMaxBytes,
            banner: instance.profiles.bannerMaxBytes,
            background: instance.profiles.backgroundMaxBytes,
          }[field]
        : defaultBytes;
      const chosen = await uploadProfilePicture(
        file,
        PICTURES.find((entry) => entry.field === field)!.mediaType,
        Math.min(profileBytes, instance?.uploads?.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES),
        instance?.uploads?.imageExtensions,
        () => operation === generation.current,
      );
      if (operation === generation.current) setPending((previous) => ({ ...previous, [field]: chosen }));
    } catch (caught) {
      if (operation === generation.current)
        setError(caught instanceof Error ? caught.message : "Couldn't upload your picture.");
    } finally {
      if (operation === generation.current) {
        working.current = false;
        setBusy(null);
      }
    }
  };

  const dirty =
    !!profile &&
    !!draft &&
    (Object.keys(pending).length > 0 ||
      (Object.keys(draft) as (keyof Draft)[]).some((key) => draft[key] !== profileDraft(profile, savedPrivacy)[key]));
  const save = async () => {
    if (!profile || !draft || !dirty || working.current) return;
    if (!USERNAME_PATTERN.test(draft.username.trim())) {
      setError("Use 1–32 letters, numbers, underscores, dots or dashes for your username.");
      return;
    }
    if (
      [draft.primaryColor, draft.accentColor].some((value) => value.trim() && !PROFILE_COLOR_PATTERN.test(value.trim()))
    ) {
      setError("Use six-digit colours such as #5865f2, or leave them empty.");
      return;
    }
    const params: IProfileUpdate = {};
    const previous = profileDraft(profile, savedPrivacy);
    for (const key of Object.keys(draft) as (keyof Draft)[]) {
      if (draft[key] === previous[key]) continue;
      Object.assign(params, { [key]: draft[key].trim() || null });
    }
    for (const entry of PICTURES) {
      if (Object.prototype.hasOwnProperty.call(pending, entry.field))
        params[entry.field] = pending[entry.field]?.mediaId ?? null;
    }
    working.current = true;
    const operation = generation.current;
    setBusy("save");
    setError(null);
    try {
      const response = await api.user.updateUserProfile(params);
      if (operation !== generation.current) return;
      updateUser(response.user);
      const next: IUserProfile = {
        ...profile,
        user: response.user,
        pronouns: draft.pronouns.trim() || null,
        bio: draft.bio.trim() || null,
        primaryColor: draft.primaryColor.trim() || null,
        accentColor: draft.accentColor.trim() || null,
        background: picture("background"),
      };
      setProfile(next);
      const privacy = privacyOf(response.user);
      setSavedPrivacy(privacy);
      setDraft(profileDraft(next, privacy));
      setPending({});
      setSaved(true);
    } catch (caught) {
      if (operation === generation.current)
        setError(toApiErrorResponse(caught).message || "Couldn't save your profile. Try again.");
    } finally {
      if (operation === generation.current) {
        working.current = false;
        setBusy(null);
      }
    }
  };

  return (
    <Screen>
      <ScreenHeader label="Settings" title="Edit profile" onBack={() => navigation.goBack()} right={null} />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}>
        {loading ? <ActivityIndicator color={colors.accent} style={styles.loading} /> : null}
        {!loading && !profile ? <Button title="Try again" variant="secondary" onPress={() => void load()} /> : null}
        {!loading && profile && draft ? (
          <>
            <SectionLabel>Your details</SectionLabel>
            <TextField
              label="Display name"
              value={draft.displayName}
              onChangeText={(value) => change("displayName", value)}
              maxLength={MAX_DISPLAY_NAME_LENGTH}
              editable={!busy}
            />
            <TextField
              label="Username"
              value={draft.username}
              onChangeText={(value) => change("username", value)}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={32}
              editable={!busy}
            />
            <TextField
              label="Pronouns"
              value={draft.pronouns}
              onChangeText={(value) => change("pronouns", value)}
              maxLength={MAX_PRONOUNS_LENGTH}
              editable={!busy}
            />
            <TextField
              label="About me"
              value={draft.bio}
              onChangeText={(value) => change("bio", value)}
              multiline
              maxLength={MAX_BIO_LENGTH}
              style={styles.bio}
              editable={!busy}
            />
            <Hint>{`${draft.bio.length}/${MAX_BIO_LENGTH} characters`}</Hint>
            <SectionLabel>Privacy</SectionLabel>
            <Card>
              <ChoiceRow
                icon="user"
                label="Who can find you and send friend requests?"
                choices={SEARCH_VISIBILITY}
                value={draft.searchVisibility}
                onChange={(value) => {
                  if (!busy) change("searchVisibility", value);
                }}
              />
              <ChoiceRow
                icon="message-circle"
                label="Who can message you?"
                choices={MESSAGE_POLICY}
                value={draft.messagePolicy}
                onChange={(value) => {
                  if (!busy) change("messagePolicy", value);
                }}
                last
              />
            </Card>
            <Hint>
              Shared servers limits search and friend requests to people who share at least one server with you, and
              Nobody hides you from search. Friends can always message you; friends of friends means anyone with a
              friend in common. People can still see you in shared servers and existing conversations, and nothing
              already said is removed.
            </Hint>
            <Hint>Your status is shared with people on other instances only when you are friends.</Hint>
            <SectionLabel>Pictures</SectionLabel>
            {PICTURES.map(({ field, label }) => {
              const media = picture(field);
              const source =
                instanceUrl && media
                  ? mediaSource(instanceUrl, token, media.posterUrl ? { url: media.posterUrl } : media)
                  : null;
              return (
                <Card key={field}>
                  <View style={styles.picture}>
                    <Text style={styles.pictureLabel}>{label}</Text>
                    {field === "icon" ? (
                      <Avatar
                        name={draft.displayName || draft.username}
                        media={media}
                        shape={draft.avatarShape}
                        size={84}
                      />
                    ) : source ? (
                      <Image
                        source={source}
                        style={[styles.preview, field === "background" && styles.backgroundPreview]}
                        resizeMode="cover"
                      />
                    ) : (
                      <View style={styles.placeholder}>
                        <Text style={styles.placeholderText}>No picture selected</Text>
                      </View>
                    )}
                    <Button
                      title={media ? `Change ${label.toLowerCase()}` : `Upload ${label.toLowerCase()}`}
                      icon="image"
                      variant="secondary"
                      loading={busy === field}
                      disabled={!!busy}
                      onPress={() => void pick(field)}
                    />
                    {media ? (
                      <Button
                        title={`Remove ${label.toLowerCase()}`}
                        variant="ghost"
                        disabled={!!busy}
                        onPress={() => {
                          setPending((previous) => ({ ...previous, [field]: null }));
                          setSaved(false);
                        }}
                      />
                    ) : null}
                  </View>
                </Card>
              );
            })}
            <Hint>Choose pictures from your phone. Changes apply when you save your profile.</Hint>
            <SectionLabel>Appearance</SectionLabel>
            <Card>
              <ChoiceRow
                icon="user"
                label="Avatar shape"
                choices={SHAPES}
                value={draft.avatarShape}
                onChange={(value) => {
                  if (!busy) change("avatarShape", value);
                }}
                last
              />
            </Card>
            <TextField
              label="Primary colour"
              placeholder="#5865f2"
              autoCapitalize="none"
              autoCorrect={false}
              value={draft.primaryColor}
              maxLength={7}
              onChangeText={(value) => change("primaryColor", value)}
              editable={!busy}
            />
            <TextField
              label="Accent colour"
              placeholder="#a855f7"
              autoCapitalize="none"
              autoCorrect={false}
              value={draft.accentColor}
              maxLength={7}
              onChangeText={(value) => change("accentColor", value)}
              editable={!busy}
            />
            <Hint>Leave colours empty to use the default profile colours.</Hint>
            <Button
              title="Save profile"
              loading={busy === "save"}
              disabled={!dirty || !!busy}
              onPress={() => void save()}
            />
            {saved ? (
              <Text style={styles.saved} accessibilityRole="alert">
                Profile saved.
              </Text>
            ) : null}
          </>
        ) : null}
        {error ? (
          <Text style={styles.error} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

const useStyles = makeStyles((colors, type) => ({
  content: { paddingHorizontal: 16, gap: 12 },
  loading: { marginTop: 32 },
  bio: { minHeight: 112, textAlignVertical: "top" },
  picture: { padding: 16, gap: 12 },
  pictureLabel: { ...type.label },
  preview: { width: "100%", aspectRatio: 3, borderRadius: radius.md, backgroundColor: colors.surface },
  backgroundPreview: { aspectRatio: 1.6 },
  placeholder: {
    minHeight: 70,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
  placeholderText: { ...type.small, color: colors.faint },
  error: { ...type.small, color: colors.dangerSoft },
  saved: { ...type.small, color: colors.accent },
}));
