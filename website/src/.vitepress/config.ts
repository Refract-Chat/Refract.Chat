import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type DefaultTheme } from "vitepress";
import { withMermaid } from "vitepress-plugin-mermaid";

// TypeDoc writes the SDK reference and its sidebar at build time (`yarn api`); without them,
// as in a type check or a fresh clone, the reference simply has no entries yet
const referenceSidebarPath = resolve(__dirname, "../docs/api/reference/typedoc-sidebar.json");
const referenceSidebar: DefaultTheme.SidebarItem[] = existsSync(referenceSidebarPath)
  ? JSON.parse(readFileSync(referenceSidebarPath, "utf8"))
  : [];

const sidebar: DefaultTheme.SidebarItem[] = [
  {
    text: "Introduction",
    items: [{ text: "What is Refract.Chat?", link: "/docs/" }],
  },
  {
    text: "Install",
    items: [
      { text: "Run with Docker", link: "/docs/install/docker" },
      { text: "Reverse proxy & TLS", link: "/docs/install/reverse-proxy" },
      { text: "Media storage", link: "/docs/install/storage" },
      { text: "Administration", link: "/docs/install/administration" },
      { text: "What your instance exposes", link: "/docs/install/exposure" },
    ],
  },
  {
    text: "Configure",
    items: [
      { text: "Environment reference", link: "/docs/configure/environment" },
      { text: "Instance settings", link: "/docs/configure/app-config" },
      { text: "Request & upload limits", link: "/docs/configure/limits" },
      { text: "Voice & LiveKit", link: "/docs/configure/livekit" },
      { text: "Email, search & push", link: "/docs/configure/services" },
    ],
  },
  {
    text: "Extend",
    items: [
      { text: "API & SDK", link: "/docs/extend/api" },
      { text: "REST endpoints", link: "/docs/extend/rest-api" },
      { text: "Socket events", link: "/docs/extend/socket-events" },
      { text: "SDK reference", link: "/docs/api/reference/", collapsed: true, items: referenceSidebar },
      { text: "Bots", link: "/docs/extend/bots" },
      { text: "Activities", link: "/docs/extend/activities" },
      { text: "Federation", link: "/docs/extend/federation" },
      { text: "Local control protocol", link: "/docs/extend/local-control" },
    ],
  },
  {
    text: "Develop",
    items: [
      { text: "Getting started", link: "/docs/develop/getting-started" },
      { text: "Project structure", link: "/docs/develop/project-structure" },
      { text: "Checks & tests", link: "/docs/develop/checks" },
      { text: "Desktop & mobile apps", link: "/docs/develop/apps" },
      { text: "Second local instance", link: "/docs/develop/second-instance" },
      { text: "Releasing", link: "/docs/develop/releasing" },
      { text: "Desktop releases", link: "/docs/develop/desktop-releases" },
      { text: "Mobile releases", link: "/docs/develop/mobile-releases" },
      { text: "Contributing", link: "/docs/develop/contributing" },
      {
        text: "Guidelines",
        link: "/docs/develop/guidelines/",
        collapsed: true,
        items: [
          { text: "Design decisions", link: "/docs/develop/guidelines/design-decisions" },
          { text: "Code style", link: "/docs/develop/guidelines/code-style" },
          { text: "Writing docs", link: "/docs/develop/guidelines/documentation" },
        ],
      },
    ],
  },
  {
    text: "Internals",
    collapsed: true,
    items: [
      { text: "Architecture", link: "/docs/internals/" },
      { text: "Configuration", link: "/docs/internals/configuration" },
      { text: "Federation protocol", link: "/docs/internals/federation-protocol" },
      { text: "Message search", link: "/docs/internals/search" },
      { text: "Sessions", link: "/docs/internals/sessions" },
      { text: "Voice authorisation", link: "/docs/internals/voice-authorization" },
      { text: "Private media", link: "/docs/internals/private-media" },
      { text: "User vaults", link: "/docs/internals/user-vault" },
      { text: "Encrypted conversations", link: "/docs/internals/e2ee" },
      { text: "Mobile push", link: "/docs/internals/mobile-push" },
      { text: "Desktop app", link: "/docs/internals/desktop" },
      { text: "Mobile app", link: "/docs/internals/mobile" },
      {
        text: "Backend",
        collapsed: true,
        items: [
          { text: "Service layer", link: "/docs/internals/backend/service-layer" },
          { text: "Permissions", link: "/docs/internals/backend/permissions" },
          { text: "Permission caching", link: "/docs/internals/backend/permission-caching" },
          { text: "LiveKit", link: "/docs/internals/backend/livekit" },
        ],
      },
      {
        text: "Frontend",
        collapsed: true,
        items: [
          { text: "Data stores", link: "/docs/internals/frontend/data-stores" },
          { text: "Fusion", link: "/docs/internals/frontend/fusion" },
          { text: "Glass, blur & motion", link: "/docs/internals/frontend/effects" },
        ],
      },
      {
        text: "Features",
        collapsed: true,
        items: [
          { text: "Messages", link: "/docs/internals/features/messages" },
          { text: "Notifications", link: "/docs/internals/features/notifications" },
          { text: "People", link: "/docs/internals/features/people" },
          { text: "Servers", link: "/docs/internals/features/servers" },
          { text: "Voice & streams", link: "/docs/internals/features/voice" },
          { text: "Soundboard", link: "/docs/internals/features/soundboard" },
          { text: "Activities", link: "/docs/internals/features/activities" },
          { text: "Calendars & events", link: "/docs/internals/features/calendar-events" },
          { text: "Profiles & badges", link: "/docs/internals/features/profiles-and-badges" },
          { text: "HDR screen sharing", link: "/docs/internals/features/hdr-screen-sharing" },
        ],
      },
    ],
  },
];

const description = "A self-hostable chat platform: servers, channels, DMs, and voice, video and screen-sharing.";

// Mermaid code blocks render as diagrams, in the browser, with nothing fetched from elsewhere
export default withMermaid(
  defineConfig({
    title: "Refract.Chat",
    description,
    lang: "en",
    cleanUrls: true,
    appearance: "force-dark",
    lastUpdated: false,
    // setup docs link to the local dev servers; every other dead link fails the build
    ignoreDeadLinks: "localhostLinks",
    markdown: {
      languageAlias: { env: "dotenv" },
    },
    vite: {
      plugins: [
        {
          // the default theme's Google Fonts import is stripped from the build only; `vitepress dev` would still fetch it
          name: "drop-theme-google-fonts",
          enforce: "pre",
          transform(code: string, id: string) {
            if (!id.endsWith("theme-default/styles/fonts.css")) return null;
            return code.replace(/\/\* webfont-marker-begin \*\/[\s\S]*?\/\* webfont-marker-end \*\//, "");
          },
        },
      ],
    },
    head: [
      ["link", { rel: "icon", href: "/brand/icon.ico", sizes: "any" }],
      ["link", { rel: "icon", type: "image/png", href: "/brand/icon-32.png", sizes: "32x32" }],
      ["link", { rel: "apple-touch-icon", href: "/brand/icon-180.png" }],
      ["meta", { name: "theme-color", content: "#080d18" }],
    ],
    themeConfig: {
      logo: "/brand/icon-64.png",
      nav: [
        { text: "Home", link: "/" },
        { text: "Docs", link: "/docs/", activeMatch: "^/docs/" },
        { text: "Download", link: "/download" },
      ],
      sidebar: { "/docs/": sidebar },
      outline: { level: [2, 3] },
      search: {
        provider: "local",
        options: {
          // the generated SDK reference would swamp results; it has its own sidebar
          _render(src, env, md) {
            return env.relativePath.startsWith("docs/api/reference/") ? "" : md.render(src, env);
          },
        },
      },
      footer: {
        message:
          "Released under the GNU Affero General Public License v3.0 or later. The SDK and mobile app are MIT-licensed.",
      },
    },
  }),
);
