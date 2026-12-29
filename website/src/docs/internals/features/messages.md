# Messages

What happens in a conversation: messages, mentions, commands, polls and GIFs. Who may do what is decided by [permissions](../backend/permissions.md).

## Messages

- **Reactions**: unicode or custom emoji, with `add_reactions`. A message holds up to `servers.maxDistinctReactions` different ones (20 by default).
- **Replies and forwards** point at another message. A reply whose original is deleted says so. A forward copies the content and attachments, and needs the destination channel's permissions.
- **Edits and deletes**: the author edits; the author or anyone with `manage_messages` deletes. Pinning needs `manage_pins`.
- **Markdown** is a subset (code, bold, italic, underline, strikethrough, spoilers, quotes), rendered as React elements, never HTML (`frontend/src/lib/messageMarkdown.ts`). A backslash keeps a mark, or a whole code fence, as typed; an escaped block needs one before each of its two fences.
- **Attachments** play in place when the browser can decode them (`frontend/src/components/media/`). What may be uploaded is `uploads.attachmentExtensions`.
- **After a reconnect**, open conversations fetch their newest page and fold in what changed meanwhile (`frontend/src/lib/messageCatchUp.ts`).

## Mentions

- `@` in the composer picks everyone, the channel, a role or a person. People and roles are stored as ID tokens (`<@user:2>`, `<@role:5>`), so renames don't break them.
- The backend works out who a message mentions when it's sent or edited, from who can see the channel (`backend/src/services/mention.ts`). `mention_everyone` and `mention_roles` gate the broad ones, and [notification settings](notifications.md) decide what each person is told.

## Commands

Slash commands need `use_slash_commands` (`frontend/src/lib/slashCommands.ts`).

- **`/! message`** sends an urgent message. Until the recipient reads it, a banner stays up and reminds them every 30 seconds, on every device, whatever their mutes.
- **`/buzz`** shakes the other people's windows in a private conversation. It's refused in server channels, across a block and from a muted person, and limited per sender and channel by `servers.buzzCooldownSeconds` (60 by default). `servers.buzzEnabled` turns it off.

## Polls

- Polls go in server text channels and group conversations of three or more. A poll has two to eight answers, allows one or several each, and closes within 30 days.
- Posting needs `send_messages` and `create_polls`; voting needs `add_reactions`. Votes are anonymous. Results stay hidden until you've voted or voting has closed. The creator, or anyone with `manage_messages`, can close a poll early.
- `normalizePollInput` in the SDK checks a poll the same way in the dialog and on the server (`backend/src/services/poll.ts`).

## GIFs

- The picker searches KLIPY and gifgooder through the instance (`/api/v1/gifs/search`, `/trending`), so their keys stay on the server. It appears when `gifs.enabled` is on and a provider has its key: `gifs.klipyApiKey`, or `gifs.gifgooderUrl` with `gifs.gifgooderToken`.
- A GIF is a token in the message text, not an attachment: `<gif:klipy/<path>:<w>x<h>>`, or `<gif:gifgooder@<host>/<path>:<w>x<h>>`. It holds a path, never a URL, and clients load it straight from the provider's media host.
- In a message, a GIF plays five times and stops. Turning off **Autoplay GIFs** (Settings → Accessibility, the `autoplayGifs` preference) keeps them still until hovered. An instance with its own `CSP_DIRECTIVES` should allow `https://static.klipy.com` in `connect-src`, or GIFs fall back to stopping after 15 seconds.

## Private conversations

- **Groups** hold up to 25 people. **Add people** either adds them with the history, which turns a direct message into a group, or starts a new group without it.
- **Leaving**: anyone can leave a conversation. The last member to leave can delete it, with its messages and unshared uploads.
- **Deleting a conversation for yourself** hides everything said so far from you alone (`clearedAt` on your membership); the others keep it.
