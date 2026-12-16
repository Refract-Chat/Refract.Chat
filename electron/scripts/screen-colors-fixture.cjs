// Run by check-screen-colors.mjs in a separate Electron/profile, never in the live app.
const { app, BrowserWindow, desktopCapturer, session, screen } = require("electron");
const { writeFileSync } = require("node:fs");
const { createServer } = require("node:http");
const path = require("node:path");
const { configureScreenCapture } = require("../dist/main/screenPicker.js");
if (process.argv.includes("--legacy")) app.commandLine.appendSwitch("disable-features", "AllowWgcScreenCapturer");
configureScreenCapture(process.platform, app.commandLine);
const root = process.argv[2];
app.setPath("userData", root);
const result = { electron: process.versions.electron, chromium: process.versions.chrome, captures: [] };
const finish = (error) => {
  if (error) result.error = String(error);
  writeFileSync(path.join(root, "result.json"), JSON.stringify(result));
  app.exit(error ? 1 : 0);
};
setTimeout(() => finish(new Error("Capture check timed out")), 35000);

(async () => {
  result.features = {
    enabled: app.commandLine.getSwitchValue("enable-features"),
    disabled: app.commandLine.getSwitchValue("disable-features"),
  };
  await app.whenReady();
  const display = screen.getPrimaryDisplay();
  result.display = { label: display.label, scaleFactor: display.scaleFactor, colorSpace: display.colorSpace };
  const grays = [0, 32, 64, 96, 128, 160, 192, 224, 255];
  const colors = [
    ...grays.map((v) => [v, v, v]),
    [192, 32, 32],
    [32, 192, 32],
    [32, 32, 192],
    [192, 192, 32],
    [32, 192, 192],
    [192, 32, 192],
    [96, 128, 160],
    [160, 96, 128],
    [128, 160, 96],
  ];
  // Loopback is a secure context for getDisplayMedia; no external website is loaded.
  const server = createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end('<!doctype html><title>Refract capture color check</title><body style="margin:0"></body>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const chart = new BrowserWindow({
    x: display.workArea.x + 20,
    y: display.workArea.y + 20,
    width: Math.min(900, display.workArea.width - 40),
    height: 240,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    show: false,
    webPreferences: { backgroundThrottling: false },
  });
  await chart.loadURL(url);
  await chart.webContents.executeJavaScript(`{
    document.body.style.cssText = 'margin:0;display:grid;grid-template-columns:repeat(9,1fr);grid-template-rows:repeat(2,120px)';
    for (const rgb of ${JSON.stringify(colors)}) {
      const patch = document.createElement('div');patch.style.background = 'rgb('+rgb.join(',')+')';document.body.append(patch);
    }
    const tick = document.createElement('span');tick.style.cssText = 'position:absolute;left:0;top:0';document.body.append(tick);
    let count=0;setInterval(()=>{tick.textContent=String(++count)},100);
  }`);
  chart.showInactive();
  const receiver = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await receiver.loadURL(url);
  const bounds = chart.getContentBounds();
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    if (request.frame !== receiver.webContents.mainFrame) return callback({});
    try {
      const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
      const source = sources.find((s) => s.display_id === String(display.id));
      callback(source ? { video: source } : {});
    } catch {
      callback({});
    }
  });
  // Exercise repeated capture starts as well as the outgoing/decoded video.
  for (let attempt = 1; attempt <= 2; attempt++) {
    const area = {
      x: (bounds.x - display.bounds.x) / display.bounds.width,
      y: (bounds.y - display.bounds.y) / display.bounds.height,
      width: bounds.width / display.bounds.width,
      height: bounds.height / display.bounds.height,
    };
    const measurement = await receiver.webContents.executeJavaScript(
      `(${measure.toString()})(${JSON.stringify({ colors, area })})`,
      true,
    );
    result.captures.push({ attempt, ...measurement });
  }
  if (result.captures.some((c) => c.captureMaxError > 6 || c.receivedMaxError > 10)) {
    throw new Error(
      "Color patches changed during capture or WebRTC. Check HDR is enabled and the chart is unobscured.",
    );
  }
  finish();
})().catch(finish);

async function measure({ colors, area }) {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { width: { ideal: 1920, max: 1920 }, height: { ideal: 1080, max: 1920 }, frameRate: { ideal: 30, max: 30 } },
    audio: false,
  });
  const sender = new RTCPeerConnection({ iceServers: [] });
  const receiver = new RTCPeerConnection({ iceServers: [] });
  const local = document.createElement("video");
  const remote = document.createElement("video");
  local.muted = remote.muted = true;
  const sample = (video) => {
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(video, 0, 0);
    return colors.map((expected, i) => {
      const x = Math.round((area.x + area.width * (((i % 9) + 0.5) / 9)) * canvas.width);
      const y = Math.round((area.y + area.height * ((Math.floor(i / 9) + 0.5) / 2)) * canvas.height);
      const rgb = Array.from(ctx.getImageData(x, y, 1, 1).data).slice(0, 3);
      return { expected, rgb };
    });
  };
  const gathered = (pc) =>
    new Promise((resolve) => {
      if (pc.iceGatheringState === "complete") return resolve();
      pc.addEventListener("icegatheringstatechange", () => {
        if (pc.iceGatheringState === "complete") resolve();
      });
    });
  try {
    local.srcObject = stream;
    await local.play();
    const incoming = new Promise((resolve) => {
      receiver.ontrack = (event) => resolve(event.track);
    });
    const track = stream.getVideoTracks()[0];
    track.contentHint = "detail";
    const rtp = sender.addTrack(track, stream);
    const parameters = rtp.getParameters();
    if (parameters.encodings.length) {
      parameters.encodings[0].maxBitrate = 8000000;
      await rtp.setParameters(parameters);
    }
    await sender.setLocalDescription(await sender.createOffer());
    await gathered(sender);
    await receiver.setRemoteDescription(sender.localDescription);
    await receiver.setLocalDescription(await receiver.createAnswer());
    await gathered(receiver);
    await sender.setRemoteDescription(receiver.localDescription);
    remote.srcObject = new MediaStream([await incoming]);
    await remote.play();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const capture = sample(local);
    const received = sample(remote);
    const maxError = (samples) =>
      Math.max(...samples.flatMap(({ expected, rgb }) => rgb.map((v, c) => Math.abs(v - expected[c]))));
    return {
      settings: track.getSettings(),
      captureMaxError: maxError(capture),
      receivedMaxError: maxError(received),
      capture,
      received,
    };
  } finally {
    stream.getTracks().forEach((track) => track.stop());
    sender.close();
    receiver.close();
    local.srcObject = remote.srcObject = null;
  }
}
