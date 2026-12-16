import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import * as Sharing from "expo-sharing";

import {
  api,
  DEFAULT_ATTACHMENT_EXTENSIONS,
  DEFAULT_MAX_FILE_SIZE_BYTES,
  MediaType,
  type IMedia,
  type IUploadLimits,
} from "@refract-chat/sdk";

import type { PendingAttachment } from "../hooks/useChannelMessages";
import { clearAttachmentPreviews, formatBytes, keepUploadedPicture, resolveMediaUrl } from "./media";
import { clearAccountCaches, type AccountOwner } from "./diskCache";

/** a file picked on the device, not yet uploaded */
export interface PickedFile {
  uri: string;
  name: string;
  mimeType: string;
  isImage: boolean;
}

/** A file the instance wouldn't take, refused before uploading it. */
export class UploadRefused extends Error {}

const MAX_PICKED = 10;

// what the bytes are once picked, which a photo's original name can't be trusted for
const MIME_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
};

function extensionOf(name: string): string | null {
  const match = /\.([a-z0-9]+)$/i.exec(name);
  return match ? match[1].toLowerCase() : null;
}

function pickedMediaFile(asset: ImagePicker.ImagePickerAsset, index: number): PickedFile {
  const isVideo = asset.type === "video";
  // the file picked is what was written out, whatever the original was called:
  // Android re-encodes a HEIC photo to JPEG and keeps its .heic name
  const extension =
    extensionOf(asset.uri) ?? asset.mimeType?.split("/")[1]?.replace("jpeg", "jpg") ?? (isVideo ? "mp4" : "jpg");
  const stem = asset.fileName?.replace(/\.[^.]*$/, "") || `${isVideo ? "video" : "photo"}-${Date.now()}-${index}`;
  const mimeType = MIME_TYPES[extension] ?? asset.mimeType ?? (isVideo ? "video/mp4" : "image/jpeg");
  return { uri: asset.uri, name: `${stem}.${extension}`, mimeType, isImage: !isVideo };
}

/** Take a photo, requesting camera access only when this action is chosen. */
export async function takePhoto({ smaller = false }: { smaller?: boolean } = {}): Promise<PickedFile[]> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) {
    throw new Error("Allow camera access in your device settings to take a photo.");
  }
  const result = await ImagePicker.launchCameraAsync({
    mediaTypes: ["images"],
    quality: smaller ? 0.6 : 0.9,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  });
  if (result.canceled) return [];
  return result.assets.map(pickedMediaFile);
}

/**
 * Photos and videos from the library. Resolves to none if the picker was closed.
 *
 * iOS hands photos over as they were taken unless asked otherwise, which for
 * an iPhone means HEIC, and videos as QuickTime; neither is an attachment
 * type, and few browsers can show them. Asking for the compatible
 * representation gets JPEG, and the export preset an MP4.
 */
export async function pickMedia({ smaller = false }: { smaller?: boolean } = {}): Promise<PickedFile[]> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images", "videos"],
    allowsMultipleSelection: true,
    selectionLimit: MAX_PICKED,
    // never 1: at full quality Android copies a HEIC photo's bytes as they are
    quality: smaller ? 0.6 : 0.9,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
    videoExportPreset: ImagePicker.VideoExportPreset.H264_1920x1080,
  });
  if (result.canceled) return [];
  return result.assets.map(pickedMediaFile);
}

/** Any file, from the system's document picker. */
export async function pickDocuments(): Promise<PickedFile[]> {
  const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
  if (result.canceled) return [];
  return result.assets.slice(0, MAX_PICKED).map((asset) => {
    const mimeType = asset.mimeType ?? "application/octet-stream";
    return { uri: asset.uri, name: asset.name, mimeType, isImage: mimeType.startsWith("image/") };
  });
}

/**
 * Upload a picked file as a pending message attachment, ready to be sent
 * with a message by its id. Bytes go up directly rather than as base64 JSON,
 * so large files don't run into the JSON request limit.
 *
 * The instance's own rules are checked first (as the web client does), so a
 * file it would refuse says why rather than failing after a long upload.
 */
export async function uploadAttachment(
  file: PickedFile,
  // whose cache keeps the picture just sent; none, and it is fetched back like any other
  owner: AccountOwner | null,
  limits?: IUploadLimits | null,
): Promise<PendingAttachment> {
  const allowed = limits?.attachmentExtensions ?? DEFAULT_ATTACHMENT_EXTENSIONS;
  const extension = extensionOf(file.name);
  if (!extension || !allowed.includes(extension)) {
    throw new UploadRefused(`${file.name} has an unsupported file type. Allowed types: ${allowed.join(", ")}.`);
  }

  const fetched = await (await fetch(file.uri)).blob();
  const maxBytes = limits?.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES;
  if (fetched.size === 0) throw new UploadRefused(`${file.name} is empty. Choose a file with content.`);
  if (fetched.size > maxBytes) {
    throw new UploadRefused(`${file.name} exceeds the ${formatBytes(maxBytes)} limit per file. Choose a smaller file.`);
  }

  // the picker knows the type better than a file:// fetch does
  const blob = new Blob([fetched], { type: file.mimeType });
  const response = await api.media.uploadMediaFile({
    mediaType: MediaType.MESSAGE_ATTACHMENT,
    file: blob,
    filename: file.name,
  });
  if (file.isImage && owner) {
    // only a head start: the sent message fetches the picture itself if this didn't work
    await keepUploadedPicture(owner, file.uri, response.media.url, extension).catch((caught) =>
      console.warn("couldn't keep the uploaded picture", caught),
    );
  }
  const media: IMedia = {
    guid: response.media.guid,
    // the file on this phone until the message is sent: the instance won't
    // serve a pending upload, so the composer and the sending bubble show this
    url: file.uri,
    filename: file.name,
    extension,
    size: blob.size,
    createdAt: null,
  };
  return { id: response.media.id, media };
}

const sharedFolder = () => new Directory(Paths.cache, "attachments");

/**
 * Fetch an attachment with the session (instance-hosted attachments are only
 * served to members) and hand it to the system share sheet, to open or save.
 */
export async function openAttachment(instanceUrl: string, token: string | null, media: IMedia): Promise<void> {
  const url = resolveMediaUrl(instanceUrl, media.url);
  if (!url) throw new Error("This attachment has no address.");
  const folder = sharedFolder();
  folder.create({ idempotent: true, intermediates: true });
  const name = (media.filename || url.split("/").pop() || "attachment").replace(/[^\w.\- ]+/g, "_");
  const headers = token && url.startsWith(`${instanceUrl}/`) ? { Authorization: `Bearer ${token}` } : undefined;
  const file = await File.downloadFileAsync(url, new File(folder, name), { headers, idempotent: true });
  if (!(await Sharing.isAvailableAsync())) throw new Error("Sharing isn't available on this device.");
  await Sharing.shareAsync(file.uri, { dialogTitle: media.filename ?? undefined });
}

/**
 * Remove every attachment this phone fetched, shown or shared, and everything
 * else kept for the account (lib/diskCache), when it signs out: they were only
 * ever served to that account.
 */
export function clearAttachmentFiles() {
  try {
    clearAttachmentPreviews();
    clearAccountCaches();
    const shared = sharedFolder();
    if (shared.exists) shared.delete();
  } catch (caught) {
    // the system clears the cache eventually; signing out mustn't wait on it
    console.warn("couldn't clear attachment files", caught);
  }
}
