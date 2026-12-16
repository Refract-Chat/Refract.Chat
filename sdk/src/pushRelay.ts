/** The exact string both backend callers and the relay sign/verify with the backend's Ed25519 key. */
export function pushRelaySigningString(parts: {
  method: string;
  path: string;
  instance: string;
  audience: string;
  token: string;
  timestamp: string;
  nonce: string;
  bodyHash: string;
}): string {
  return [
    "refract-push-v1",
    parts.method.toUpperCase(),
    parts.path,
    parts.instance,
    parts.audience,
    parts.token,
    parts.timestamp,
    parts.nonce,
    parts.bodyHash,
  ].join("\n");
}

/** Separate signing scope for enrollment, which has no relay-issued JWT yet. */
export function pushRelayRegistrationSigningString(
  parts: Omit<Parameters<typeof pushRelaySigningString>[0], "token">,
): string {
  return pushRelaySigningString({ ...parts, token: "" }).replace("refract-push-v1\n", "refract-push-registration-v1\n");
}
