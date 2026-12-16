import { bytesToBase64Url } from "./pushCrypto.js";

/**
 * Login handoff: a client that started a sign-in in another browser keeps a secret
 * verifier and polls for the result. Only the SHA-256 challenge of the verifier goes
 * to the server, so whoever sees the provider redirect (which carries only the state)
 * cannot redeem the result. Same code runs in the browser/Electron renderer and the backend.
 */

/** the OAuth state of a handoff login starts with this, so the callback page can tell it apart */
export const HANDOFF_STATE_PREFIX = "handoff.";

/** 256 bits of entropy, unpadded base64url (43 characters) */
const HANDOFF_VERIFIER_BYTES = 32;
const HANDOFF_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function isHandoffOAuthState(state: unknown): state is string {
  return typeof state === "string" && state.startsWith(HANDOFF_STATE_PREFIX);
}

/** a verifier or challenge in the form the server accepts */
export function isHandoffToken(value: unknown): value is string {
  return typeof value === "string" && HANDOFF_TOKEN_PATTERN.test(value);
}

export function createHandoffVerifier(): string {
  return bytesToBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(HANDOFF_VERIFIER_BYTES)));
}

/** base64url(SHA-256(verifier's UTF-8 bytes)) */
export async function handoffChallenge(verifier: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return bytesToBase64Url(new Uint8Array(digest));
}
