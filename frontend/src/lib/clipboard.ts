import { toast } from "sonner";

/** Pasted text with only \n line breaks, which is all the composer holds; Windows copies \r\n. */
export function pastedText(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** copy text, saying so either way - "User ID copied", or why it could not be */
export async function copyToClipboard(value: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(`${what} copied`);
  } catch {
    // a denied clipboard permission, or an insecure origin
    toast.error(`Could not copy the ${what.toLowerCase()}.`);
  }
}

/**
 * Copy an image, saying so either way. Browsers only accept PNG on the
 * clipboard, and decode it more strictly than an <img> does, so every image is
 * redrawn as a fresh PNG first; an animated GIF copies as its first frame.
 */
export async function copyImageToClipboard(image: Blob | (() => Promise<Blob>)): Promise<void> {
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      toast.error(
        window.isSecureContext
          ? "This browser does not support copying images. Use Download instead."
          : "Copying images requires HTTPS or localhost. Use Download instead.",
      );
      return;
    }

    // Start the clipboard write inside the click handler. Awaiting a fetch or
    // image decode first loses the user gesture in browsers such as Safari.
    // ClipboardItem accepts the PNG promise and waits for the image itself.
    const png = Promise.resolve()
      .then(() => (typeof image === "function" ? image() : image))
      .then(toPng);
    // A denied write may reject before the browser consumes the PNG promise.
    void png.catch(() => {});
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    toast.success("Image copied");
  } catch {
    toast.error("Could not copy the image.");
  }
}

// decoded through an <img>, which forgives files that createImageBitmap rejects
async function toPng(image: Blob): Promise<Blob> {
  const url = URL.createObjectURL(image);
  try {
    const element = new Image();
    element.src = url;
    await element.decode();
    const canvas = document.createElement("canvas");
    canvas.width = element.naturalWidth;
    canvas.height = element.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2d canvas");
    context.drawImage(element, 0, 0);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("could not encode png"))), "image/png"),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}
