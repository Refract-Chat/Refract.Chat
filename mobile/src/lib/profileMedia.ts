import * as ImagePicker from "expo-image-picker";

import { api, DEFAULT_IMAGE_EXTENSIONS, type IMedia, type IMediaType } from "@refract-chat/sdk";

import type { PickedFile } from "./attachments";
import { formatBytes } from "./media";

export interface PendingProfilePicture {
  mediaId: number;
  preview: IMedia;
}

const IMAGE_MIME_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
};

/** Pick one picture, using the exported format rather than the original library filename. */
export async function pickProfilePicture(): Promise<PickedFile | null> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: false,
    quality: 0.9,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  });
  if (result.canceled || !result.assets[0]) return null;
  const asset = result.assets[0];
  const extension =
    /\.([a-z0-9]+)$/i.exec(asset.uri)?.[1].toLowerCase() ??
    asset.mimeType?.split("/")[1]?.replace("jpeg", "jpg") ??
    "jpg";
  const stem = asset.fileName?.replace(/\.[^.]*$/, "") || `profile-${Date.now()}`;
  return {
    uri: asset.uri,
    name: `${stem}.${extension}`,
    mimeType: IMAGE_MIME_TYPES[extension] ?? asset.mimeType ?? "image/jpeg",
    isImage: true,
  };
}

/** Pending pictures stay local in the preview until the enclosing settings are saved. */
export async function uploadProfilePicture(
  file: PickedFile,
  mediaType: IMediaType,
  maxBytes: number,
  imageExtensions: readonly string[] = DEFAULT_IMAGE_EXTENSIONS,
  isCurrent: () => boolean = () => true,
): Promise<PendingProfilePicture> {
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1].toLowerCase();
  if (!file.isImage || !extension || !imageExtensions.includes(extension)) {
    throw new Error(`Choose a supported picture: ${imageExtensions.join(", ")}.`);
  }
  const fetched = await (await fetch(file.uri)).blob();
  // Reading a large local picture may outlive its settings screen or sign-in.
  if (!isCurrent()) throw new Error("This upload was cancelled.");
  if (!fetched.size) throw new Error("This picture is empty. Choose another picture.");
  if (fetched.size > maxBytes) throw new Error(`Choose a picture smaller than ${formatBytes(maxBytes)}.`);
  const blob = new Blob([fetched], { type: file.mimeType });
  const { media } = await api.media.uploadMediaFile({ mediaType, file: blob, filename: file.name });
  return {
    mediaId: media.id,
    preview: {
      guid: media.guid,
      url: file.uri,
      filename: file.name,
      extension,
      size: blob.size,
      createdAt: null,
    },
  };
}
