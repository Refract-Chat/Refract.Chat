import { displayInstanceDomain, normalizeInstanceDomain } from "@refract-chat/sdk";
import Constants from "expo-constants";

const PUBLIC_INSTANCE_URL = "https://app.refract.chat";
// the backend's dev port; it serves the api and the socket directly
const DEV_BACKEND_PORT = 8778;

/**
 * Turn what someone typed into an instance origin: https unless they said
 * otherwise, no path and no trailing slash. Null when it isn't a usable URL.
 */
export function normalizeInstanceUrl(input: string): string | null {
  let value = input.trim();
  if (!value) return null;
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`;

  const match = /^(https?):\/\/([^/?#\s]+)/i.exec(value);
  if (!match) return null;
  const host = normalizeInstanceDomain(match[2]);
  return host ? `${match[1].toLowerCase()}://${host}` : null;
}

export const apiBaseUrl = (instanceUrl: string) => `${instanceUrl}/api/v1`;

export function instanceHost(instanceUrl: string): string {
  return displayInstanceDomain(instanceUrl.replace(/^https?:\/\//, ""));
}

/**
 * In development the phone already reaches the dev machine for the bundle,
 * so offer the backend on that same address; otherwise the public instance.
 */
export function suggestedInstanceUrl(): string {
  const hostUri = Constants.expoConfig?.hostUri;
  if (__DEV__ && hostUri) {
    const host = hostUri.split(":")[0];
    if (host) return `http://${host}:${DEV_BACKEND_PORT}`;
  }
  return PUBLIC_INSTANCE_URL;
}
