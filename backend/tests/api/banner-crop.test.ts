import { before, after, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import sharp from "sharp";
import { MediaType, MAX_PROFILE_IMAGE_PIXELS, type ICropRect, type IMediaType } from "@refract-chat/sdk";
import { createTestServer, createTestUser, setTestConfig } from "../helpers";
import { makeImage, makeSidewaysJpeg, makeAnimatedGif, makeWebm, probeStreams, uploadBinary } from "../images";
import ProfileImageService, { parseCrop, TURN_ANIMATION_FRAMES } from "../../src/services/profileImage";
import ProfileVideoService from "../../src/services/profileVideo";
import database from "../../models";

const image = (
  buffer: Buffer,
  mediaType: IMediaType = MediaType.USER_BANNER,
  crop: ICropRect = { x: -32, y: -16, width: 128, height: 64 },
) =>
  ProfileImageService.prepare(buffer, mediaType, {
    animatedAllowed: true,
    allowedExtensions: ["png", "jpg", "gif", "webp", "avif"],
    crop,
  });
const pixels = async (buffer: Buffer, page = 0) =>
  sharp(buffer, { page, pages: 1 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const rgba = (decoded: Awaited<ReturnType<typeof pixels>>, x: number, y: number) =>
  Array.from(decoded.data.subarray((y * decoded.info.width + x) * 4, (y * decoded.info.width + x) * 4 + 4));

describe("banner framing", () => {
  it("adds transparent margins while preserving the original image position and pixels", async () => {
    const source = await makeImage({ width: 64, height: 32 });
    for (const type of [MediaType.USER_BANNER, MediaType.SERVER_BANNER]) {
      const output = await image(source, type);
      const decoded = await pixels(output.buffer);
      assert.deepEqual([decoded.info.width, decoded.info.height], [128, 64]);
      assert.equal(rgba(decoded, 0, 0)[3], 0);
      assert.equal(rgba(decoded, 31, 16)[3], 0);
      assert.deepEqual(rgba(decoded, 32, 16), [88, 101, 242, 255]);
      assert.equal(rgba(decoded, 95, 47)[3], 255);
      assert.equal(rgba(decoded, 96, 47)[3], 0);
    }
  });

  it("allows positive offsets to crop one side and add space on the opposite side", async () => {
    const output = await image(await makeImage({ width: 64, height: 32 }), MediaType.USER_BANNER, {
      x: 16,
      y: 8,
      width: 96,
      height: 48,
    });
    const decoded = await pixels(output.buffer);
    assert.deepEqual([decoded.info.width, decoded.info.height], [96, 48]);
    assert.deepEqual(rgba(decoded, 0, 0), [88, 101, 242, 255]);
    assert.equal(rgba(decoded, 47, 23)[3], 255);
    assert.equal(rgba(decoded, 48, 23)[3], 0);
  });

  it("pads every GIF frame without flattening the animation", async () => {
    const output = await image(await makeAnimatedGif(), MediaType.SERVER_BANNER, {
      x: -4,
      y: -4,
      width: 16,
      height: 16,
    });
    const metadata = await sharp(output.buffer, { animated: true }).metadata();
    assert.deepEqual([output.extension, metadata.pages, metadata.width, metadata.pageHeight], ["gif", 2, 16, 16]);
    const first = await pixels(output.buffer, 0),
      second = await pixels(output.buffer, 1);
    assert.equal(rgba(first, 0, 0)[3], 0);
    assert.equal(rgba(second, 0, 0)[3], 0);
    assert.deepEqual(rgba(first, 7, 7), [255, 0, 0, 255]);
    assert.deepEqual(rgba(second, 7, 7), [0, 0, 0, 255]);
  });

  it("uses oriented dimensions for JPEG padding and outputs PNG to retain transparency", async () => {
    const output = await image(await makeSidewaysJpeg(60, 40), MediaType.USER_BANNER, {
      x: -10,
      y: -10,
      width: 60,
      height: 80,
    });
    const metadata = await sharp(output.buffer).metadata();
    assert.deepEqual(
      [output.extension, metadata.width, metadata.height, metadata.orientation],
      ["png", 60, 80, undefined],
    );
    const decoded = await pixels(output.buffer);
    assert.equal(rgba(decoded, 0, 0)[3], 0);
    assert.equal(rgba(decoded, 10, 10)[3], 255);
    assert.equal(rgba(decoded, 49, 69)[3], 255);
    assert.equal(rgba(decoded, 50, 69)[3], 0);
  });

  it("bounds output before padding extreme source-aspect crops and refuses unbounded or blank frames", async () => {
    const source = await makeImage({ width: 8, height: 8192 });
    const output = await image(source, MediaType.USER_BANNER, { x: -49148, y: -12288, width: 98304, height: 32768 });
    const metadata = await sharp(output.buffer).metadata();
    assert.deepEqual([metadata.width, metadata.height], [2400, 800]);
    assert.ok(metadata.width! * metadata.height! <= MAX_PROFILE_IMAGE_PIXELS);
    for (const crop of [
      { x: -1e9, y: 0, width: 1e9, height: 4 },
      { x: 0, y: 0, width: 1e9, height: 1e9 },
      { x: 999, y: 999, width: 10, height: 10 },
    ]) {
      await assert.rejects(
        image(await makeImage({ width: 64, height: 32 }), MediaType.USER_BANNER, crop),
        /frame is too large|outside the picture/,
      );
    }
    await assert.rejects(
      ProfileImageService.prepare(await makeImage({ width: 64, height: 32 }), MediaType.USER_ICON, {
        animatedAllowed: true,
        allowedExtensions: ["png"],
        crop: { x: -1, y: 0, width: 64, height: 32 },
      }),
    );
  });
});

describe("turned picture framing", () => {
  /** 64×32: the left half red, the right half blue */
  const twoTone = (format: "png" | "jpeg" = "png") =>
    sharp({ create: { width: 64, height: 32, channels: 3, background: "#ff0000" } })
      .composite([
        {
          input: { create: { width: 32, height: 32, channels: 3, background: "#0000ff" } },
          left: 32,
          top: 0,
        },
      ])
      .toFormat(format, format === "jpeg" ? { quality: 100, chromaSubsampling: "4:4:4" } : {})
      .toBuffer();
  const red = (pixel: number[]) => pixel[0] > 200 && pixel[2] < 60 && pixel[3] === 255;
  const blue = (pixel: number[]) => pixel[2] > 200 && pixel[0] < 60 && pixel[3] === 255;

  it("reads an optional rotation after the crop, within one turn and to two decimal places", () => {
    assert.deepEqual(parseCrop("1,2,3,4"), { x: 1, y: 2, width: 3, height: 4 });
    assert.deepEqual(parseCrop("1,2,3,4,90"), { x: 1, y: 2, width: 3, height: 4, rotation: 90 });
    assert.deepEqual(parseCrop("1,2,3,4,-90"), { x: 1, y: 2, width: 3, height: 4, rotation: 270 });
    assert.deepEqual(parseCrop("-1,-2,3,4,12.5", true), { x: -1, y: -2, width: 3, height: 4, rotation: 12.5 });
    // a whole turn is no turn, and is cropped the ordinary way
    assert.deepEqual(parseCrop("1,2,3,4,360"), { x: 1, y: 2, width: 3, height: 4 });
    assert.deepEqual(parseCrop("1,2,3,4,0"), { x: 1, y: 2, width: 3, height: 4 });
    for (const value of ["1,2,3,4,", "1,2,3,4,abc", "1,2,3,4,1234", "1,2,3,4,1.234", "1,2,3,4,90,1", "1,2,3,4,1e2"]) {
      assert.equal(parseCrop(value, true), null, value);
    }
  });

  it("turns a picture by quarter turns exactly, keeping its format when nothing is left blank", async () => {
    // clockwise: the left of the picture goes to the top
    const quarter = await image(await twoTone(), MediaType.SERVER_BANNER, {
      x: 0,
      y: 0,
      width: 32,
      height: 64,
      rotation: 90,
    });
    const decoded = await pixels(quarter.buffer);
    assert.deepEqual([quarter.extension, decoded.info.width, decoded.info.height], ["png", 32, 64]);
    assert.ok(red(rgba(decoded, 16, 8)) && red(rgba(decoded, 2, 30)));
    assert.ok(blue(rgba(decoded, 16, 56)) && blue(rgba(decoded, 29, 34)));

    const half = await pixels(
      (await image(await twoTone(), MediaType.USER_BANNER, { x: 0, y: 0, width: 64, height: 32, rotation: 180 }))
        .buffer,
    );
    assert.ok(blue(rgba(half, 8, 16)) && red(rgba(half, 56, 16)));

    const jpeg = await image(await twoTone("jpeg"), MediaType.USER_BANNER, {
      x: 0,
      y: 0,
      width: 32,
      height: 64,
      rotation: 270,
    });
    const turned = await pixels(jpeg.buffer);
    assert.deepEqual([jpeg.extension, turned.info.width, turned.info.height], ["jpg", 32, 64]);
    assert.ok(blue(rgba(turned, 16, 8)) && red(rgba(turned, 16, 56)));
  });

  it("turns a banner by any angle about its centre, leaving the corners of the frame transparent", async () => {
    // 64×32 turned 45° sits in a 68×68 box: red toward the top left, blue toward the bottom right
    for (const format of ["png", "jpeg"] as const) {
      const output = await image(await twoTone(format), MediaType.SERVER_BANNER, {
        x: 0,
        y: 0,
        width: 68,
        height: 68,
        rotation: 45,
      });
      const decoded = await pixels(output.buffer);
      // JPEG has no transparency to leave around the picture
      assert.deepEqual([output.extension, decoded.info.width, decoded.info.height], ["png", 68, 68]);
      assert.ok(red(rgba(decoded, 24, 24)), format);
      assert.ok(blue(rgba(decoded, 44, 44)), format);
      for (const [x, y] of [
        [1, 1],
        [66, 1],
        [1, 66],
        [66, 66],
        [50, 14],
      ]) {
        assert.equal(rgba(decoded, x, y)[3], 0, `${format} ${x},${y}`);
      }
    }
    // the crop need not hold the whole picture: this one is moved so its left third is blank
    const shifted = await pixels(
      (await image(await twoTone(), MediaType.USER_BANNER, { x: -30, y: 20, width: 60, height: 28, rotation: 45 }))
        .buffer,
    );
    assert.deepEqual([shifted.info.width, shifted.info.height], [60, 28]);
    assert.equal(rgba(shifted, 4, 14)[3], 0);
    assert.ok(red(rgba(shifted, 52, 4)));
  });

  it("scales a turned picture down to what its kind is stored at, measuring the crop on the full-size picture", async () => {
    const large = await sharp(await twoTone())
      .resize(6000, 3000, { kernel: "nearest" })
      .png()
      .toBuffer();
    const output = await image(large, MediaType.USER_BANNER, { x: 0, y: 0, width: 3000, height: 6000, rotation: 90 });
    const decoded = await pixels(output.buffer);
    assert.deepEqual([decoded.info.width, decoded.info.height], [400, 800]);
    assert.ok(red(rgba(decoded, 200, 100)) && blue(rgba(decoded, 200, 700)));
  });

  it("keeps a turned profile picture on the picture, and refuses a crop that leaves it", async () => {
    const source = await sharp(await twoTone())
      .resize(200, 200, { fit: "fill", kernel: "nearest" })
      .png()
      .toBuffer();
    const options = { animatedAllowed: true, allowedExtensions: ["png"] };
    // a 200×200 picture turned 45° is a diamond in a 283×283 box; this square sits inside it
    const output = await ProfileImageService.prepare(source, MediaType.USER_ICON, {
      ...options,
      crop: { x: 82, y: 82, width: 120, height: 120, rotation: 45 },
    });
    const decoded = await pixels(output.buffer);
    assert.deepEqual([output.extension, decoded.info.width, decoded.info.height], ["png", 120, 120]);
    for (const [x, y] of [
      [0, 0],
      [119, 0],
      [0, 119],
      [119, 119],
      [60, 60],
    ]) {
      assert.equal(rgba(decoded, x, y)[3], 255, `${x},${y}`);
    }
    assert.ok(red(rgba(decoded, 20, 20)) && blue(rgba(decoded, 100, 100)));
    // a profile picture framed past the turned picture's edges keeps the blank space there
    const loose = await ProfileImageService.prepare(source, MediaType.USER_ICON, {
      ...options,
      crop: { x: 0, y: 0, width: 283, height: 283, rotation: 45 },
    });
    const spaced = await pixels(loose.buffer);
    assert.equal(loose.extension, "png");
    assert.equal(rgba(spaced, 0, 0)[3], 0);
    assert.equal(rgba(spaced, Math.floor(spaced.info.width / 2), Math.floor(spaced.info.height / 2))[3], 255);
    for (const crop of [
      { x: 0, y: 0, width: 30, height: 30, rotation: 45 },
      { x: 400, y: 0, width: 30, height: 30, rotation: 45 },
      { x: 0, y: 0, width: 1e9, height: 1e9, rotation: 45 },
    ]) {
      await assert.rejects(image(source, MediaType.USER_BANNER, crop), /outside the picture|frame is too large/);
    }
  });

  it("measures a turned crop on a sideways JPEG the right way up", async () => {
    // stored 60×40 with EXIF turning it to 40×60; a further quarter turn makes it 60×40 again
    const output = await image(await makeSidewaysJpeg(60, 40), MediaType.USER_BANNER, {
      x: 0,
      y: 0,
      width: 60,
      height: 40,
      rotation: 90,
    });
    const metadata = await sharp(output.buffer).metadata();
    assert.deepEqual(
      [output.extension, metadata.width, metadata.height, metadata.orientation],
      ["jpg", 60, 40, undefined],
    );
  });

  it("turns every frame of an animation and keeps it moving at its own pace", async () => {
    const frame = (red: number) =>
      sharp({ create: { width: 8, height: 8, channels: 3, background: { r: red, g: 0, b: 0 } } })
        .png()
        .toBuffer();
    const source = await sharp(await Promise.all([frame(255), frame(0)]), { join: { animated: true } })
      .gif({ delay: [120, 340], loop: 3 })
      .toBuffer();
    for (const [rotation, size] of [
      [90, 8],
      [45, 12],
    ]) {
      const output = await image(source, MediaType.SERVER_BANNER, { x: 0, y: 0, width: size, height: size, rotation });
      const metadata = await sharp(output.buffer, { animated: true }).metadata();
      assert.deepEqual(
        [output.extension, metadata.pages, metadata.width, metadata.pageHeight, metadata.delay, metadata.loop],
        ["gif", 2, size, size, [120, 340], 3],
      );
      const first = await pixels(output.buffer, 0),
        second = await pixels(output.buffer, 1);
      const middle = Math.floor(size / 2);
      assert.deepEqual(rgba(first, middle, middle), [255, 0, 0, 255]);
      assert.deepEqual(rgba(second, middle, middle), [0, 0, 0, 255]);
      if (rotation === 45) {
        assert.equal(rgba(first, 0, 0)[3], 0);
        assert.equal(rgba(second, 11, 11)[3], 0);
      }
    }
  });

  /** an animation whose frames are each one flat colour */
  const flatFrames = (size: number, colours: number[][]) => {
    const frame = size * size * 3;
    const data = Buffer.alloc(frame * colours.length);
    colours.forEach((colour, index) => data.fill(Buffer.from(colour), index * frame, (index + 1) * frame));
    return sharp(data, { raw: { width: size, height: size * colours.length, channels: 3, pageHeight: size } })
      .gif()
      .toBuffer();
  };

  it("turns a long animation, reading its frames in more than one go and keeping them in order", async () => {
    // Frames used to be read one at a time, each read decoding every frame
    // before it, so this many of this size was refused as too much work. They
    // are now read together, as many as fit in memory at once: 62 here, then 18.
    const size = 512,
      count = 80;
    // each frame says which it is: the ones in red, the tens in green
    const source = await flatFrames(
      size,
      Array.from({ length: count }, (_, index) => [(index % 10) * 25, Math.floor(index / 10) * 30, 60]),
    );
    assert.equal((await sharp(source, { animated: true }).metadata()).pages, count);
    const output = await image(source, MediaType.USER_ICON, { x: 0, y: 0, width: size, height: size, rotation: 90 });
    const decoded = await sharp(output.buffer, { animated: true }).raw().toBuffer({ resolveWithObject: true });
    const { width, pageHeight, pages, channels } = decoded.info;
    assert.deepEqual([output.extension, pages, width === pageHeight, width <= size], ["gif", count, true, true]);
    for (let page = 0; page < count; page++) {
      const centre = ((page * pageHeight! + Math.floor(pageHeight! / 2)) * width + Math.floor(width / 2)) * channels;
      const [red, green] = [decoded.data[centre], decoded.data[centre + 1]];
      assert.equal(Math.round(red / 25) + 10 * Math.round(green / 30), page, `frame ${page}`);
    }
  });

  it("refuses to turn an animation with more frames than it will turn, and still crops it", async () => {
    // Each frame is turned on its own, at a cost however small it is, so it is
    // the count that is limited: a small file can hold thousands of tiny frames.
    const size = 8;
    const frames = TURN_ANIMATION_FRAMES + 1;
    const source = await flatFrames(
      size,
      Array.from({ length: frames }, (_, index) => [index % 2 ? 0 : 255, 0, 0]),
    );
    const crop = { x: 0, y: 0, width: size, height: size };
    const started = Date.now();
    await assert.rejects(
      image(source, MediaType.USER_ICON, { ...crop, rotation: 10 }),
      new RegExp(`at most ${TURN_ANIMATION_FRAMES} frames can be turned; this one has ${frames}`),
    );
    assert.ok(Date.now() - started < 2000, "refused before any frame is turned");

    // a short one is still turned, and the long one is still cropped, as it always was
    const within = await sharp(source, { pages: 2 }).gif().toBuffer();
    const turned = await image(within, MediaType.USER_ICON, { ...crop, rotation: 10 });
    assert.equal((await sharp(turned.buffer, { animated: true }).metadata()).pages, 2);
    const cropped = await image(source, MediaType.USER_ICON, crop);
    assert.equal((await sharp(cropped.buffer, { animated: true }).metadata()).pages, frames);
  });
});

describe("banner upload crop API", () => {
  let httpServer: http.Server, baseUrl: string;
  let user: Awaited<ReturnType<typeof createTestUser>>;
  before(async () => ({ httpServer, baseUrl } = await createTestServer()));
  beforeEach(async () => {
    user = await createTestUser("banner-crop@test.com");
  });
  after(() => httpServer.close());

  it("rejects claimed server-banner images whose bytes are not an image, even without a crop", async () => {
    const upload = await uploadBinary(
      baseUrl,
      user.token,
      MediaType.SERVER_BANNER,
      "banner.png",
      Buffer.from("BBBB", "base64"),
      "image/png",
    );
    assert.equal(upload.status, 400);
    assert.match(upload.json.error.message, /isn't a picture/);
    assert.equal(await database.Media.count(), 0);
  });

  it("accepts signed banner crops on the existing upload endpoint and rejects them for avatars", async () => {
    const source = await makeImage({ width: 64, height: 32 });
    for (const type of [MediaType.USER_BANNER, MediaType.SERVER_BANNER]) {
      const uploaded = await uploadBinary(
        baseUrl,
        user.token,
        type,
        "banner.png",
        source,
        "image/png",
        "-32,-16,128,64",
      );
      assert.equal(uploaded.status, 200, JSON.stringify(uploaded.json));
      const row = await database.Media.findByPk(uploaded.json.media.id);
      assert.equal(row.mediaType, type);
      assert.equal(row.extension, "png");
    }
    assert.equal(
      (
        await uploadBinary(
          baseUrl,
          user.token,
          MediaType.USER_ICON,
          "avatar.png",
          source,
          "image/png",
          "-32,-16,128,64",
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await uploadBinary(
          baseUrl,
          user.token,
          MediaType.SERVER_BANNER,
          "banner.png",
          source,
          "image/png",
          "-999999,0,999999,32",
        )
      ).status,
      400,
    );
  });

  it("reframes profile WebM banners with bounded black margins and preserves their poster", async function () {
    const clip = makeWebm({ width: 320, height: 180 });
    if (!clip || !(await ProfileVideoService.isAvailable())) this.skip();
    await setTestConfig({ "profiles.videoImages": true, "profiles.animatedImages": true });
    const output = await ProfileVideoService.prepare(clip!, MediaType.USER_BANNER, {
      crop: { x: -160, y: -90, width: 640, height: 360 },
    });
    assert.deepEqual(probeStreams(output.buffer), [{ type: "video", width: 640, height: 360 }]);
    const decoded = await pixels(output.poster);
    assert.deepEqual([decoded.info.width, decoded.info.height], [640, 360]);
    const border = rgba(decoded, 16, 16);
    assert.ok(border.slice(0, 3).every((value) => value < 8));
    assert.ok(
      rgba(decoded, 320, 180)
        .slice(0, 3)
        .some((value) => value > 20),
    );
    const upload = await uploadBinary(
      baseUrl,
      user.token,
      MediaType.USER_BANNER,
      "banner.webm",
      clip!,
      "video/webm",
      "-160,-90,640,360",
    );
    assert.equal(upload.status, 200, JSON.stringify(upload.json));
    const row = await database.Media.findByPk(upload.json.media.id);
    assert.equal(row.extension, "webm");
    assert.ok(row.mediaSize > 0);
    await assert.rejects(
      ProfileVideoService.prepare(clip!, MediaType.USER_ICON, { crop: { x: -160, y: -90, width: 640, height: 360 } }),
    );
  });

  it("accepts a turned crop on the upload endpoint, with or without blank space, for banners and profile pictures", async () => {
    const source = await makeImage({ width: 64, height: 32 });
    const banner = await uploadBinary(
      baseUrl,
      user.token,
      MediaType.SERVER_BANNER,
      "banner.png",
      source,
      "image/png",
      "0,0,68,68,45",
    );
    assert.equal(banner.status, 200, JSON.stringify(banner.json));
    const avatar = await uploadBinary(
      baseUrl,
      user.token,
      MediaType.USER_ICON,
      "avatar.png",
      source,
      "image/png",
      "0,16,32,32,90",
    );
    assert.equal(avatar.status, 200, JSON.stringify(avatar.json));
    // a profile picture may be framed past the turned picture's edges too
    const spaced = await uploadBinary(
      baseUrl,
      user.token,
      MediaType.USER_ICON,
      "avatar.png",
      source,
      "image/png",
      "0,0,68,68,45",
    );
    assert.equal(spaced.status, 200, JSON.stringify(spaced.json));
    // but not with a crop that takes in none of it, or a rotation that is not a number
    for (const crop of ["0,0,8,8,45", "0,0,32,32,ninety"]) {
      const refused = await uploadBinary(
        baseUrl,
        user.token,
        MediaType.USER_ICON,
        "avatar.png",
        source,
        "image/png",
        crop,
      );
      assert.equal(refused.status, 400, crop);
    }
  });

  it("turns a profile WebM before cropping it, by quarter turns and by other angles", async function () {
    const clip = makeWebm({ width: 320, height: 180 });
    if (!clip || !(await ProfileVideoService.isAvailable())) this.skip();
    await setTestConfig({ "profiles.videoImages": true, "profiles.animatedImages": true });
    const quarter = await ProfileVideoService.prepare(clip!, MediaType.USER_BANNER, {
      crop: { x: 0, y: 0, width: 180, height: 320, rotation: 90 },
    });
    assert.deepEqual(probeStreams(quarter.buffer), [{ type: "video", width: 180, height: 320 }]);
    // 320×180 turned 30° sits in a 368×316 box, with nothing of the video in the box's corners
    const tilted = await ProfileVideoService.prepare(clip!, MediaType.USER_BANNER, {
      crop: { x: 0, y: 0, width: 368, height: 316, rotation: 30 },
    });
    assert.deepEqual(probeStreams(tilted.buffer), [{ type: "video", width: 368, height: 316 }]);
    const poster = await pixels(tilted.poster);
    assert.ok(
      rgba(poster, 3, 3)
        .slice(0, 3)
        .every((value) => value < 8),
    );
    assert.ok(
      rgba(poster, 184, 158)
        .slice(0, 3)
        .some((value) => value > 20),
    );
    // a profile picture is cut from the turned video the same way, and may reach past it
    const icon = await ProfileVideoService.prepare(clip!, MediaType.USER_ICON, {
      crop: { x: 130, y: 100, width: 100, height: 100, rotation: 30 },
    });
    assert.deepEqual(probeStreams(icon.buffer), [{ type: "video", width: 100, height: 100 }]);
    const whole = await ProfileVideoService.prepare(clip!, MediaType.USER_ICON, {
      crop: { x: 0, y: 0, width: 368, height: 316, rotation: 30 },
    });
    assert.deepEqual(probeStreams(whole.buffer), [{ type: "video", width: 368, height: 316 }]);
    const reaching = await ProfileVideoService.prepare(clip!, MediaType.USER_ICON, {
      crop: { x: -50, y: -50, width: 200, height: 200, rotation: 30 },
    });
    assert.deepEqual(probeStreams(reaching.buffer), [{ type: "video", width: 200, height: 200 }]);
  });
});
