"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Some tests exercise production/development middleware by changing NODE_ENV.
// Their dotenv imports must still never read the operator's .env.
if (!process.env.TEST_SETTINGS_ENV_PATH) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "refract-test-settings-"));
  process.env.TEST_SETTINGS_ENV_PATH = path.join(directory, "settings.env");
  process.once("exit", () => fs.rmSync(directory, { recursive: true, force: true }));
}
process.env.DOTENV_CONFIG_PATH = process.env.TEST_SETTINGS_ENV_PATH;
// media and keys: a worker's own, beside its dotenv file
process.env.DATA_DIR = process.env.DATA_DIR || path.dirname(process.env.TEST_SETTINGS_ENV_PATH);
fs.writeFileSync(process.env.TEST_SETTINGS_ENV_PATH, "");
// Older migrations call config() directly instead of dotenv/config, which does
// not consult DOTENV_CONFIG_PATH. Give those calls the same isolated default.
const dotenv = require("dotenv");
const loadEnvironment = dotenv.config;
dotenv.config = (options = {}) => loadEnvironment({ path: process.env.DOTENV_CONFIG_PATH, ...options });

process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL || "error";

process.env.JWT_SECRET = "abc123456789xyz";

// The suite flushes its Redis database before every test, so never inherit the
// development Redis from .env or the shell. Locally this is the redis_test service
// in docker-compose.yaml; CI supplies its own service through REDIS_URL.
process.env.REDIS_URL =
  process.env.TEST_REDIS_URL || (process.env.CI && process.env.REDIS_URL) || "redis://127.0.0.1:16389/0";

// Never inherit provider credentials from the shell or the development .env.
process.env.SMTP_HOST = "";
process.env.SMTP_PORT = "";
process.env.SMTP_USER = "";
process.env.SMTP_PASSWORD = "";

// Message search runs on the in-memory engine. Set TEST_MEILI_URL to run the
// suite against a real Meilisearch instead; its own index prefix keeps it clear
// of a development index, which each test would otherwise wipe.
process.env.MEILI_URL = process.env.TEST_MEILI_URL || "";
process.env.MEILI_MASTER_KEY = process.env.TEST_MEILI_MASTER_KEY || "";
process.env.MEILI_INDEX_PREFIX = process.env.TEST_MEILI_INDEX_PREFIX || "refract_test_";

// The public instance endpoint requires both its domain and voice URL. Supply
// them before application modules load so CI never depends on a local .env.
process.env.BASE_DOMAIN = "test.example.test";
process.env.BASE_URL = "https://test.example.test";
process.env.LIVEKIT_PUBLIC_URL = "wss://test.public.example.org";

process.env.LIVEKIT_API_KEY = "test-key";
process.env.LIVEKIT_API_SECRET = "test-secret";

// The test MinIO (docker compose locally, the silo service in CI) only takes
// these. Set outright rather than as defaults: on protected branches GitLab
// gives every job the real AWS keys meant for the desktop update feed, which
// MinIO refuses. A profile or session token would override or spoil them.
process.env.AWS_ACCESS_KEY_ID = "minioadmin";
process.env.AWS_SECRET_ACCESS_KEY = "minioadmin";
process.env.AWS_REGION = "us-east-1";
delete process.env.AWS_SESSION_TOKEN;
delete process.env.AWS_PROFILE;

// media is stored locally unless a test switches to S3 (tests/storage.ts); instance settings start at
// their defaults with every test, as the database is cleared
process.env.MEDIA_STORAGE = "local";
for (const name of ["S3_BUCKET", "S3_REGION", "S3_ENDPOINT", "S3_PUBLIC_BASE_URL", "S3_KEY_PREFIX"])
  delete process.env[name];

module.exports = {
  // require: ["tsx/cjs"],
  require: ["tsx/cjs", "tests/.mocharc.rootHooks.ts"],
  extensions: ["ts"],
  spec: ["tests/**/*.test.ts"],
  timeout: 15000,
  exit: true,
  parallel: false,
  recursive: true,
};
