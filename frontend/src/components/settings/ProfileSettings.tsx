import { useEffect, useMemo, useRef, useState } from "react";
import { OptionTab, OptionTabList } from "../ui/option-tabs";
import { ImagePlus, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  api,
  AVATAR_SHAPES,
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_PRONOUNS_LENGTH,
  MediaType,
  toApiErrorResponse,
  type IAvatarShape,
  type IMedia,
  type IMediaType,
  type IProfileUpdate,
  type IServerBot,
  type IUserSimple,
  type IUserMessagePolicy,
  type IUserSearchVisibility,
} from "@refract-chat/sdk";

import { useAuth } from "../../contexts/AuthContext";
import { useUserLookup } from "../../hooks/useUsers";
import { useInstanceConfig } from "../../hooks/useInstanceConfig";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useUserProfile } from "../../hooks/useUserProfile";
import { getAssetUrl, isVideoMedia, uploadMediaFile } from "../../lib/media";
import { ProfileVideo } from "../ProfileVideo";
import { profileStore } from "../../lib/stores/profileStore";
import { profileScopeKey } from "../../lib/profileStyle";
import { useProfileViewModel, type ProfileDraft, type ProfileSurface } from "../profile/model";
import { ProfileView } from "../profile/ProfileView";
import { cn } from "../ui/utils";
import { ImageCropDialog, type ImageCropResult } from "../ImageCropDialog";
import { UserAvatar } from "../UserAvatar";
import { OwnBadgesSettings } from "./OwnBadgesSettings";
import { ProfileCssEditor, profileCssIssues } from "./ProfileCssEditor";
import { InfoHint } from "../ui/info-hint";

type PictureField = "icon" | "banner" | "background";

/** each picture, and the shape of the frame it is placed in: width over height */
const PICTURES: Record<
  PictureField,
  { label: string; hint: string; botHint?: string; mediaType: IMediaType; aspect: number }
> = {
  icon: {
    label: "Profile picture",
    hint: "Shown everywhere you are.",
    botHint: "Shown wherever the bot appears.",
    mediaType: MediaType.USER_ICON,
    aspect: 1,
  },
  banner: {
    label: "Banner",
    hint: "Across the top of your profile.",
    botHint: "Across the top of its profile.",
    mediaType: MediaType.USER_BANNER,
    aspect: 3,
  },
  background: {
    label: "Panel background",
    hint: "Fills the full-height profile beside your direct messages.",
    mediaType: MediaType.USER_BACKGROUND,
    aspect: 1 / 3,
  },
};

const SHAPE_LABELS: Record<IAvatarShape, string> = {
  circle: "Circle",
  square: "Square",
  squircle: "Squircle",
  hexagon: "Hexagon",
};

interface EditableProfile {
  displayName: string;
  pronouns: string;
  bio: string;
  avatarShape: IAvatarShape;
  primaryColor: string | null;
  accentColor: string | null;
  customCss: string;
  searchVisibility: IUserSearchVisibility;
  messagePolicy: IUserMessagePolicy;
}

/** what fills the banner: the banner picture, or the profile colours */
type BannerSource = "picture" | "colours";

/** a picture chosen but not saved yet: uploaded as pending media, or null to remove the saved one */
type PendingPicture = { mediaId: number; preview: IMedia } | null;

const formatBytes = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${Number((bytes / (1024 * 1024)).toFixed(1))} MB` : `${Math.round(bytes / 1024)} KB`;

const SECTION_TITLE = "text-foreground/90 font-medium uppercase text-xs tracking-wider";
const INPUT =
  "w-full rounded-lg border border-foreground/10 bg-foreground/5 px-3 py-2 text-sm text-foreground placeholder:text-foreground/35 focus:border-foreground/30 focus:outline-none";

/** A bot whose profile is being edited by someone who manages it. */
export type ProfileSettingsBot = Pick<IServerBot, "id" | "serverId" | "userId" | "userGuid" | "name" | "username">;

/**
 * Everything on your profile, with a live preview of how others see it.
 *
 * Given a bot, the same for that bot's profile instead, saved through the bot
 * API. Its name and handle are bot settings, so they aren't edited here, and
 * bots have no badges of their own or direct messages to show a panel beside.
 */
export function ProfileSettings({
  bot,
  onBotSaved,
}: { bot?: ProfileSettingsBot; onBotSaved?: (bot: IServerBot) => void } = {}) {
  const { getUser } = useUserLookup();
  const { profileLimits, uploadLimits } = useInstanceConfig();
  const currentUser = useCurrentUser();
  const { refreshUser } = useAuth();
  const userId = bot ? bot.userId : currentUser?.id;
  const {
    profile,
    error: loadError,
    refresh,
  } = useUserProfile(bot ? { id: bot.userId, guid: bot.userGuid } : currentUser);
  // nothing can be edited until what is saved has arrived, so no field is
  // ever typed over while it only looks empty
  const loaded = !!profile;
  // a bot as its profile was last fetched, which saving reads back
  const subject: IUserSimple | null | undefined = bot
    ? (profile?.user ??
      getUser(bot.userId) ?? {
        id: bot.userId,
        guid: "",
        isBot: true,
        username: bot.username,
        displayName: bot.name,
        icon: null,
        banner: null,
        createdAt: "",
        updatedAt: "",
      })
    : currentUser;

  const saved = useMemo<EditableProfile>(
    () => ({
      displayName: subject?.displayName ?? "",
      pronouns: profile?.pronouns ?? "",
      bio: profile?.bio ?? "",
      avatarShape: subject?.avatarShape ?? "circle",
      primaryColor: profile?.primaryColor ?? null,
      accentColor: profile?.accentColor ?? null,
      customCss: profile?.customCss ?? "",
      searchVisibility: currentUser?.searchVisibility ?? "mutual_servers",
      messagePolicy: currentUser?.messagePolicy ?? "friends",
    }),
    [subject?.displayName, subject?.avatarShape, currentUser?.searchVisibility, currentUser?.messagePolicy, profile],
  );

  const [draft, setDraft] = useState<EditableProfile>(saved);
  const [pending, setPending] = useState<Partial<Record<PictureField, PendingPicture>>>({});
  const [uploading, setUploading] = useState<PictureField | null>(null);
  // a picture chosen and waiting to be framed
  const [framing, setFraming] = useState<{ field: PictureField; file: File } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewSurface, setPreviewSurface] = useState<ProfileSurface>("card");
  // the banner shows a picture or the profile colours, never both; unset follows what is saved
  const [bannerChoice, setBannerChoice] = useState<BannerSource | null>(null);
  const fileInputs = useRef<Partial<Record<PictureField, HTMLInputElement | null>>>({});

  /**
   * The fields this person has changed. Only these are ever saved, and the
   * rest follow the saved profile as it loads or changes elsewhere. Deciding
   * by comparing the draft with what is saved would mistake a profile that
   * arrived after the draft was made for an edit, and saving would then wipe
   * it.
   */
  const [touched, setTouched] = useState<ReadonlySet<keyof EditableProfile>>(new Set());
  const touchedRef = useRef(touched);
  touchedRef.current = touched;
  useEffect(() => {
    setDraft((current) => {
      const next = { ...saved };
      touchedRef.current.forEach((key) => Object.assign(next, { [key]: current[key] }));
      return next;
    });
  }, [saved]);

  // Keep the chosen picture while trying colours, so switching back restores
  // it. Only the active banner source is previewed and sent when saving.
  const pictureChanges = useMemo(() => {
    const changes = { ...pending };
    if (bannerChoice === "colours") {
      if (subject?.banner) changes.banner = null;
      else delete changes.banner;
    }
    return changes;
  }, [pending, bannerChoice, subject?.banner]);
  const changedKeys = [...touched].filter((key) => draft[key] !== saved[key]);
  const dirty = changedKeys.length > 0 || Object.keys(pictureChanges).length > 0;

  // pending previews are blob urls; free them when replaced or discarded
  const previews = useRef(new Set<string>());
  useEffect(
    () => () => {
      previews.current.forEach((url) => URL.revokeObjectURL(url));
    },
    [],
  );

  const cssEnabled = profileLimits.customCss.enabled;
  const cssIssues = useMemo(
    () => (cssEnabled ? profileCssIssues(draft.customCss, profileLimits.customCss.maxBytes) : []),
    [cssEnabled, draft.customCss, profileLimits.customCss.maxBytes],
  );
  // Existing CSS may predate today's validation rules. A picture-only update
  // does not send that CSS, so only block saving when the CSS itself changed.
  const cssBlocksSave = changedKeys.includes("customCss") && cssIssues.length > 0;

  const previewDraft = useMemo<ProfileDraft>(() => {
    const result: ProfileDraft = {
      displayName: draft.displayName.trim() || null,
      pronouns: draft.pronouns.trim() || null,
      bio: draft.bio.trim() || null,
      avatarShape: draft.avatarShape,
      primaryColor: draft.primaryColor,
      accentColor: draft.accentColor,
      customCss: draft.customCss.trim() || null,
    };
    for (const field of Object.keys(pictureChanges) as PictureField[]) {
      result[field] = pictureChanges[field] ? pictureChanges[field]!.preview : null;
    }
    if (bannerChoice === "colours") result.banner = null;
    return result;
  }, [draft, pictureChanges, bannerChoice]);

  // a bot is previewed as its server's members see it, with its roles there
  const model = useProfileViewModel(userId, { serverId: bot?.serverId, draft: previewDraft });

  if (!currentUser || !subject || userId === undefined) return null;
  const pictureFields = (Object.keys(PICTURES) as PictureField[]).filter((field) => !bot || field !== "background");

  const update = (changes: Partial<EditableProfile>) => {
    setError(null);
    setTouched((current) => new Set([...current, ...(Object.keys(changes) as (keyof EditableProfile)[])]));
    setDraft((current) => ({ ...current, ...changes }));
  };

  const limitFor = (field: PictureField) =>
    field === "icon"
      ? profileLimits.avatarMaxBytes
      : field === "banner"
        ? profileLimits.bannerMaxBytes
        : profileLimits.backgroundMaxBytes;

  /** WebM is taken for profile pictures and banners where the instance allows video */
  const acceptsVideo = (field: PictureField) => !!profileLimits.videoImages && (field === "icon" || field === "banner");

  /** check the file, then let them frame it before anything is uploaded */
  const choosePicture = (field: PictureField, file: File) => {
    setError(null);
    if ((file.type === "video/webm" || /\.webm$/i.test(file.name)) && !acceptsVideo(field)) {
      setError(`Video isn't available for ${PICTURES[field].label.toLowerCase()}s here. Choose an image.`);
      return;
    }
    const limit = limitFor(field);
    if (file.size > limit) {
      setError(
        `${PICTURES[field].label}s can be at most ${formatBytes(limit)} here; that one is ${formatBytes(file.size)}.`,
      );
      return;
    }
    setFraming({ field, file });
  };

  /** upload the original with where it was framed; the server crops it */
  const uploadFramed = async (field: PictureField, file: File, { crop, preview }: ImageCropResult) => {
    setFraming(null);
    previews.current.add(preview);
    setUploading(field);
    try {
      const { media } = await uploadMediaFile(PICTURES[field].mediaType, file, uploadLimits, { crop });
      if (field === "banner") setBannerChoice("picture");
      setPending((current) => ({
        ...current,
        [field]: {
          mediaId: media.id,
          preview: { url: preview, filename: file.name, extension: null, size: file.size, createdAt: null },
        },
      }));
    } catch (uploadError) {
      setError(
        toApiErrorResponse(uploadError).message || `That ${PICTURES[field].label.toLowerCase()} could not be uploaded.`,
      );
    } finally {
      setUploading(null);
    }
  };

  const currentPicture = (field: PictureField): IMedia | null => {
    if (field === "banner" && bannerChoice === "colours") return null;
    if (field in pictureChanges) return pictureChanges[field]?.preview ?? null;
    if (field === "background") return profile?.background ?? null;
    return subject[field] ?? null;
  };

  const discard = () => {
    setTouched(new Set());
    setDraft(saved);
    setPending({});
    setBannerChoice(null);
    setError(null);
  };

  const bannerSource: BannerSource = bannerChoice ?? (currentPicture("banner") ? "picture" : "colours");

  /** Switching sources keeps a pending picture available until saved or reset. */
  const chooseBannerSource = (source: BannerSource) => {
    setError(null);
    setBannerChoice(source);
    if (source === "colours") return;
    if ("banner" in pending && pending.banner === null) {
      setPending(({ banner: _removed, ...rest }) => rest);
    }
    if (!pending.banner && !subject.banner) {
      fileInputs.current.banner?.click();
    }
  };

  const save = async () => {
    if (saving || uploading !== null) return;
    if (cssBlocksSave) {
      setError("Fix the problems in your CSS before saving.");
      return;
    }
    // only what was changed here goes to the server
    const changes: IProfileUpdate = {};
    const text = (value: string) => value.trim() || null;
    for (const key of changedKeys) {
      if (key === "avatarShape") changes.avatarShape = draft.avatarShape;
      else if (key === "searchVisibility") changes.searchVisibility = draft.searchVisibility;
      else if (key === "messagePolicy") changes.messagePolicy = draft.messagePolicy;
      else if (key === "primaryColor" || key === "accentColor") changes[key] = draft[key];
      else changes[key] = text(draft[key]);
    }
    for (const field of Object.keys(pictureChanges) as PictureField[]) {
      changes[field] = pictureChanges[field] ? pictureChanges[field]!.mediaId : null;
    }
    if (Object.keys(changes).length === 0) return;

    setSaving(true);
    setError(null);
    try {
      if (bot) {
        const {
          displayName: _name,
          username: _handle,
          searchVisibility: _visibility,
          messagePolicy: _messages,
          ...profileChanges
        } = changes;
        const { bot: savedBot } = await api.bots.updateProfile(bot.serverId, bot.id, profileChanges);
        onBotSaved?.(savedBot);
      } else {
        await api.user.updateUserProfile(changes);
        // read the saved profile back before dropping the previews, or the
        // old pictures show in between
        await refreshUser();
      }
      profileStore.invalidate(userId);
      refresh();
      setTouched(new Set());
      setPending({});
      setBannerChoice(null);
      toast.success("Profile saved");
    } catch (saveError) {
      setError(
        toApiErrorResponse(saveError).message ||
          (bot ? "The bot's profile could not be saved. Try again." : "Your profile could not be saved. Try again."),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-8 pb-24 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_300px]">
        <fieldset disabled={!loaded || saving} className="m-0 min-w-0 space-y-8 border-0 p-0">
          {!loaded && (
            <p role="status" className="text-sm text-foreground/60">
              {loadError ? (
                <>
                  {loadError}{" "}
                  <button type="button" onClick={refresh} className="underline hover:text-foreground">
                    Try again
                  </button>
                </>
              ) : (
                `Loading ${bot ? "the bot's" : "your"} profile…`
              )}
            </p>
          )}
          {/* pictures */}
          <section className="space-y-4">
            <h3 className={SECTION_TITLE}>Pictures</h3>
            {pictureFields.map((field) => {
              const picture = currentPicture(field);
              const url = getAssetUrl(picture);
              return (
                <div key={field} className="flex items-center gap-4">
                  <div
                    className={cn(
                      "grid shrink-0 place-items-center overflow-hidden border border-foreground/10 bg-foreground/5",
                      field === "icon"
                        ? `h-16 w-16 avatar-shape-${draft.avatarShape}`
                        : field === "banner"
                          ? "h-12 w-24 rounded-lg"
                          : "h-16 w-10 rounded-lg",
                    )}>
                    {picture && isVideoMedia(picture) ? (
                      <ProfileVideo media={picture} className="h-full w-full object-cover" />
                    ) : url ? (
                      <img src={url} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <ImagePlus size={18} className="text-foreground/30" aria-hidden />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center">
                      <p className="text-sm font-medium text-foreground">{PICTURES[field].label}</p>
                      <InfoHint label={`About the ${PICTURES[field].label.toLowerCase()}`}>
                        {(bot && PICTURES[field].botHint) || PICTURES[field].hint} Up to {formatBytes(limitFor(field))}
                        {acceptsVideo(field)
                          ? "; GIFs, animated WebP and WebM video welcome."
                          : profileLimits.animatedImages
                            ? "; GIFs and animated WebP welcome."
                            : "; still images only."}{" "}
                        You can move and zoom it to fit once chosen.
                      </InfoHint>
                    </div>
                    {field === "banner" && (
                      <div
                        role="radiogroup"
                        aria-label="What the banner shows"
                        className="mt-2 inline-flex rounded-md border border-foreground/10 p-0.5">
                        {(
                          [
                            ["picture", "Picture"],
                            ["colours", "Profile colours"],
                          ] as const
                        ).map(([source, label]) => (
                          <button
                            key={source}
                            type="button"
                            role="radio"
                            aria-checked={bannerSource === source}
                            disabled={uploading !== null}
                            onClick={() => chooseBannerSource(source)}
                            className={cn(
                              "rounded px-2 py-0.5 text-xs transition-colors disabled:opacity-50",
                              bannerSource === source
                                ? "bg-foreground/15 text-foreground"
                                : "text-foreground/60 hover:text-foreground",
                            )}>
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                    {field === "banner" && bannerSource === "colours" && (
                      <p className="mt-1 text-xs text-foreground/50">
                        {draft.primaryColor || draft.accentColor
                          ? "Painted with your profile colours, set below."
                          : "Pick your profile colours below; until then it uses the default."}
                      </p>
                    )}
                  </div>
                  <input
                    ref={(element) => {
                      fileInputs.current[field] = element;
                    }}
                    type="file"
                    accept={
                      acceptsVideo(field)
                        ? "image/png,image/jpeg,image/gif,image/webp,image/avif,video/webm"
                        : "image/png,image/jpeg,image/gif,image/webp,image/avif"
                    }
                    className="hidden"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (file) choosePicture(field, file);
                    }}
                  />
                  <div
                    className={cn("flex shrink-0 gap-2", field === "banner" && bannerSource === "colours" && "hidden")}>
                    <button
                      type="button"
                      disabled={uploading !== null}
                      onClick={() => fileInputs.current[field]?.click()}
                      className="rounded-md bg-[var(--button-bg)] px-3 py-1.5 text-xs font-medium text-[var(--button-text)] hover:opacity-90 disabled:opacity-50">
                      {uploading === field ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : picture ? (
                        "Change"
                      ) : (
                        "Upload"
                      )}
                    </button>
                    {picture && (
                      <button
                        type="button"
                        aria-label={`Remove ${PICTURES[field].label.toLowerCase()}`}
                        disabled={uploading !== null}
                        onClick={() => {
                          setPending((current) => ({ ...current, [field]: null }));
                          if (field === "banner") setBannerChoice(null);
                        }}
                        className="rounded-md border border-foreground/10 px-2 py-1.5 text-foreground/70 hover:bg-foreground/10 disabled:opacity-50">
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </section>

          {/* shape */}
          <section className="space-y-3">
            <h3 className={SECTION_TITLE}>Picture shape</h3>
            <div role="radiogroup" aria-label="Picture shape" className="grid grid-cols-4 gap-2">
              {AVATAR_SHAPES.map((shape) => (
                <button
                  key={shape}
                  type="button"
                  role="radio"
                  aria-checked={draft.avatarShape === shape}
                  onClick={() => update({ avatarShape: shape })}
                  className={cn(
                    "flex flex-col items-center gap-2 rounded-lg border p-3 text-xs transition-colors",
                    draft.avatarShape === shape
                      ? "border-[var(--button-bg)] bg-foreground/10 text-foreground"
                      : "border-foreground/10 text-foreground/60 hover:border-foreground/30",
                  )}>
                  <UserAvatar user={subject} icon={currentPicture("icon")} shape={shape} size="lg" />
                  {SHAPE_LABELS[shape]}
                </button>
              ))}
            </div>
          </section>

          {/* names and bio */}
          <section className="space-y-4">
            <h3 className={SECTION_TITLE}>{bot ? "About" : "About you"}</h3>
            {bot ? (
              <p className="text-[11px] text-foreground/40">
                Its name, {bot.name}, and handle, @{bot.username}, are changed with Edit access.
              </p>
            ) : (
              // not one wrapping label: the icon is a button, and a label takes the first control inside it
              <div className="space-y-1.5">
                <span className="flex items-center">
                  <label htmlFor="profile-display-name" className="text-xs font-semibold text-foreground/70">
                    DISPLAY NAME
                  </label>
                  <InfoHint id="profile-display-name-help">
                    Shown instead of your username. Your username stays {currentUser.username}.
                  </InfoHint>
                </span>
                <input
                  id="profile-display-name"
                  aria-describedby="profile-display-name-help"
                  value={draft.displayName}
                  maxLength={MAX_DISPLAY_NAME_LENGTH}
                  placeholder={currentUser.username}
                  onChange={(event) => update({ displayName: event.target.value })}
                  className={INPUT}
                />
              </div>
            )}
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-foreground/70">TAGLINE</span>
              <input
                value={draft.pronouns}
                maxLength={MAX_PRONOUNS_LENGTH}
                placeholder={bot ? "A few words about the bot" : "A few words about you"}
                onChange={(event) => update({ pronouns: event.target.value })}
                className={INPUT}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="flex items-baseline justify-between text-xs font-semibold text-foreground/70">
                ABOUT ME
                <span className="font-normal tabular-nums text-foreground/40">
                  {[...draft.bio].length}/{MAX_BIO_LENGTH}
                </span>
              </span>
              <textarea
                value={draft.bio}
                rows={4}
                placeholder={bot ? "What the bot does, and how to use it" : "Say something about yourself"}
                onChange={(event) => update({ bio: event.target.value })}
                className={cn(INPUT, "resize-y")}
              />
            </label>
          </section>

          {!bot && (
            <section className="space-y-3">
              <div className="flex items-center">
                <h3 className={SECTION_TITLE}>Privacy</h3>
                <InfoHint>
                  Search also decides who can send you friend requests. People can still see you in shared servers and
                  existing conversations. Your status is shared with people on other instances only when you are
                  friends.
                </InfoHint>
              </div>
              <p className="text-sm text-foreground/80">Who can find you in search and send you friend requests?</p>
              <div role="radiogroup" aria-label="Who can find you in search?" className="space-y-2">
                {(
                  [
                    ["everyone", "Everyone", "Anyone can find your profile in user search."],
                    [
                      "mutual_servers",
                      "People who share a server",
                      "Only people who share at least one server with you.",
                    ],
                    ["nobody", "Nobody", "Your profile won't appear in user search."],
                  ] as const
                ).map(([value, label, description]) => (
                  <label
                    key={value}
                    className="flex items-center gap-3 rounded-lg border border-foreground/10 bg-foreground/5 p-3">
                    <input
                      type="radio"
                      name="profile-search-visibility"
                      value={value}
                      checked={draft.searchVisibility === value}
                      onChange={() => update({ searchVisibility: value })}
                      aria-label={label}
                    />
                    <span className="flex items-center">
                      <span className="block text-sm text-foreground">{label}</span>
                      <InfoHint label={`About ${label}`}>{description}</InfoHint>
                    </span>
                  </label>
                ))}
              </div>
              <p className="text-sm text-foreground/80">Who can message you?</p>
              <div role="radiogroup" aria-label="Who can message you?" className="space-y-2">
                {(
                  [
                    ["friends", "Friends", "Only your friends can start a conversation with you."],
                    [
                      "friends_of_friends",
                      "Friends of friends",
                      "Your friends, and anyone who has a friend in common with you.",
                    ],
                    ["mutual_servers", "People who share a server", "Your friends, and anyone in a server with you."],
                    ["everyone", "Everyone", "Anyone can message you."],
                  ] as const
                ).map(([value, label, description]) => (
                  <label
                    key={value}
                    className="flex items-center gap-3 rounded-lg border border-foreground/10 bg-foreground/5 p-3">
                    <input
                      type="radio"
                      name="profile-message-policy"
                      value={value}
                      checked={draft.messagePolicy === value}
                      onChange={() => update({ messagePolicy: value })}
                      aria-label={label}
                    />
                    <span className="flex items-center">
                      <span className="block text-sm text-foreground">{label}</span>
                      <InfoHint label={`About ${label}`}>
                        {description} It applies to new conversations, being added to groups and messages in a
                        one-to-one conversation; nothing already said is removed.
                      </InfoHint>
                    </span>
                  </label>
                ))}
              </div>
            </section>
          )}

          {/* colours */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center">
                <h3 className={SECTION_TITLE}>Profile colours</h3>
                <InfoHint>{bot ? "Its" : "Your"} profile is painted from one to the other.</InfoHint>
              </div>
              {(draft.primaryColor || draft.accentColor) && (
                <button
                  type="button"
                  onClick={() => update({ primaryColor: null, accentColor: null })}
                  className="flex items-center gap-1 text-xs text-foreground/50 hover:text-foreground">
                  <RotateCcw size={12} /> Use the default
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              {(
                [
                  ["primaryColor", "Primary", "#5865f2"],
                  ["accentColor", "Accent", "#eb459e"],
                ] as const
              ).map(([key, label, fallback]) => (
                <label
                  key={key}
                  className="flex items-center justify-between rounded-lg border border-foreground/10 bg-foreground/5 p-3">
                  <span className="text-sm text-foreground/80">{label}</span>
                  <span className="flex items-center gap-2">
                    <span className="font-mono text-xs uppercase text-foreground/50">{draft[key] ?? "none"}</span>
                    <input
                      type="color"
                      value={draft[key] ?? fallback}
                      onChange={(event) => update({ [key]: event.target.value.toLowerCase() })}
                      className="h-8 w-8 cursor-pointer rounded-full border border-foreground/20 bg-transparent p-0"
                      aria-label={`${label} colour`}
                    />
                  </span>
                </label>
              ))}
            </div>
          </section>

          {/* custom css */}
          <section className="space-y-3">
            <div className="flex items-center">
              <h3 className={SECTION_TITLE}>Custom CSS</h3>
              <InfoHint>
                {bot
                  ? "Style the bot's whole profile - card and full view - with your own CSS, animations included."
                  : "Style your whole profile - card, panel and full view - with your own CSS, animations included."}
              </InfoHint>
            </div>
            <ProfileCssEditor
              value={draft.customCss}
              onChange={(customCss) => update({ customCss })}
              maxBytes={profileLimits.customCss.maxBytes}
              enabled={cssEnabled}
            />
          </section>

          {!bot && (
            <section className="space-y-3">
              <h3 className={SECTION_TITLE}>Your badges</h3>
              <OwnBadgesSettings />
            </section>
          )}
        </fieldset>

        {/* preview */}
        <aside className="space-y-3 lg:sticky lg:top-0 lg:self-start">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className={SECTION_TITLE}>Preview</h3>
            <OptionTabList aria-label="Profile preview">
              {(bot ? (["card", "full"] as const) : (["card", "panel", "full"] as const)).map((surface) => (
                <OptionTab
                  key={surface}
                  selected={previewSurface === surface}
                  onClick={() => setPreviewSurface(surface)}
                  className="capitalize">
                  {surface}
                </OptionTab>
              ))}
            </OptionTabList>
          </div>
          {model && (
            <ProfileView
              key={previewSurface}
              model={model}
              surface={previewSurface}
              scope={profileScopeKey(userId, "preview")}
              forceStyles
              scrolls={previewSurface !== "card"}
              className={cn(
                "w-full border border-border bg-popover/95 shadow-xl",
                previewSurface === "card" ? "rounded-xl" : "h-[520px] rounded-xl",
              )}
            />
          )}
          <p className="text-[11px] text-foreground/40">
            {bot
              ? "This is how others see the bot, before you save."
              : "This is how others see you, before you save. Badges from a server only show to people in it."}
          </p>
        </aside>
      </div>

      <ImageCropDialog
        file={framing?.file ?? null}
        aspect={framing ? PICTURES[framing.field].aspect : 1}
        allowPadding={framing?.field === "banner"}
        shape={framing?.field === "icon" ? draft.avatarShape : undefined}
        title={framing ? `Position your ${PICTURES[framing.field].label.toLowerCase()}` : ""}
        onCancel={() => setFraming(null)}
        onConfirm={(result) => framing && void uploadFramed(framing.field, framing.file, result)}
      />

      {(dirty || uploading || error) && (
        <div
          role="status"
          className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-foreground/10 bg-popover/95 p-3 shadow-2xl glass-surface">
          <p className={cn("text-sm", error || cssBlocksSave ? "text-red-400" : "text-foreground/80")}>
            {error ??
              (uploading
                ? `Uploading ${PICTURES[uploading].label.toLowerCase()}…`
                : cssBlocksSave
                  ? "Fix the problems in your CSS below before saving."
                  : `You have unsaved changes to ${bot ? "the bot's" : "your"} profile.`)}
          </p>
          <div className="ml-auto flex shrink-0 gap-2">
            {dirty && (
              <button
                type="button"
                onClick={discard}
                disabled={saving || uploading !== null}
                className="rounded-md px-3 py-1.5 text-sm text-foreground/70 hover:text-foreground">
                Reset
              </button>
            )}
            {(dirty || uploading) && (
              <button
                type="button"
                onClick={() => void save()}
                disabled={saving || uploading !== null || cssBlocksSave}
                className="rounded-md bg-green-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50">
                {saving ? "Saving…" : "Save changes"}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
