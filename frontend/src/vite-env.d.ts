/// <reference types="vite/client" />

// What this build is (vite.config.js); unset in builds that don't use that config (the regression harness)
interface ImportMetaEnv {
  readonly BUILD_VERSION?: string;
  readonly BUILD_GIT_BRANCH?: string | null;
  readonly BUILD_GIT_COMMIT?: string | null;
}
