// Where the download page finds each client. Desktop builds come from the release catalog
// that CI publishes (website/src/docs/develop/releasing.md, "Shared client catalog"). The catalog only describes
// the mobile apps' over-the-air updates, so the Android APK is tracked by hand, in a one-line
// file in the install bucket (see fetchAndroidRelease).

/** the install bucket; its CORS policy allows https://refract.chat */
export const INSTALL_URL = "https://install.refract.chat";

/** CI's client catalog */
export const CATALOG_URL = `${INSTALL_URL}/channels.json`;

/** the Linux installer, uploaded with each release by electron/scripts/release.sh */
export const LINUX_INSTALL_COMMAND = `curl -fsSL ${INSTALL_URL}/install-linux.sh | sh`;

/** names the newest APK, edited by hand when a new one is uploaded */
export const ANDROID_LATEST_URL = `${INSTALL_URL}/latest-android.txt`;

/** the iOS TestFlight invite, once there is one */
export const IOS_TESTFLIGHT_URL: string | null = null;

// The catalog's shape, from scripts/release.sh. Any channel or platform can be missing while
// a release rolls out, so everything past `id` is optional here.

export interface CatalogDownload {
  kind: "installer" | "portable" | "appimage" | string;
  url: string;
  signatureUrl?: string;
}

export interface CatalogDesktopPlatform {
  updateMethod: string;
  feedUrl?: string;
  downloads?: CatalogDownload[];
}

export interface CatalogChannel {
  id: string;
  name?: string;
  version?: string;
  publishedAt?: string;
  commit?: string;
  platforms?: {
    windows?: CatalogDesktopPlatform;
    linux?: CatalogDesktopPlatform;
    android?: { updateMethod: string; runtimeVersion?: string };
    ios?: { updateMethod: string; runtimeVersion?: string };
  };
}

export interface Catalog {
  channels: CatalogChannel[];
}

/** the channels the page offers, stable first */
export const CHANNELS = [
  { id: "latest", label: "Stable" },
  { id: "develop", label: "Develop" },
] as const;

export async function fetchCatalog(signal?: AbortSignal): Promise<Catalog> {
  const response = await fetch(CATALOG_URL, { signal, cache: "no-cache" });
  if (!response.ok) throw new Error(`Catalog request failed: ${response.status}`);
  const catalog = (await response.json()) as Partial<Catalog>;
  return { channels: Array.isArray(catalog.channels) ? catalog.channels : [] };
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
 * `Cache-Control: no-cache`, like channels.json) so the page never links to a missing file.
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
