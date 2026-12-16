// The legacy build carries the polyfills (Map#getOrInsertComputed and the like)
// that Safari and older Chromium need; the modern build expects them built in.
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

/** where pdfjsAssetsPlugin (vite.config.js) serves what pdf.js fetches by name, on this page's own origin */
const assets = () => new URL(`${import.meta.env.BASE_URL}pdfjs/`, window.location.href).href;

/** Why a PDF couldn't be opened, in words for the viewer. */
export class PdfOpenError extends Error {}

/**
 * Open a PDF that has already been downloaded with the session. It is parsed in
 * pdf.js's worker; nothing in it runs (pdf.js has no eval, and its scripting
 * engine is never loaded), and nothing outside this origin is fetched for it.
 * Aborting stops the parse and frees the worker's copy.
 */
export async function openPdf(data: Blob, signal: AbortSignal): Promise<PDFDocumentProxy> {
  const bytes = new Uint8Array(await data.arrayBuffer());
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
  const base = assets();
  const task = getDocument({
    data: bytes,
    wasmUrl: `${base}wasm/`,
    standardFontDataUrl: `${base}standard_fonts/`,
    cMapUrl: `${base}cmaps/`,
    iccUrl: `${base}iccs/`,
    enableXfa: false,
    // the whole file is already here; nothing is fetched in ranges
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
  });
  // asked for a password: refused, so the viewer can say why instead of waiting forever
  task.onPassword = () => void task.destroy();
  const abort = () => void task.destroy();
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await task.promise;
  } catch (error) {
    if (signal.aborted) throw error;
    const name = (error as { name?: string })?.name;
    throw new PdfOpenError(
      name === "PasswordException" || task.destroyed
        ? "This PDF is protected with a password. Download it to open it in another app."
        : "This PDF couldn't be opened. It may be damaged; download it to try another app.",
    );
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
