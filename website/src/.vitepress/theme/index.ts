import type { Theme } from "vitepress";
import DefaultTheme from "vitepress/theme";
import { h } from "vue";
import DownloadPage from "./components/DownloadPage.vue";
import Screenshot from "./components/Screenshot.vue";
import "./style.css";

export default {
  extends: DefaultTheme,
  // the home page's screenshot sits between the hero and the feature grid
  Layout: () => h(DefaultTheme.Layout, null, { "home-hero-after": () => h(Screenshot) }),
  enhanceApp({ app }) {
    app.component("DownloadPage", DownloadPage);
  },
} satisfies Theme;
