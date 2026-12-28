import { useCallback, useSyncExternalStore } from "react";
import { Alert } from "react-native";
import type { IMedia } from "@refract-chat/sdk";

import { useSession } from "../contexts/SessionContext";
import { useToast } from "../contexts/ToastContext";
import {
  attachmentDownload,
  cancelAttachmentDownload,
  saveAttachment,
  subscribeDownloads,
  type AttachmentDownload,
} from "../lib/attachmentDownloads";

/** The download under way for this attachment, if there is one. */
export function useAttachmentDownload(guid: string | null | undefined): AttachmentDownload | null {
  return useSyncExternalStore(subscribeDownloads, () => (guid ? attachmentDownload(guid) : null));
}

/** Ask before stopping a download, which may have been running a while. */
export function confirmStopDownload(media: Pick<IMedia, "guid" | "filename">) {
  Alert.alert("Stop downloading?", media.filename ?? undefined, [
    { text: "Keep downloading", style: "cancel" },
    { text: "Stop", style: "destructive", onPress: () => cancelAttachmentDownload(media.guid) },
  ]);
}

/**
 * Save an attachment to a folder the person picks, saying where it was saved,
 * or why it couldn't be. Closing the picker or stopping the download says
 * nothing.
 */
export function useSaveAttachment() {
  const { instanceUrl, token } = useSession();
  const toast = useToast();

  return useCallback(
    (media: IMedia) => {
      if (!instanceUrl) return;
      saveAttachment(instanceUrl, token, media)
        .then((saved) => {
          if (!saved) return;
          toast.show({
            id: `saved-${media.guid}-${Date.now()}`,
            icon: "download",
            title: `Saved ${saved.name}`,
            description: saved.folder ? `In ${saved.folder}.` : "In the folder you chose.",
          });
        })
        .catch((caught) =>
          Alert.alert("Couldn't save that file", caught instanceof Error ? caught.message : undefined),
        );
    },
    [instanceUrl, token, toast],
  );
}
