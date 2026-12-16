"use strict";

const { realpathSync } = require("node:fs");
const { createRequire } = require("node:module");

// EAS 25.3.0 requests Apple's maximum 20-minute JWT lifetime. Apple can reject
// that boundary with 401; leave a margin while keeping normal token refreshes.
// https://github.com/expo/eas-cli/issues/4462
const MAX_TOKEN_SECONDS = 900;

try {
  // Resolve the globally installed CLI's own dependency, even when its bin is
  // a symlink. This preload applies only to the EAS process that invokes it.
  const easRequire = createRequire(realpathSync(process.argv[1]));
  if (easRequire("../package.json").name !== "eas-cli") {
    throw new Error("Unexpected CLI");
  }
  const apple = easRequire("@expo/apple-utils");
  const OriginalToken = apple.Token;
  const descriptor = Object.getOwnPropertyDescriptor(apple, "Token");
  if (
    !descriptor?.configurable ||
    typeof OriginalToken !== "function" ||
    typeof OriginalToken.sign !== "function" ||
    ["getToken", "refresh", "hasExpired", "getDurationMilliseconds"].some(
      (method) => typeof OriginalToken.prototype[method] !== "function",
    )
  ) {
    throw new Error("Unexpected Apple token interface");
  }

  class ShorterAppleToken extends OriginalToken {
    constructor(options) {
      // Adjust the constructor option, so both the signed expiry and the
      // cached token's refresh time use the same lifetime. Keep shorter values.
      super({
        ...options,
        duration: Math.min(options.duration ?? MAX_TOKEN_SECONDS, MAX_TOKEN_SECONDS),
      });
    }
  }

  Object.defineProperty(apple, "Token", {
    value: ShorterAppleToken,
    configurable: true,
    enumerable: descriptor.enumerable,
  });
  process.stderr.write("[eas-apple-auth] Apple API token lifetime capped at 900 seconds.\n");
} catch {
  // Do not print dependency errors, options, or authentication material.
  process.stderr.write(
    "[eas-apple-auth] Could not apply the Apple token lifetime fix. Check the installed EAS CLI and @expo/apple-utils interfaces before retrying.\n",
  );
  process.exit(1);
}
