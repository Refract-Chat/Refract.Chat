# What your instance exposes

What someone could collect from your instance, with or without a special app or script, and how to limit it. Anything a person can see in the app, a script signed in as them can save.

## Who can see what

| Who                                      | What they can get                                                                                                                                                                                                                       |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Anyone**, without an account           | The web app, the instance's details (address, sign-in methods, limits), and pictures such as avatars, banners and emoji if they have the address. With federation on, the instance's public key. Nothing lists your accounts or servers |
| **Anyone with an account**               | People they search for and may find, and profiles: name, pictures, about me, badges, and what the two of you share. What an invite code leads to: the server's name, description, pictures, member count and who made the invite        |
| **A member of a server**                 | Its member list, with roles and status. Every channel they can see, with its full history and files, and who is in its calls                                                                                                            |
| **Someone in a direct message or group** | Everything said in it, unless they cleared it                                                                                                                                                                                           |
| **You, running it**                      | Everything in the database, messages included: they aren't end-to-end encrypted. Calls are, by default                                                                                                                                  |

Registration is open to anyone until you change it, so treat "anyone with an account" as the public.

Status is shown only to friends, and to people on the same instance who share a server or conversation. [Bots](../extend/bots.md) see only the server they belong to, as their roles allow.

## Other instances

[Federation](../extend/federation.md) is off until you turn it on. Once on, a new instance waits for an admin's approval unless the allow list names it.

Another instance can look up your people as their search setting allows, and gets whatever its own people can see here:

- **Friends:** their name, pictures and profile text, and their status.
- **Servers:** once one of its people joins, the server's details, roles and members, and the messages and files in every channel they can see, as they are sent.
- **Conversations:** everything in one its people are part of.

It keeps copies, and its operator can read them. Deleting a message or banning someone tells that instance, but can't make it comply. One member from a hostile instance is enough to copy everything that member can see.

## IP addresses

- **Calls** connect people's apps straight to LiveKit, which sees their address. In a call on another instance, that instance's LiveKit sees it. So may the [STUN servers](../configure/livekit.md#stun), Google's by default.
- **GIFs** load from their provider, and **maps** from OpenStreetMap.
- Files and pictures from other instances come through yours, so the other instance sees yours.

## Locking it down

| To limit                  | Do this                                                                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who can have an account   | Set `auth.registrationPolicy` to invite-only or closed, or turn on `auth.adminApprovalRequired` ([sign-in settings](../configure/app-config.md#sign-in-and-registration)) |
| Other instances           | Leave federation off, list the ones you trust in `federation.allowedInstances`, or keep `federation.approvalRequired` on                                                  |
| Who can find someone      | Their own choice: Settings → Profile, **Who can find me in search**, which also decides who can send them friend requests                                                 |
| Who can message someone   | Their own choice: Settings → Profile, **Who can message me** (friends by default)                                                                                         |
| What members can copy     | Private channels, and roles without **View channels**                                                                                                                     |
| How fast it can be copied | [Request limits](../configure/app-config.md#request-limits). Media has none until you set `rateLimits.mediaRequestsPerMinute`                                             |
| Someone already doing it  | Ban the account, its address or its instance                                                                                                                              |

Request limits slow copying down, but don't prevent it. Media refuses to load on other websites, which stops people embedding it, not downloading it.
