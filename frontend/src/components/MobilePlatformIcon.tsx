import type { IMobilePlatform } from "@refract-chat/sdk";

const paths: Record<IMobilePlatform, string> = {
  ios: "M17.1 12.3c0-2 1.6-3 1.7-3.1-1-1.5-2.6-1.7-3.1-1.7-1.3-.1-2.5.8-3.2.8-.6 0-1.6-.8-2.7-.7-1.4 0-2.7.8-3.4 2-1.4 2.4-.4 6 1 8 .7 1 1.5 2.1 2.6 2.1 1 0 1.4-.6 2.7-.6 1.2 0 1.6.6 2.7.6s1.8-1 2.5-2c.8-1.1 1.1-2.2 1.1-2.3-.1 0-1.9-.7-1.9-3.1ZM15 6.2c.6-.8 1.1-1.8 1-2.9-.9 0-2 .6-2.6 1.3-.6.7-1.2 1.8-1 2.8 1 .1 2-.5 2.6-1.2Z",
  android:
    "m6.2 7.6-1.7-3 .9-.5 1.8 3.1A10 10 0 0 1 12 6c1.8 0 3.4.4 4.8 1.2l1.8-3.1.9.5-1.7 3A9.4 9.4 0 0 1 22 15H2a9.4 9.4 0 0 1 4.2-7.4ZM7.5 10a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm9 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z",
};

export function mobilePlatformLabel(platform: IMobilePlatform): string {
  return `Online - Mobile (${platform === "ios" ? "iOS" : "Android"})`;
}

export function MobilePlatformIcon({ platform }: { platform: IMobilePlatform }) {
  return (
    <svg
      viewBox={platform === "ios" ? "3 2 18 20" : "1 0 22 18"}
      className="size-full"
      fill="currentColor"
      aria-hidden="true"
      focusable="false">
      <path d={paths[platform]} fillRule="evenodd" />
    </svg>
  );
}
