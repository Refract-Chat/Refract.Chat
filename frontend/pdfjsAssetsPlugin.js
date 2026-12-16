import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

/**
 * The files pdf.js fetches for itself while drawing a PDF, served at /pdfjs/
 * under their own names (it asks for them by name, so they can't be hashed):
 * the decoders for scanned pages (JBIG2, JPEG 2000) and colour profiles, the
 * standard fonts a PDF may use without embedding, and the character maps of
 * CJK text. A document only fetches what it needs. The decoders' JavaScript
 * fallbacks and the PDF scripting engine are left out: WebAssembly is allowed
 * by the app's CSP, and the viewer never runs a PDF's scripts.
 */
const require = createRequire(import.meta.url);
const root = path.dirname(require.resolve("pdfjs-dist/package.json"));
const FOLDERS = ["wasm", "standard_fonts", "cmaps", "iccs"];
const LEFT_OUT = /(_nowasm_fallback\.js|^quickjs)/;
const SAFE_NAME = /^[A-Za-z0-9_.-]+$/;

function files() {
  return FOLDERS.flatMap((folder) =>
    readdirSync(path.join(root, folder))
      .filter((name) => SAFE_NAME.test(name) && !LEFT_OUT.test(name))
      .map((name) => ({ folder, name })),
  );
}

export function pdfjsAssetsPlugin() {
  return {
    name: "pdfjs-assets",
    configureServer(server) {
      const served = new Set(files().map(({ folder, name }) => `/pdfjs/${folder}/${name}`));
      server.middlewares.use((request, response, next) => {
        const url = (request.url ?? "").split("?")[0];
        if (!served.has(url)) return next();
        const [, , folder, name] = url.split("/");
        response.setHeader("Content-Type", name.endsWith(".wasm") ? "application/wasm" : "application/octet-stream");
        response.end(readFileSync(path.join(root, folder, name)));
      });
    },
    generateBundle() {
      for (const { folder, name } of files()) {
        this.emitFile({
          type: "asset",
          fileName: `pdfjs/${folder}/${name}`,
          source: readFileSync(path.join(root, folder, name)),
        });
      }
    },
  };
}
