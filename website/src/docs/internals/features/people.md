# People

Friends, blocking, and the settings each person keeps about someone else. Profiles are in [Profiles and badges](profiles-and-badges.md).

## Friends and blocking

- **Friends** send and accept requests (`backend/src/services/friendship.ts`). A request reaches only someone whose "Who can find me" lets the asker find them, and is otherwise answered as if there were nobody. Invite cards to a server go only to friends, so an invite can't be used to message a stranger; anyone else joins with an invite link.
- **Who can message me** (`Users.messagePolicy`) decides who can start a one-to-one conversation with you, add you to a group, and send to you in a one-to-one conversation:
  - **Friends** (the default): only your friends.
  - **Friends of friends**: also anyone who has an accepted friend in common with you.
  - **People who share a server**: also anyone in a server with you.
  - **Everyone**.

  Friends can always message you. In a one-to-one conversation it works like a block: messages, reactions, poll votes, buzzes and calls from someone who doesn't qualify are refused (`ChannelService.messagingRefusal`), nothing is removed, and the conversation list says why (`messagingRefusal`) so the composer can too. Groups aren't checked: only the person adding you must qualify, and once you're in, you can talk with everyone there, friends or not. Profiles carry `canMessage`, so the apps offer the friend actions instead.

- **Blocking** works both ways, and both people's apps are told at once. It closes one-to-one conversations to messages, reactions, poll votes and buzzes, and refuses calls. Settings → Account → Blocked Users lists and unblocks.
- **Across instances**, each person's own instance decides: before a conversation, a message in a conversation held here, or a friend request reaches someone elsewhere, their instance is asked (see [Federation](../federation-protocol.md)), and its refusal is the sender's error.

## Per-person settings

Each person can keep settings about someone else, stored only while one is set (`UserPeerSettings`, `backend/src/services/userPeerSetting.ts`):

| Setting | What it does                                                                                                                          |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Status  | Shows that person a different status from your real one (`maskedStatus`)                                                              |
| Mute    | Holds back their notifications and buzzes (`isMuted`), or only their soundboard (`soundboardMuted`)                                   |
| Volume  | How loud they play, 0 to 400%, kept apart for when they call from a desktop and from a phone (`volumePercent`, `mobileVolumePercent`) |
| Note    | A private note of up to 256 characters, shown on their profile to you alone                                                           |
| Tags    | Up to 10 labels of 24 characters, such as "spam" on someone blocked                                                                   |

A phone's microphone is far louder than a headset's, so the mobile volume starts at 100% rather than copying the desktop one.
