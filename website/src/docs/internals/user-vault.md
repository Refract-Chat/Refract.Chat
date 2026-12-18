# User vaults

A vault holds a person's private encryption and signing keys, encrypted on their
device before upload. The server never receives plaintext private keys, the vault
password or the recovery phrase. Vaults are independent of sign-in: neither the
vault password nor the recovery phrase signs anyone in, resets a password or
changes a sign-in method.

Settings → Account → Vault creates one after sign-in. Any client with a regular
user session can create one through the API, for example right after registration.

## Storage and API

`UserPublicKeys` has one row per user: their GUID and public keys, with the
self-signature. `UserVaults` has one row per local user: the format `version`, a
monotonic `revision`, the `slots`, the encrypted `contents` and the write's
signature. Both reference `Users` with cascading deletion, and ordinary user and
profile responses include neither.

| Method | Route under `/api/v1`   | Result                                                   |
| ------ | ----------------------- | -------------------------------------------------------- |
| GET    | `/vault`                | Own complete encrypted vault, or `null`                  |
| POST   | `/vault`                | Create once, at revision 1; 409 if it exists             |
| PUT    | `/vault`                | Signed replacement at current revision + 1; 409 if stale |
| DELETE | `/vault`                | Delete the vault and its public keys; 404 if none        |
| GET    | `/vault/keys/:userGuid` | The signed public-key record, or `null`                  |

All routes require a regular user session, apply rate limits, and disable response
caching. Nobody can read another person's vault. Public keys are shared with other
signed-in users, not with anyone unauthenticated. Writes are atomic and lock the
owner row. The public keys are fixed once created: a vault can be rewrapped or
deleted, but its keys can't be rotated in place. Account deletion removes both
records.

The SDK exposes `api.vault.get/create/update/delete/getPublicKeys`.

- `createVault` prepares a write and a recovery phrase. Call `api.vault.create` only
  after the person has saved the phrase.
- `changeVaultPassword` takes the current vault password or, with its recovery
  argument `true`, the recovery phrase, and replaces only the password slot.
- `unlockVault` takes the signed-in person's GUID as its own argument, and returns the
  decrypted contents for client memory only.
- `verifyVaultPublicKeys` checks someone else's record before it is trusted, and
  `vaultFingerprint` names a record for comparing by eye or pinning.

## Version 1 cryptography

Every key exchange is post-quantum hybrid, and long-lived signatures are hybrid too,
so ciphertext stored today stays safe from a future quantum computer while either
half holds. Binary fields are canonical, unpadded base64url. Signed and
authenticated data are UTF-8 JSON tuples, so property order never matters. In what
follows, `keyTuple` is `[1, userGuid, encryptionKey, signingKey, pqSigningKey]`.

- **Identity keys.**
  - An X-Wing key (ML-KEM-768 + X25519, `@hpke/hybridkem-x-wing`) for encryption.
  - Ed25519 (Web Crypto) and ML-DSA-65 (`@noble/post-quantum`) for signing.
  - Each comes from an independent random 32-byte seed. The contents keep the seeds
    (Ed25519 as PKCS#8), and unlocking re-derives every public key and refuses a
    mismatch.
- **Hybrid signatures** are `{ ed25519, mlDsa65 }`, and both must verify. ML-DSA-65
  uses the context `refract-vault-v1`.
  - The public-key record signs `["refract-vault-keys-v1", ...keyTuple]`. This binds
    the encryption key to the signing keys, so a server can't swap one without the
    others.
  - Every write signs `["refract-vault-write-v1", 1, revision, keys, slots, contents]`,
    each part as its tuple and the keys with their own signature.
  - The server verifies both, and refuses a change to the public keys, so a session
    token alone can't overwrite a vault. Clients verify before decrypting.
- **Vault key.** 32 random bytes encrypt the contents once: AES-256-GCM with a random
  12-byte IV and the AAD `["refract-vault-contents-v1", keyTuple]`.
  - The contents are JSON: the three key seeds and `contacts`, the keys this person
    has pinned (empty until verification).
  - At most 48 KiB.
- **Slots** each wrap the vault key, with the AAD
  `["refract-vault-slot-v1", type, keyTuple]`. A vault has exactly one recovery slot
  and at most one password slot.
  - **Password:** PBKDF2-HMAC-SHA-256 at 600,000 iterations with a random 16-byte
    salt, then AES-256-GCM. The version fixes the parameters, so a client can't lower
    them. The password is used verbatim, 12 to 1,024 characters.
  - **Recovery:** RFC 9180 HPKE base mode with X-Wing, HKDF-SHA256 and AES-256-GCM,
    info `refract-vault-recovery-v1`.
    - The key pair comes from X-Wing's `DeriveKeyPair`, fed HKDF-SHA-256 of the
      phrase's entropy (empty salt, info `refract-vault-recovery-key-v1`), so the same
      24 words always give the same key.
    - Only its public key is stored, so the slot can be rewrapped without the phrase.
    - Changing the password leaves it as it is.
  - Other unlock methods are added later as new slot types.
- **Recovery phrase:** `@scure/bip39` turns 256 bits of entropy into 24 English words
  with the BIP39 checksum. Recovery normalises spacing and case, and checks the
  checksum. This is BIP39's entropy encoding only, **not** its wallet seed derivation
  or BIP32. Never reuse a cryptocurrency wallet phrase.

## Limits and trade-offs

- **Conversations:** the vault doesn't encrypt them yet. It holds the identity they
  will use.
- **Messages will be signed classically:** when they're encrypted, individual messages
  will be signed with the Ed25519 half only. An ML-DSA-65 signature is about 3.3 KB,
  and forging a classical one needs an attacker active at the time. Signal's PQXDH and
  iMessage's PQ3 make the same call.
- **Trusting keys:** a published key alone doesn't prove whose it is when the server
  is malicious. Clients pin keys in the vault's `contacts`.
- **Rollback:** revisions stop concurrent stale writes to an honest server, but
  don't protect against a malicious server serving an old revision.
- **Secrets in the browser:** the UI keeps typed secrets in component memory only,
  and clears them on success or when Vault settings closes. No decrypted vault is
  persisted. JavaScript strings can't be reliably wiped; byte buffers are cleared
  where possible.
- **Losing both secrets:** losing both the password and the phrase loses the vault,
  and administrators can't recover it. The phrase is useless without the encrypted
  vault.
- **Requirements:** a secure context with Web Crypto Ed25519 support; there is no
  weaker fallback.

## References

- [X-Wing hybrid KEM](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/)
- [ML-KEM, FIPS 203](https://csrc.nist.gov/pubs/fips/203/final)
- [ML-DSA, FIPS 204](https://csrc.nist.gov/pubs/fips/204/final)
- [Ed25519, RFC 8032](https://www.rfc-editor.org/rfc/rfc8032)
- [HPKE, RFC 9180](https://www.rfc-editor.org/rfc/rfc9180)
- [Web Crypto](https://www.w3.org/TR/webcrypto/)
- [scure BIP39](https://github.com/paulmillr/scure-bip39)
- [HPKE library](https://github.com/dajiaji/hpke-js)
- [noble post-quantum](https://github.com/paulmillr/noble-post-quantum)
- [OWASP PBKDF2 parameters](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#pbkdf2)
