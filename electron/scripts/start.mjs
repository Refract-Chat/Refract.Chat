/**
 * Starts the app in development, where it loads the page from the frontend's
 * Vite dev server (yarn --cwd ../frontend start, with the backend running)
 * rather than from a build. A script rather than `NODE_ENV=development
 * electron .`, which Windows' shell cannot run.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const electronDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// from Node, the electron package is the path to its binary, which it downloads on first use
const binary = createRequire(import.meta.url)("electron");

const app = spawn(binary, [electronDir], { stdio: "inherit", env: { ...process.env, NODE_ENV: "development" } });
app.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
