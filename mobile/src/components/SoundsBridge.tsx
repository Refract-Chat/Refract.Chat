import { useEffect } from "react";

import { usePreferences } from "../contexts/PreferencesContext";
import { useSession } from "../contexts/SessionContext";
import { useData } from "../contexts/DataContext";
import { useToast } from "../contexts/ToastContext";
import { useCallSounds } from "../hooks/useCallSounds";
import { useMessageSounds } from "../hooks/useMessageSounds";
import { useStreamViewerReporting } from "../hooks/useStreamViewerReporting";
import { appAudio } from "../lib/appAudio";
import { notificationVolume } from "../lib/sounds";
import { previewText } from "../lib/messageContent";
import { navigationRef } from "../navigation/ref";

/** The web's app sounds on the phone, at the notification volume set on the account. */
export function SoundsBridge(): null {
  const { user } = useSession();
  const { preferences } = usePreferences();
  const { displayName, findChannel } = useData();
  const { show } = useToast();
  const volume = notificationVolume(preferences.notificationVolume);

  useEffect(() => appAudio.prepare(), []);
  useEffect(() => appAudio.setVolume(user?.activeStatus === "dnd" ? 0 : volume), [volume, user?.activeStatus]);
  useCallSounds();
  useMessageSounds((message, serverId) => {
    const authorId = message.createdBy ?? message.author?.id;
    const author = authorId ? displayName(authorId, serverId, message.author) : "New message";
    const channel = findChannel(message.channelId);
    show({
      id: `message:${message.id}`,
      title: serverId !== null && channel?.name ? `${author} · ${channel.name}` : author,
      description:
        previewText(message.content, (mention) =>
          mention.type === "user" && mention.id ? `@${displayName(mention.id, serverId)}` : `@${mention.type}`,
        ) || (message.media?.length ? "Sent an attachment" : "New message"),
      icon: "message-circle",
      actionLabel: "Open chat",
      onPress: () => {
        if (navigationRef.isReady())
          navigationRef.navigate("Channel", { channelId: message.channelId, serverId, jumpTo: message.id });
      },
    });
  });
  useStreamViewerReporting();
  return null;
}
