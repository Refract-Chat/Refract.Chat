import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const generator = fileURLToPath(new URL("../scripts/third-party-notices.mjs", import.meta.url));
const packages = {
  "third-party": fileURLToPath(new URL("./", import.meta.url)),
  desktop: fileURLToPath(new URL("../electron/", import.meta.url)),
};

/** Serve the same notices as release builds without requiring a build before yarn start. */
export function thirdPartyNoticesPlugin() {
  return {
    name: "third-party-notices",
    apply: "serve",
    configureServer(server) {
      // Generate only requested lists, once per server run. Web development does
      // not need Electron installed; only the desktop app requests its list.
      const lists = new Map();
      server.middlewares.use(async (request, response, next) => {
        if (request.method !== "GET" && request.method !== "HEAD") return next();
        const pathname = request.url?.split("?")[0];
        const name = Object.keys(packages).find((name) => pathname === `${server.config.base}licenses/${name}.json`);
        if (!name) return next();
        try {
          if (!lists.has(name)) {
            lists.set(
              name,
              run(process.execPath, [generator, ".", "-", "--extra", "licenses.extra.json"], {
                cwd: packages[name],
                maxBuffer: 16 * 1024 * 1024,
              }).then(({ stdout }) => stdout),
            );
          }
          const json = await lists.get(name);
          response.setHeader("Content-Type", "application/json; charset=utf-8");
          response.setHeader("Cache-Control", "no-cache");
          response.end(request.method === "HEAD" ? undefined : json);
        } catch (error) {
          lists.delete(name);
          next(error);
        }
      });
    },
  };
}
