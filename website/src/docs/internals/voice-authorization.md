# Voice authorisation and revocation

Refract.Chat controls ongoing voice permissions through the LiveKit server API. The browser leaving a call is an additional user interface response, not the security control.

## Access lifecycle

1. An authenticated application session requests a voice token. The backend checks current membership, account status and channel permissions. The resulting entry token expires after 30 seconds, identifies its persisted `LIVEKIT` authorisation, and initially grants no subscription, publication or data publication.
2. The signed `participant_joined` webhook checks that authorisation, its parent `SESSION`, the account and fresh channel permissions. It confirms the current participant SID so that an old webhook cannot authorise a replacement connection using the same identity. Only then does the backend enable the allowed media sources. The client waits for subscription permission before capturing its microphone.
3. Role, membership and channel permission changes trigger reconciliation. Removing `view_channel` or `connect` removes the participant. Updating publication permissions unpublishes prohibited sources while preserving still-permitted tracks. This relies on LiveKit's `SetPermission` removing tracks per source, as it does in the 1.14 release the compose files use.
4. Account, password and application session revocation invalidate the related voice authorisations. Revoking one application session preserves an unrelated valid session using the same user identity.
5. Every API server starts reconciliation at startup and then approximately every ten seconds. It queries actual LiveKit rooms, independently of Redis presence, to repair missed webhooks and enforce parent-session expiry. This interval is a scheduling cadence, not a hard latency guarantee; provider outages and API latency extend it.

A person holds one call at a time. When a join is authorised, an older connection of the same identity in any other room on this voice server is removed, with its voice authorisation, and that device is told it joined elsewhere (`LivekitRoomService.endOtherCalls`). The newest join wins, by LiveKit's own join time, so a webhook that arrives late cannot end the call the person has since moved to; the reconcile loop applies the same rule from the rooms LiveKit lists, for a join whose webhook was missed. This is a convenience rule rather than an access control: it does not reach a call held on another instance's voice server, and bots are exempt.

Server bots follow the same lifecycle with their `BOT` credential as the parent instead of a `SESSION`, limited to voice channels of their own server, and never granted data publication. Regenerating, disabling or deleting the bot revokes that parent like a logout, and the approving human losing authority reconciles the bot's calls too. Their [refreshed tokens](#refreshed-tokens) are revoked as people's are.

Direct messages and group chats have no roles. Their permissions are fixed by membership (`privateChannelPermissions` in the SDK, used by the backend and both clients). Every member may connect, speak, use their camera and share their screen. Only the member who started the conversation (`ADMIN`) may also manage its messages and pins.

The short entry-token expiry does not terminate an already authorised call. Ongoing access is tied to the application's parent session and current permissions. LiveKit refreshes participant tokens independently.

## Failure and recovery

`VoiceEnforcements` stores pending removals, room deletion and reconciliation. Jobs survive process restart. Failed attempts retry with backoff capped at one minute; startup also processes pending work.

An unconfirmed moderation disconnect returns HTTP 503 with a message explaining that retry is pending. Saved access changes remain in effect. A failed provider request is not reported as a successful removal. Credential changes that have already committed remain successful while their persisted voice revocations are retried; an unavailable media provider must not cause a consumed password-reset link to appear reusable. Delayed removal jobs check the current connection and authorisation before affecting a subsequently authorised session.

The LiveKit webhook must reach the configured backend webhook listener, using the configured webhook signing key. A new entry token can't receive or publish media until the webhook or periodic reconciliation authorises it.

Monitor pending job count, oldest job age, LiveKit API failures and webhook delivery failures. Do not suppress an increasing queue as an ordinary client error. Keep LiveKit debug logs disabled in production: debug signalling logs can contain refreshed access tokens.

## Refreshed tokens

LiveKit gives each participant a token of its own, at admission, every five minutes and on any permission change. It is valid for ten minutes and carries the media permissions already granted, so the entry token's short life doesn't limit it.

With LiveKit's `token_revocation` on (LiveKit 1.14 and later, in the shipped configuration), removing someone revokes every token LiveKit gave them for that room, and a permission change revokes those issued before it. The backend passes the removal time (`revokeTokenTs`), so no token issued before the removal survives; without it LiveKit would let one from the last minute through. A token the backend issues afterwards, to someone allowed back, is unaffected. If LiveKit refuses the time because the clocks differ by over a minute, the backend removes the person without it and logs a warning.

Without `token_revocation`, a removed person, or bot, holding a refreshed token can rejoin until the webhook check or the reconcile loop removes them again, and each rejoin gets them another token. While the backend can't reach LiveKit, nobody can be removed at all.

## Tests

`backend/tests/services/voice-enforcement.test.ts` covers pending entry grants, source revocation, connection revocation, parent-session expiry, replay rejection, durable retries, missed presence events, stale webhook SIDs, scoped logout and stale removal jobs. The voice move, moderation and token API tests exercise the same paths.
