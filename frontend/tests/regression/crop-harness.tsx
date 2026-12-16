import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import type { IAvatarShape } from "@refract-chat/sdk";
import { ImageCropDialog, type ImageCropResult } from "../../src/components/ImageCropDialog";
import "./styles.css";

/** a 600×300 picture: the left half red, the right half blue */
async function makePicture(): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = 600;
  canvas.height = 300;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#ff0000";
  context.fillRect(0, 0, 300, 300);
  context.fillStyle = "#0000ff";
  context.fillRect(300, 0, 300, 300);
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((result) => resolve(result!), "image/png"));
  return new File([blob], "picture.png", { type: "image/png" });
}

/** the colour at the middle of an image, as [r, g, b] */
async function middleColour(url: string): Promise<number[]> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0);
  const [r, g, b] = context.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data;
  return [r, g, b];
}

/** the opacity, 0 to 255, at each corner of an image */
async function cornerAlphas(url: string): Promise<number[]> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0);
  return [
    [0, 0],
    [canvas.width - 1, 0],
    [0, canvas.height - 1],
    [canvas.width - 1, canvas.height - 1],
  ].map(([x, y]) => context.getImageData(x, y, 1, 1).data[3]);
}

const results: ImageCropResult[] = [];
(window as any).cropProbe = { results, middleColour, cornerAlphas };

const params = new URLSearchParams(location.search);
const aspect = Number(params.get("aspect") ?? 1);
const shape = (params.get("shape") ?? undefined) as IAvatarShape | undefined;
// a banner, which may leave space around the picture
const padding = params.has("padding");

function Probe() {
  const [file, setFile] = useState<File | null>(null);
  const [count, setCount] = useState(0);
  return (
    <>
      <button onClick={async () => setFile(await makePicture())}>Choose picture</button>
      <output data-testid="applied">{count}</output>
      <ImageCropDialog
        file={file}
        aspect={aspect}
        shape={shape}
        allowPadding={padding}
        title="Position your picture"
        onCancel={() => setFile(null)}
        onConfirm={(result) => {
          results.push(result);
          setCount(results.length);
          setFile(null);
        }}
      />
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Probe />);
