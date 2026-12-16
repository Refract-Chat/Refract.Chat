# Federation

Federation lets people on different Refract.Chat instances be friends, message and call each other, and join each other's servers. It's off by default.

This page is for running it. [What your instance exposes](../install/exposure.md#other-instances) covers what other instances learn, and [Federation protocol](../internals/federation-protocol.md) how it works underneath.

## How it works

- **An instance is its domain** (`BASE_DOMAIN`), and people are found by address: `alice@chat.example.com`.
- **People sign in only at home.** Their instance vouches for them to others, signing every request with its own key.
- **Whatever is made on an instance belongs to it.** Only that instance changes a server, channel or message made there. Others keep copies, and ask it for changes.
- **Roles apply to everyone.** Visiting members are bound by the server's permissions like anyone else.
- **Calls** use the LiveKit of the instance that owns the server. A direct or group call uses the one the caller picks.

Instances find each other at `https://<domain>/.well-known/refract.json`, which gives an instance's public key. Yours remembers the first key it sees for each, and an admin has to accept a different one.

## Turning it on

Turn on `federation.enabled` under **Manage instance → Config → Federation**. It applies at once. First:

- **Be sure of `BASE_DOMAIN`.** Other instances must reach you on it, and it can't change: every ID your instance makes contains it.
- **Serve `/.well-known/refract.json` and `/federation/v1`** from it. The server answers both, so route them like the rest of the site.
- **Back up the signing key,** `federation/instance-ed25519.pem` in `DATA_DIR`. If you lose it, an admin on every instance you federate with has to accept your new one.

The same page holds the allow and block lists, whether new instances need approval, and how long to keep copies of other instances' files ([federation settings](../configure/app-config.md#federation)).

## Approving instances

A new instance waits for an admin, unless you turn off `federation.approvalRequired`. One that starts signing with a different key always waits, whatever the settings. Until you decide, what it sends is held, and so is what you send it. Typing, presence and calls aren't held, as they'd be out of date.

Instances on the allow list (`federation.allowedInstances`) skip approval, for ones you already know and trust, such as well-known instances. Once the list has entries, no other instance can federate with yours.

Decide in **Manage instance → Federation**, which lists every instance yours has heard from, its key's fingerprint and what you hold of it. A badge counts those waiting. **Check now** tries an instance again.

Or from the command line:

```sh
docker compose run --rm backend yarn cli --federation-trust chat.other.example approve
```

| Decision     | Effect                                                       |
| ------------ | ------------------------------------------------------------ |
| `approve`    | Accepts the instance. What was held is applied and sent      |
| `reject`     | Refuses the instance from now on, and discards what was held |
| `accept-key` | Accepts an instance's new key                                |
| `reject-key` | Refuses the new key, and discards what was signed with it    |

Add `--discard-held` to `approve` or `accept-key` to throw away what was held instead of applying it.

## What works across instances

- **Friends:** requests, profiles (pictures, banner, text, colours and CSS), and status, which only friends see.
- **Messages:** replies, edits, files, custom emoji, reactions and typing, in direct messages, groups and servers.
- **Servers:** joining by invite, managing one as your roles allow, its calendar, soundboard and calls.

Not yet:

- Badges and profile backgrounds.
- Pins, and polls, which arrive as plain text.
- Calendar invitations and reminders.
- Activities in direct and group calls.

Instances must run the same major version of the protocol. One on an older minor version may lack the newer features.
