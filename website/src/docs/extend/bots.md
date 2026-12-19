# Bots

A server bot is an account that belongs to one server and signs in with a token instead of a password. It reads and sends messages, reacts, runs polls, uploads files and joins voice channels, using the same [API and SDK](api.md) as everyone else.

## Creating one

In **Server Settings → Bots**, a server owner, an administrator, or anyone with the **Create bots** permission can add a bot:

1. Choose its name and @handle.
2. Give it roles, and optionally a ceiling on its privileges. The preview shows exactly what it will be able to see and do in each channel.
3. Copy the token. **It's shown once**, so put it straight into your runtime's secret store.

Its roles, private-channel access and channel overrides apply like anyone's, and the ceiling caps them further. The people who manage a bot can also style its profile (tagline, bio, picture, colours) like their own.

### In a server on another instance

If you're a member of a server that lives on another instance, and your roles there include **Create bots**, you manage its bots from your own instance in the same place. The bot itself is an account on the server's instance, so:

- its token works only there. Point `url` at that instance, not yours; the app shows the address beside the token.
- its @handle is taken or free on that instance.
- its access follows your standing in that server, as described under [Tokens](#tokens), and is also suspended if that instance stops federating with yours.

A bot is marked **BOT** wherever it appears, on every instance that has members in its server, so nobody mistakes it for a person.

## What a bot can and can't do

- **It can** find its server (`GET /api/v1/server/list` lists only that one), read the server and its channels, send, edit and react to messages, run polls, upload attachments to a channel, read the audit log if permitted, and join voice channels.
- **It can't** use direct messages, receive friend requests, change account settings, administer the server, or manage other bots.

## A minimal bot

Install the SDK with `npm install @refract-chat/sdk`, then:

```ts
import { ApiService, SocketEventType, SocketManager } from "@refract-chat/sdk";

const url = "https://chat.example.com";
const token = process.env.REFRACT_BOT_TOKEN!;

const api = new ApiService();
api.setBaseURL(`${url}/api/v1`);
api.setToken(token);

const { user: me } = await api.auth.getCurrentUser();

const socket = new SocketManager();
socket.on(SocketEventType.CHANNEL_MESSAGE_ADDED, async ({ message }) => {
  // answer mentions, but never itself
  if (message.createdBy === me.id || !message.mentionDirectUserIds?.includes(me.id)) return;

  await api.message.sendMessage({
    channelId: message.channelId,
    content: "Hey! Thanks for the mention.",
    mediaIds: [],
    replyToMessageId: message.id,
  });
});
socket.ensureConnected(url, token);
```

The repository has a fuller, runnable version in `sdk/examples/server-bot.mjs`. Give it `REFRACT_URL`, `REFRACT_SERVER_ID`, `REFRACT_BOT_TOKEN` and `REFRACT_CHANNEL_ID`, and it posts a startup message to that channel, then reacts to and answers mentions. It needs **View channels**, **Send messages** and **Add reactions** there.

To attach a file, upload it with `api.media.uploadMediaFile`, giving the `channelId` it will be sent to: the file is bound to that channel, and uploading needs **Upload files**.

## Tokens

- A token lasts **90 days**, unless the instance sets another length (`servers.botTokenDays`).
- **Regenerating** it invalidates the old one straight away. **Disabling** the bot revokes it; enable the bot and regenerate a token to bring it back.
- A bot's access also depends on the person who approved it. If they leave the server or lose the authority to grant that access, the bot is **suspended** until an administrator reviews it and regenerates its token.

## Managing bots

People manage bots with their own sign-in, through `api.bots`. A bot token can't.

| Method                                                                                                                      | What it does                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list(serverId)`                                                                                                            | The server's bots, each with its `status` and `statusReason` and who approved its access, and the current creation limits. Counts include disabled and expired bots |
| `create(serverId, input)`, `update(serverId, botId, input)`                                                                 | Add or change a bot. A handle in use answers `409 username_taken`                                                                                                   |
| `preview(serverId, { roleIds, serverPermissionMask, channelPermissionMask })`                                               | What a bot with that access could do in each channel the caller can see, private-channel rules and explicit denials included                                        |
| `checkUsername(serverId, username, botId?)`                                                                                 | Whether a handle is free; pass `botId` when renaming that bot                                                                                                       |
| `updateProfile(serverId, botId, changes)`, `uploadAvatar(serverId, botId, file, filename)`, `removeAvatar(serverId, botId)` | The bot's profile, styled like a person's. Its pictures are pending media the caller uploaded with `api.media.uploadMediaFile`                                      |
| `rotateToken(serverId, botId)`, `remove(serverId, botId)`                                                                   | A new token, which invalidates the old one; deleting the bot                                                                                                        |

A bot's handle is a username like anyone's, unique on the instance ignoring case. Left out when creating one, it's made from the name (`Rain Bot` becomes `Rain_Bot`, numbered if taken).

## Voice

Bots join calls exactly as people do. `api.live.getLivekitToken(voiceChannelId)` returns a `serverUrl` and `participantToken` to pass to the LiveKit client for your runtime, plus an `encryptionKey` when the call is [end-to-end encrypted](../configure/livekit.md#end-to-end-encryption). The SDK doesn't include a media client.

Joining needs **View channel** and **Connect**. A bot in a call hears and sees what everyone else does, and needs **Speak**, **Video** and **Share screen** to publish those. It can't moderate other people in the call. Regenerating, disabling or deleting the bot removes it from calls. As for people, the tokens LiveKit refreshed for it are revoked when it is removed (see [Removing people from calls](../configure/livekit.md#removing-people-from-calls)).

A bot that doesn't listen can say so with `api.live.setVoiceState(voiceChannelId, { isMuted: false, isDeaf: true })` once it's in the call. Unlike a person, a deafened bot isn't shown as muted, so it can play audio while deafened.

## Limits

Bot tokens have rate limits of their own, per bot:

| What               | Per minute |
| ------------------ | ---------- |
| API reads          | 120        |
| API writes         | 60         |
| Attachment uploads | 10         |
| Voice tokens       | 30         |
| Socket connections | 30         |
| Socket messages    | 120        |

All the bots in one server share ten times each allowance. Over a limit, requests answer `429`: back off and retry.

People managing bots have limits of their own, per person and server: 20 bots created and 60 tokens regenerated an hour, 120 reads and previews and 60 other changes a minute. A whole server allows 100 creations and 500 regenerations an hour, and 1,200 reads and 600 changes a minute.

An instance allows 50 bots per server and 10 per creator by default, set by `servers.botsPerServer` and `servers.botsPerCreator` in the [instance settings](../configure/app-config.md#servers-and-messages).
