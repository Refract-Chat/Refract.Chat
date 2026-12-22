import { useCallback, useMemo, useSyncExternalStore } from "react";
import { Alert } from "react-native";
import type { IMedia } from "@refract-chat/sdk";

import { useSession } from "../contexts/SessionContext";
import { useToast } from "../contexts/ToastContext";
import {
  attachmentDownload,
  cancelAttachmentDownload,
  saveAttachment,
  shareAttachment,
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

const reason = (caught: unknown) => (caught instanceof Error ? caught.message : undefined);

/**
 * Save an attachment to a folder the person picks, or share it, saying how it
 * went: where it was saved, or why it couldn't be. Closing the picker or
 * stopping the download says nothing.
 */
export function useAttachmentActions() {
  const { instanceUrl, token } = useSession();
  const toast = useToast();

  const save = useCallback(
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
        .catch((caught) => Alert.alert("Couldn't save that file", reason(caught)));
    },
    [instanceUrl, token, toast],
  );

  const share = useCallback(
    (media: IMedia) => {
      if (!instanceUrl) return;
      shareAttachment(instanceUrl, token, media).catch((caught) =>
        Alert.alert("Couldn't share that file", reason(caught)),
      );
    },
    [instanceUrl, token],
  );

  return useMemo(() => ({ save, share }), [save, share]);
}
