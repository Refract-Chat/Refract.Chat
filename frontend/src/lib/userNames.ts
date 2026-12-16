import { displayInstanceDomain } from "@refract-chat/sdk";

type UserName = {
  username: string;
  instance?: string | null;
  displayName?: string | null;
};

/** The visible handle; the stored username keeps its full federated address. */
export function getUsername(user: UserName): string {
  if (!user.instance) return user.username;
  const suffix = `@${user.instance}`;
  return user.username.length > suffix.length && user.username.toLowerCase().endsWith(suffix.toLowerCase())
    ? user.username.slice(0, -suffix.length)
    : user.username;
}

/**
 * Who someone is, whatever name they are shown by: `@handle` for one of ours,
 * `handle@instance` for someone from another instance.
 */
export function getUserAddress(user: UserName): string {
  const handle = getUsername(user);
  return user.instance ? `${handle}@${displayInstanceDomain(user.instance)}` : `@${handle}`;
}

/** A chosen display name wins over the visible handle, including literal @ signs. */
export function getUserDisplayName(user: UserName): string {
  return user.displayName || getUsername(user);
}
