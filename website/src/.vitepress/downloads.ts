// Where the download page finds each client: the desktop builds and the Android APK come from the latest
// GitHub release, which is never a prerelease (website/src/docs/develop/releasing.md).

const REPOSITORY = "Refract-Chat/Refract.Chat";

/** the newest release; GitHub's API, unlike its downloads, lets the page read it (CORS) */
export const LATEST_RELEASE_URL = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;

/** the Linux installer, attached to each release by electron/scripts/release.sh */
export const LINUX_INSTALL_COMMAND = `curl -fsSL https://github.com/${REPOSITORY}/releases/latest/download/install-linux.sh | sh`;

/** the iOS TestFlight invite, once there is one */
export const IOS_TESTFLIGHT_URL: string | null = null;

/** a release's downloads; any can be missing */
export interface Release {
  version: string;
  publishedAt: string | null;
  installer?: string;
  portable?: string;
  appImage?: string;
  appImageSignature?: string;
  apk?: string;
}

export async function fetchLatestRelease(signal?: AbortSignal): Promise<Release> {
  const response = await fetch(LATEST_RELEASE_URL, {
    signal,
    cache: "no-cache",
    headers: { accept: "application/vnd.github+json" },
  });
  if (!response.ok) throw new Error(`Release request failed: ${response.status}`);
  return parseRelease(await response.json());
}

/** a GitHub release's downloads, found by the names ci.yml gives them */
export function parseRelease(value: unknown): Release {
  const { tag_name: tag, published_at: publishedAt, assets } = (value ?? {}) as Record<string, unknown>;
  if (typeof tag !== "string") throw new Error("Not a release");
  const version = tag.replace(/^v/, "");
  const urls = new Map<string, string>();
  for (const asset of Array.isArray(assets) ? assets : []) {
    const { name, browser_download_url: url } = (asset ?? {}) as Record<string, unknown>;
    if (typeof name === "string" && typeof url === "string") urls.set(name, url);
  }
  return {
    version,
    publishedAt: typeof publishedAt === "string" ? publishedAt : null,
    installer: urls.get(`Refract.Chat-Setup-${version}.exe`),
    portable: urls.get(`Refract.Chat-Portable-${version}.exe`),
    appImage: urls.get(`Refract.Chat-${version}.AppImage`),
    appImageSignature: urls.get(`Refract.Chat-${version}.AppImage.p7s`),
    apk: urls.get(`Refract.Chat-${version}.apk`),
  };
}
