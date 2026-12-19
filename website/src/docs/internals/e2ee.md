# Encrypted conversations

End-to-end encryption for conversations, scheme `refract-e2ee-v1`. Messages are
encrypted on the sender's device with keys only the conversation's members hold, so
neither an instance's operator nor a server's owner can read a conversation unless a
member's client visibly gives them its keys. Each person's keys are their
[vault](user-vault.md) identity.

The SDK implements the protocol (`sdk/src/conversationCrypto.ts`, types in
`sdk/src/types/e2ee.ts`). Storing it on the server, the apps and federation are not
built yet.

All binary fields are unpadded base64url. Signed, authenticated and derived-from data
are UTF-8 JSON tuples, so property order never matters. A day is a whole UTC day since
1970-01-01 (`utcDay`). HKDF is HKDF-SHA-256 with an empty salt, the tuple as info, and
a 32-byte output.

## Epochs

A channel's key changes in epochs, numbered from 0. Each epoch starts with 32 random
bytes, which are the key for its first day. A new epoch starts:

- when encryption is turned on (`enabled`);
- when anyone loses access (`access_lost`), which locks them out of what follows;
- when the current one is 7 days old or has 1,000 messages (`scheduled`;
  `E2EE_EPOCH_MAX_DAYS`, `E2EE_EPOCH_MAX_MESSAGES`);
- on a manual reset (`reset`).

The member who starts an epoch announces it (`createChannelKeyEpoch`):

```
{ scheme, channelGuid, epoch, startDay, reason, creatorGuid, keyCommitment, signature }
signed: ["refract-e2ee-epoch-v1", scheme, channelGuid, epoch, startDay, reason, creatorGuid, keyCommitment]
```

- `keyCommitment` is HMAC-SHA-256 under the epoch's key of `refract-e2ee-epoch-v1`.
- The signature is the creator's hybrid one (Ed25519 and ML-DSA-65, as in the vault).
- Clients check each epoch with its creator's public keys (`verifyChannelKeyEpoch`)
  before using anything shared for it.

## Day keys

Each day's key comes from the day before it: `HKDF(key, ["refract-e2ee-next-day-v1"])`.
The chain only runs forward (`channelDayKey`), at most
366 days from the key held. So the first day's key opens the whole epoch, and a later
day's key opens only from that day on: history can be shared from a chosen day.

## Shares

A member gives a key to someone by sealing it to their vault encryption key
(`shareChannelKey`). That is RFC 9180 HPKE base mode with X-Wing (ML-KEM-768 +
X25519), HKDF-SHA256 and AES-256-GCM, with info `refract-e2ee-share-v1`.

```
{ scheme, channelGuid, epoch, day, recipientGuid, giverGuid, encapsulatedKey, wrappedKey, signature }
AAD:    ["refract-e2ee-share-v1", scheme, channelGuid, epoch, day, recipientGuid, giverGuid]
signed: the AAD's tuple, then encapsulatedKey and wrappedKey
```

`day` is the first day the key opens, and the signature is the giver's hybrid one.

A share is about 1.2 KB, and making one takes a few milliseconds. Opening one
(`openChannelKeyShare`) checks, in order:

1. that it names the opener, the giver and its epoch, from that epoch's start day on;
2. that the giver's public keys are self-signed, and that the giver's signature verifies;
3. that it decrypts;
4. that a share of the first day's key matches the epoch's `keyCommitment`. So no member
   can pass off another key as the epoch's.

A share opens only with its recipient's vault key, so the server can keep shares as
they are. The vault is then the key backup: a new device reads all history once it
unlocks it.

## Messages

Each message has its own key, so senders share no counter, and concurrent sending and
federation reordering don't matter (`encryptMessage`):

```
key:    HKDF(dayKey, ["refract-e2ee-message-key-v1", channelGuid, senderGuid, messageGuid])
{ scheme, epoch, day, nonce, ciphertext, keyCommitment, signature }
AAD:    ["refract-e2ee-message-v1", scheme, channelGuid, epoch, day, messageGuid, senderGuid]
signed: ["refract-e2ee-message-v1", scheme, channelGuid, messageGuid, senderGuid, epoch, day, nonce, ciphertext, keyCommitment]
```

- **Context:** the message's `content` stays empty, and the channel, message and
  sender GUIDs come from the message itself.
- **Encryption:** AES-256-GCM with a random 12-byte nonce. The ciphertext is at most
  64 KiB.
- **`keyCommitment`:** HMAC-SHA-256 under the message key of `refract-commit-v1`.
  AES-GCM doesn't commit to its key, so without this a crafted ciphertext could open
  to two texts under two keys.
- **Signature:** the sender's Ed25519 alone, not hybrid. Members share the day keys,
  so without it one member could forge another.
- **Body:** the ciphertext holds `{ content }`. Mentions in it are GUID tokens
  (`<@guid:user:…>`), the same on every instance.

Decrypting (`decryptMessage`) checks the sender's signature, then the key's
commitment, then decrypts. Callers pass sender keys they have already checked with
`verifyVaultPublicKeys`, and cache that check rather than repeating it for every
message.

An edit is encrypted again, under the channel's current key, with the same GUID.

### Mentions

An encrypted message carries, in plaintext beside it, the list of who it mentions:
`{ users, roles, everyone, channel }`, the GUIDs sorted. This is `encryptedMentions`
of its content. The server checks the mention permissions and notifies as it does for
any message. Clients compare the list with what the decrypted text says
(`sameMentions`) and flag a difference, so a sender can't notify someone the text
doesn't mention.

## Reports

To report a message, its reader reveals that message's key (`messageKey`) and
nothing else. Whoever checks the report holds the ciphertext. They verify the sender's
signature and the key's commitment, then decrypt (`openMessageWithKey`), which proves
that author sent that text in that channel. No client is trusted beyond what
recipients already check.

## Test vectors

`sdk/tests/e2ee.test.ts` holds known-answer values for the day chain, a message key and
its commitment, from fixed inputs. Any other implementation, such as the mobile push
extension, must produce the same values.

## Trade-offs

| Choice                                          | Given up                                                                                       | Why                                                                                                                                           |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Epoch keys kept in the vault backup             | Forward secrecy within an epoch: whoever gets the vault secret or an epoch key reads it all    | People added get the history, and a new device reads everything after unlocking. Matrix key backup makes the same trade                       |
| Megolm-style epochs, not MLS (RFC 9420)         | MLS's forward secrecy and post-compromise security                                             | MLS withholds past messages from new members and new devices by design                                                                        |
| Mentions in plaintext                           | Privacy of who is mentioned                                                                    | Notifications, badges and push recipients keep working on the server. Matrix keeps them encrypted and evaluates push rules on clients         |
| Messages signed with Ed25519 only               | Post-quantum authentication of individual messages                                             | ML-DSA-65 signatures are about 3.3 KB. Forging one needs an attacker active at the time. Signal's PQXDH and iMessage's PQ3 make the same call |
| Sender-signed messages                          | Deniability: a message can be proved to be its author's                                        | Without signatures one member could forge another. It also makes reports verifiable                                                           |
| Keys given automatically to whoever gets access | Protection from a server owner who grants themselves access                                    | Every share is signed by its giver, so clients can show who gave keys to whom                                                                 |
| Metadata visible                                | Privacy of who talks to whom and when, message sizes, channel names, reactions                 | The server still routes, orders, notifies and federates                                                                                       |
| No server search                                | Searching encrypted channels                                                                   | It can't be done without the server reading. A local index on desktop is possible later                                                       |
| Web app served by the instance                  | Protection from a malicious operator in the browser                                            | Desktop and mobile load signed, packaged code                                                                                                 |
| No edit history in the envelope                 | Proof that an edit is the latest: a server could show an earlier version, signed by its author | An edit counter couldn't prove it either without every client seeing every edit                                                               |

## References

- [Megolm](https://gitlab.matrix.org/matrix-org/olm/-/blob/master/docs/megolm.md) and
  [Matrix end-to-end encryption](https://spec.matrix.org/latest/client-server-api/#end-to-end-encryption)
- [HPKE, RFC 9180](https://www.rfc-editor.org/rfc/rfc9180) and
  [X-Wing](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/)
- [HKDF, RFC 5869](https://www.rfc-editor.org/rfc/rfc5869)
- [Message franking](https://eprint.iacr.org/2017/664) and
  [key commitment](https://eprint.iacr.org/2019/016)
