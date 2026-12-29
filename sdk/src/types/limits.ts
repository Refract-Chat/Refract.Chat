/** Shared limits used by API validation and client inputs. */
export const MAX_SERVER_NAME_LENGTH = 128;
export const MAX_SERVER_DESCRIPTION_LENGTH = 500;
/** Common name limit for roles, channel categories and emoji packs. */
export const MAX_NAME_LENGTH = 64;
export const MAX_NICKNAME_LENGTH = 32;
export const MAX_STATUS_MESSAGE_LENGTH = 128;
/** One standard emoji beside the status message; a flag or a skin-toned family runs to several code units. */
export const MAX_STATUS_EMOJI_LENGTH = 10;

/** Default and maximum number of messages in one history page. */
export const MESSAGE_PAGE_SIZE = 100;

/** Linear playback gain in percent, where 100 is unchanged. */
export const MAX_VOLUME_PERCENT = 400;
export const MIN_VOLUME_PERCENT = 0;
export const DEFAULT_VOLUME_PERCENT = 100;
export const VOLUME_STEP_PERCENT = 5;
/** Global microphone/output/kind levels attenuate; only individual remote sources can be boosted. */
export const MAX_MASTER_VOLUME_PERCENT = 100;
/** Native and browser sound players accept attenuation, without call-signal amplification. */
export const MAX_SOUND_VOLUME_PERCENT = MAX_MASTER_VOLUME_PERCENT;
export const MAX_NOTICE_LENGTH = 1000;
export const MAX_BAN_NOTE_LENGTH = 2000;

export const MIN_CUSTOM_EMOJI_NAME_LENGTH = 2;
export const MAX_CUSTOM_EMOJI_NAME_LENGTH = 32;
export const MAX_EMOJI_PACK_NAME_LENGTH = MAX_NAME_LENGTH;
/** Emoji decoding formats; independent of configurable attachment/image defaults. */
export const EMOJI_IMAGE_EXTENSIONS: readonly string[] = ["png", "jpg", "jpeg", "gif", "webp"];

export const MAX_GIF_QUERY_LENGTH = 50;
export const MIN_GIF_PAGE_SIZE = 8;
export const MAX_GIF_PAGE_SIZE = 50;
export const DEFAULT_GIF_PAGE_SIZE = 24;
export const MAX_GIF_PAGE = 100;

/** Input safety ceilings, before profile media is cropped or transcoded. */
export const MAX_PROFILE_IMAGE_DIMENSION = 8192;
export const MAX_PROFILE_IMAGE_PIXELS = 64 * 1024 * 1024;
export const MAX_PROFILE_VIDEO_DIMENSION = 4096;
