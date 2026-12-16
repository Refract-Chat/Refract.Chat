<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import {
  CHANNELS,
  IOS_TESTFLIGHT_URL,
  LINUX_INSTALL_COMMAND,
  fetchAndroidRelease,
  fetchCatalog,
  type AndroidRelease,
  type CatalogChannel,
  type CatalogDownload,
} from "../../downloads";

type Platform = "windows" | "linux" | "android" | "ios";
type LoadStatus = "loading" | "ready" | "error";

// Nothing on this page may change height once it has loaded: the catalog and the APK name arrive
// after the first paint, and anything that grows above the viewer's scroll position pushes the
// page down. So every part that fills in later has a slot of fixed height (`downloads-primary`,
// `downloads-secondary`, `downloads-version`) that shows a placeholder until it does.
const catalogStatus = ref<LoadStatus>("loading");
const androidStatus = ref<LoadStatus>("loading");
const channels = ref<CatalogChannel[]>([]);
const android = ref<AndroidRelease | null>(null);
const channelId = ref<string>(CHANNELS[0].id);
const detected = ref<Platform | null>(null);
const copied = ref(false);
const controller = new AbortController();
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

onMounted(() => {
  detected.value = detectPlatform(navigator.userAgent);
  void loadCatalog();
  void loadAndroid();
});
onBeforeUnmount(() => {
  controller.abort();
  clearTimeout(copiedTimer);
});

async function loadCatalog() {
  try {
    channels.value = (await fetchCatalog(controller.signal)).channels;
    // a release in progress can leave stable missing; show whatever is there
    if (available.value.length && !channel.value) channelId.value = available.value[0].id;
    catalogStatus.value = "ready";
  } catch {
    if (!controller.signal.aborted) catalogStatus.value = "error";
  }
}

async function loadAndroid() {
  try {
    android.value = await fetchAndroidRelease(controller.signal);
    androidStatus.value = "ready";
  } catch {
    if (!controller.signal.aborted) androidStatus.value = "error";
  }
}

function detectPlatform(userAgent: string): Platform | null {
  if (/android/i.test(userAgent)) return "android";
  if (/iphone|ipad|ipod/i.test(userAgent)) return "ios";
  if (/windows/i.test(userAgent)) return "windows";
  if (/linux|x11/i.test(userAgent)) return "linux";
  return null;
}

/** the channels the catalog actually has, in the page's order */
const available = computed(() =>
  CHANNELS.filter((option) => channels.value.some((channel) => channel.id === option.id)),
);
const channel = computed(() => channels.value.find((entry) => entry.id === channelId.value));

const published = computed(() => {
  const at = channel.value?.publishedAt;
  return at ? new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" }) : null;
});

function download(kind: string, downloads?: CatalogDownload[]) {
  return downloads?.find((entry) => entry.kind === kind);
}

const installer = computed(() => download("installer", channel.value?.platforms?.windows?.downloads));
const portable = computed(() => download("portable", channel.value?.platforms?.windows?.downloads));
const appImage = computed(() => download("appimage", channel.value?.platforms?.linux?.downloads));

/** the channel buttons stay put, and the ones the catalog lacks are disabled once it has loaded */
function channelDisabled(id: string) {
  return catalogStatus.value !== "loading" && !available.value.some((option) => option.id === id);
}

const desktopEmpty = computed(() =>
  catalogStatus.value === "error" ? "Unavailable" : "Not available on this channel yet",
);

async function copyCommand() {
  try {
    await navigator.clipboard.writeText(LINUX_INSTALL_COMMAND);
  } catch {
    return; // clipboard blocked; the command is click-to-select instead
  }
  copied.value = true;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => (copied.value = false), 2000);
}
</script>

<template>
  <div class="downloads">
    <header class="downloads-header">
      <h1>Download Refract.Chat</h1>
      <p>Desktop and mobile apps. You can also use Refract.Chat in the browser on any instance.</p>
    </header>

    <section class="downloads-group" aria-labelledby="downloads-desktop">
      <div class="downloads-group-head">
        <h2 id="downloads-desktop">Desktop</h2>
        <div class="downloads-channels" role="radiogroup" aria-label="Release channel">
          <button
            v-for="option in CHANNELS"
            :key="option.id"
            type="button"
            role="radio"
            :aria-checked="channelId === option.id"
            :class="{ active: channelId === option.id }"
            :disabled="channelDisabled(option.id)"
            @click="channelId = option.id">
            {{ option.label }}
          </button>
        </div>
      </div>
      <p class="downloads-version">
        <template v-if="catalogStatus === 'error'">Couldn't load the latest releases. Try again later.</template>
        <template v-else-if="channel?.version">
          Version <strong>{{ channel.version }}</strong>
          <template v-if="published"> · published {{ published }}</template>
          <template v-if="channelId === 'develop'"> · prerelease builds, expect rough edges</template>
        </template>
      </p>

      <div class="downloads-grid">
        <article class="downloads-card" :class="{ detected: detected === 'windows' }">
          <div class="downloads-card-title">
            <h3>Windows</h3>
            <span v-if="detected === 'windows'" class="downloads-badge">Your device</span>
          </div>
          <p class="downloads-summary">Desktop app for Windows 10 and 11. The installer keeps itself up to date.</p>
          <div class="downloads-actions">
            <div class="downloads-primary">
              <a v-if="installer" :href="installer.url" class="downloads-button primary">Download installer</a>
              <span v-else-if="catalogStatus === 'loading'" class="downloads-skeleton" aria-hidden="true" />
              <span v-else class="downloads-empty">{{ desktopEmpty }}</span>
            </div>
            <p class="downloads-secondary">
              <template v-if="portable"> <a :href="portable.url">Portable .exe</a> (no auto-update) </template>
            </p>
          </div>
        </article>

        <article class="downloads-card" :class="{ detected: detected === 'linux' }">
          <div class="downloads-card-title">
            <h3>Linux</h3>
            <span v-if="detected === 'linux'" class="downloads-badge">Your device</span>
          </div>
          <p class="downloads-summary">
            Desktop app for 64-bit x86 Linux. Installs for your user and keeps itself up to date.
          </p>
          <div class="downloads-actions">
            <div class="downloads-command">
              <code>{{ LINUX_INSTALL_COMMAND }}</code>
              <button type="button" aria-live="polite" @click="copyCommand">{{ copied ? "Copied" : "Copy" }}</button>
            </div>
            <p class="downloads-secondary">
              <template v-if="appImage">
                <a :href="appImage.url">Download AppImage</a>
                <template v-if="appImage.signatureUrl">
                  · <a :href="appImage.signatureUrl">Signature (.p7s)</a>
                </template>
              </template>
              <template v-else-if="catalogStatus === 'loading'">Loading AppImage…</template>
            </p>
          </div>
          <p class="downloads-note">
            The script installs the stable build. A downloaded AppImage needs chmod +x before it runs.
          </p>
        </article>
      </div>
    </section>

    <section class="downloads-group" aria-labelledby="downloads-mobile">
      <div class="downloads-group-head">
        <h2 id="downloads-mobile">Mobile</h2>
      </div>

      <div class="downloads-grid">
        <article class="downloads-card" :class="{ detected: detected === 'android' }">
          <div class="downloads-card-title">
            <h3>Android</h3>
            <span v-if="detected === 'android'" class="downloads-badge">Your device</span>
          </div>
          <p class="downloads-summary">The mobile app for Android, as an APK.</p>
          <div class="downloads-actions">
            <div class="downloads-primary">
              <a v-if="android" :href="android.url" class="downloads-button primary">Download APK</a>
              <span v-else-if="androidStatus === 'loading'" class="downloads-skeleton" aria-hidden="true" />
              <span v-else class="downloads-empty">Unavailable</span>
            </div>
            <p class="downloads-secondary">
              <template v-if="android?.version">Version {{ android.version }}</template>
            </p>
          </div>
          <p class="downloads-note">Your browser may ask to allow installing apps from this source.</p>
        </article>

        <article class="downloads-card" :class="{ detected: detected === 'ios' }">
          <div class="downloads-card-title">
            <h3>iOS</h3>
            <span v-if="detected === 'ios'" class="downloads-badge">Your device</span>
          </div>
          <p class="downloads-summary">The mobile app for iPhone and iPad, through TestFlight.</p>
          <div class="downloads-actions">
            <div class="downloads-primary">
              <a v-if="IOS_TESTFLIGHT_URL" :href="IOS_TESTFLIGHT_URL" class="downloads-button primary"
                >Join on TestFlight</a
              >
              <span v-else class="downloads-empty">Coming soon</span>
            </div>
            <p class="downloads-secondary" />
          </div>
        </article>
      </div>
    </section>
  </div>
</template>

<style scoped>
.downloads {
  max-width: 960px;
  margin: 0 auto;
  padding: 48px 24px 96px;
}

.downloads-header h1 {
  font-size: 2.25rem;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.02em;
}

.downloads-header p {
  margin-top: 12px;
  color: var(--vp-c-text-2);
}

.downloads-group {
  margin-top: 48px;
}

.downloads-group-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.downloads-group h2 {
  margin: 0;
  padding: 0;
  border: 0;
  font-size: 1.5rem;
  font-weight: 600;
  line-height: 40px;
}

.downloads-channels {
  display: inline-flex;
  gap: 4px;
  padding: 4px;
  border: 1px solid var(--fusion-edge);
  border-radius: 999px;
  background: var(--fusion-panel);
}

.downloads-channels button {
  padding: 6px 16px;
  border-radius: 999px;
  color: var(--vp-c-text-2);
  font-size: 14px;
  font-weight: 500;
  transition:
    background-color 0.2s,
    color 0.2s;
}

.downloads-channels button:hover:not(:disabled) {
  color: var(--vp-c-text-1);
}

.downloads-channels button.active {
  background: var(--vp-c-brand-1);
  color: var(--button-text);
}

.downloads-channels button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.downloads-version {
  min-height: 21px;
  margin-top: 8px;
  color: var(--vp-c-text-2);
  font-size: 14px;
  line-height: 21px;
}

.downloads-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr));
  gap: 16px;
  margin-top: 16px;
}

.downloads-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 24px;
  border: 1px solid var(--fusion-edge);
  border-radius: calc(var(--radius) + 4px);
  background: var(--fusion-reflection), var(--fusion-panel);
  box-shadow: var(--fusion-shadow);
  backdrop-filter: var(--fusion-blur);
}

.downloads-card.detected {
  border-color: color-mix(in srgb, var(--vp-c-brand-1) 55%, transparent);
}

.downloads-card-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 28px;
}

.downloads-card h3 {
  margin: 0;
  padding: 0;
  border: 0;
  font-size: 1.25rem;
  font-weight: 600;
  line-height: 28px;
}

.downloads-card p {
  margin: 0;
  color: var(--vp-c-text-2);
  font-size: 14px;
  line-height: 1.6;
}

.downloads-badge {
  padding: 2px 10px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--vp-c-brand-1) 16%, transparent);
  color: var(--vp-c-brand-1);
  font-size: 12px;
  font-weight: 500;
}

/* pushes the actions to the card's bottom, so side-by-side cards line up */
.downloads-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: auto;
  padding-top: 8px;
}

.downloads-primary {
  display: flex;
  align-items: center;
  min-height: 40px;
}

.downloads-button {
  display: inline-flex;
  align-items: center;
  height: 40px;
  padding: 0 16px;
  border: 1px solid var(--fusion-edge);
  border-radius: var(--radius);
  background: var(--fusion-input);
  color: var(--vp-c-text-1);
  font-size: 14px;
  font-weight: 500;
  text-decoration: none;
  transition:
    background-color 0.2s,
    border-color 0.2s;
}

.downloads-button:hover {
  background: var(--fusion-hover);
}

.downloads-button.primary {
  border-color: transparent;
  background: var(--vp-c-brand-1);
  color: var(--button-text);
}

.downloads-button.primary:hover {
  background: var(--vp-c-brand-2);
}

/* stands in for a button until its link is known */
.downloads-skeleton {
  display: block;
  width: 160px;
  height: 40px;
  border-radius: var(--radius);
  background: var(--fusion-input);
  animation: downloads-pulse 1.4s ease-in-out infinite;
}

@keyframes downloads-pulse {
  50% {
    opacity: 0.45;
  }
}

@media (prefers-reduced-motion: reduce) {
  .downloads-skeleton {
    animation: none;
  }
}

.downloads-card .downloads-empty {
  color: var(--vp-c-text-3);
  font-size: 14px;
  font-style: italic;
}

.downloads-command {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  min-height: 40px;
  padding: 8px 8px 8px 12px;
  border: 1px solid var(--fusion-edge);
  border-radius: var(--radius);
  background: var(--vp-code-block-bg);
}

.downloads-command code {
  min-width: 0;
  padding-top: 2px;
  color: var(--vp-c-text-1);
  font-family: var(--vp-font-family-mono);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  user-select: all;
}

.downloads-command button {
  flex: none;
  min-width: 64px;
  padding: 2px 10px;
  border: 1px solid var(--fusion-edge);
  border-radius: calc(var(--radius) - 2px);
  background: var(--fusion-input);
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 500;
  line-height: 22px;
  transition:
    background-color 0.2s,
    color 0.2s;
}

.downloads-command button:hover {
  background: var(--fusion-hover);
  color: var(--vp-c-text-1);
}

.downloads-card .downloads-secondary {
  min-height: 22px;
  color: var(--vp-c-text-3);
  line-height: 22px;
}

.downloads-secondary a {
  color: var(--vp-c-brand-1);
  font-weight: 500;
  text-decoration: none;
}

.downloads-secondary a:hover {
  text-decoration: underline;
}

.downloads-card .downloads-note {
  color: var(--vp-c-text-3);
  font-size: 13px;
}

@media (max-width: 639px) {
  .downloads {
    padding: 32px 16px 64px;
  }

  .downloads-header h1 {
    font-size: 1.875rem;
  }

  .downloads-group {
    margin-top: 40px;
  }

  .downloads-card {
    padding: 20px;
  }
}
</style>
