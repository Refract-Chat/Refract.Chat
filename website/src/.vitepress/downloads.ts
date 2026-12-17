// Where the download page finds each client. Desktop builds come from the latest GitHub release,
// which is never a prerelease (website/src/docs/develop/releasing.md). Mobile builds aren't on it,
// so the Android APK is tracked by hand, in a one-line file in the install bucket (see fetchAndroidRelease).

const REPOSITORY = "Refract-Chat/Refract.Chat";

/** the newest release; GitHub's API, unlike its downloads, lets the page read it (CORS) */
export const LATEST_RELEASE_URL = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;

/** the Linux installer, attached to each release by electron/scripts/release.sh */
export const LINUX_INSTALL_COMMAND = `curl -fsSL https://github.com/${REPOSITORY}/releases/latest/download/install-linux.sh | sh`;

/** the install bucket; its CORS policy allows https://refract.chat */
export const INSTALL_URL = "https://install.refract.chat";

/** names the newest APK, edited by hand when a new one is uploaded */
export const ANDROID_LATEST_URL = `${INSTALL_URL}/latest-android.txt`;

/** the iOS TestFlight invite, once there is one */
export const IOS_TESTFLIGHT_URL: string | null = null;

/** a release's desktop downloads; any can be missing */
export interface DesktopRelease {
  version: string;
  publishedAt: string | null;
  installer?: string;
  portable?: string;
  appImage?: string;
  appImageSignature?: string;
}

export async function fetchLatestRelease(signal?: AbortSignal): Promise<DesktopRelease> {
  const response = await fetch(LATEST_RELEASE_URL, {
    signal,
    cache: "no-cache",
    headers: { accept: "application/vnd.github+json" },
  });
  if (!response.ok) throw new Error(`Release request failed: ${response.status}`);
  return parseRelease(await response.json());
}

/** a GitHub release's downloads, found by the names scripts/release.sh gives them */
export function parseRelease(value: unknown): DesktopRelease {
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
  };
}

export interface AndroidRelease {
  url: string;
  /** read from the file name, so null for one without a version in it */
  version: string | null;
}

/** a bare file name in the bucket root: the file can't point the page anywhere else */
const APK_FILE_NAME = /^[\w.+-]+\.apk$/;

/**
 * `latest-android.txt` holds the file name of the newest APK, for example
 * `Refract.Chat-v1.12.0.apk`. Upload the APK first, then update the file (with
 * `Cache-Control: no-cache`) so the page never links to a missing file.
 */
export async function fetchAndroidRelease(signal?: AbortSignal): Promise<AndroidRelease> {
  const response = await fetch(ANDROID_LATEST_URL, { signal, cache: "no-cache" });
  if (!response.ok) throw new Error(`Android release request failed: ${response.status}`);
  return parseAndroidRelease(await response.text());
}

export function parseAndroidRelease(text: string): AndroidRelease {
  const fileName = text.trim().split(/\r?\n/, 1)[0].trim();
  if (!APK_FILE_NAME.test(fileName)) throw new Error("latest-android.txt doesn't name an .apk file");
  return {
    url: `${INSTALL_URL}/${fileName}`,
    version: /-v?(\d[\w.+-]*)\.apk$/.exec(fileName)?.[1] ?? null,
  };
}
