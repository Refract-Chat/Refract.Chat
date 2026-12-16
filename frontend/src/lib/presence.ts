import { UserActiveStatusLabels, type IMobilePlatform, type IUserStatus } from "@refract-chat/sdk";

/** A mobile badge replaces only the available indicator, never a chosen away status. */
export function onlineMobilePlatform(
  status: IUserStatus | undefined,
  platform: IMobilePlatform | null | undefined,
): IMobilePlatform | null {
  return status === "online" && (platform === "ios" || platform === "android") ? platform : null;
}

export function presenceLabel(status: IUserStatus, platform?: IMobilePlatform | null): string {
  return onlineMobilePlatform(status, platform) ? "Online - Mobile" : UserActiveStatusLabels[status];
}
