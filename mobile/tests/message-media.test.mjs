import assert from "node:assert/strict";
import { test } from "node:test";
import { splitContent } from "../src/lib/messageContent.ts";
import * as videoSeek from "../src/lib/videoSeek.ts";
import { createHookRenderer } from "./helpers/native-hooks.mjs";
import { nativeModule } from "./helpers/native-module.mjs";

test("message links coexist with mentions and GIFs without changing displayed text", () => {
  const gif = "<gif:klipy/a.gif:100x100>";
  const content = `Hi <@user:12>, watch https://youtu.be/clip?t=2. ${gif}`;
  const { parts, gifs } = splitContent(content);
  assert.deepEqual(
    parts.map((part) => part.kind),
    ["text", "mention", "text", "link", "text"],
  );
  assert.equal(parts[1].mention.id, 12);
  assert.deepEqual(parts[3], { kind: "link", text: "https://youtu.be/clip?t=2", href: "https://youtu.be/clip?t=2" });
  assert.equal(parts[4].text, ". ");
  assert.equal(gifs[0].token, gif);
  assert.equal(
    splitContent("`https://example.com` \\https://example.com").parts.some((part) => part.kind === "link"),
    false,
  );
});

test("external links go directly to the OS and unsafe schemes never reach it", async (t) => {
  const openURL = t.mock.fn(async () => {});
  const { openExternalUrl } = nativeModule("../src/lib/links.ts", { "react-native": { Linking: { openURL } } });
  await openExternalUrl("HTTPS://YouTube.COM/watch?v=abc");
  assert.deepEqual(openURL.mock.calls[0].arguments, ["https://youtube.com/watch?v=abc"]);
  await assert.rejects(openExternalUrl("file:///private/secret"));
  await assert.rejects(openExternalUrl("javascript:alert(1)"));
  assert.equal(openURL.mock.callCount(), 1);
  openURL.mock.mockImplementation(async () => {
    throw new Error("No browser");
  });
  await assert.rejects(openExternalUrl("https://example.com"), /No browser/);
});

const mediaHelpers = (fileSystem = {}, video = {}, platform = "android", manipulator = {}) =>
  nativeModule("../src/lib/media.ts", {
    "expo-file-system": fileSystem,
    "expo-image-manipulator": manipulator,
    "expo-video": video,
    "react-native": { Platform: { OS: platform } },
    "./diskCache": nativeModule("../src/lib/diskCache.ts", { "expo-file-system": fileSystem }),
  });

/** expo-file-system's File and Directory over a set of saved paths. */
function fakeFiles(t) {
  const saved = new Set();
  const written = new Map();
  const join = (parts) => parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
  class Directory {
    constructor(...parts) {
      this.uri = join(parts);
    }
    create() {}
  }
  class File {
    constructor(...parts) {
      this.uri = join(parts);
    }
    get exists() {
      return saved.has(this.uri);
    }
    get name() {
      return this.uri.split("/").pop();
    }
    get parentDirectory() {
      return new Directory(this.uri.slice(0, this.uri.lastIndexOf("/")));
    }
    write(content) {
      written.set(this.uri, content);
    }
    async move(target) {
      saved.delete(this.uri);
      saved.add(target.uri);
      this.uri = target.uri;
    }
    static downloadFileAsync = t.mock.fn(async (_url, file) => {
      saved.add(file.uri);
      return file;
    });
  }
  return { saved, written, Directory, File, Paths: { cache: "file:///cache" } };
}

const instance = "https://chat.example.com";
const owner = { instanceUrl: instance, userId: 7 };
const accountCache = "file:///cache/data/accounts/https_chat.example.com/7";

test("private videos download with the session into the account's cache and bypass the native shared cache", async (t) => {
  const files = fakeFiles(t);
  const { File } = files;
  const { videoSource } = mediaHelpers(files);
  const media = { url: "/api/v1/media/message_attachment/clip-id", extension: "mp4" };
  assert.deepEqual(await videoSource(owner, "session-token", media), {
    uri: `${accountCache}/attachments/clip-id.mp4`,
    contentType: "progressive",
    useCaching: false,
  });
  assert.equal(File.downloadFileAsync.mock.calls[0].arguments[0], `${instance}${media.url}`);
  assert.deepEqual(File.downloadFileAsync.mock.calls[0].arguments[2], {
    headers: { Authorization: "Bearer session-token" },
    idempotent: true,
  });
  await videoSource(owner, "session-token", media);
  await videoSource(owner, "session-token", { ...media, url: `${instance}${media.url}` });
  assert.equal(File.downloadFileAsync.mock.callCount(), 1, "reopening a downloaded video should reuse its local bytes");
  for (const url of [
    "https://chat.example.com.other.test/clip.mp4",
    "https://other.test/clip.webm",
    "file:///cache/clip.mp4",
  ]) {
    const source = await videoSource(owner, "session-token", { url });
    assert.equal(source.uri, url);
    assert.equal(source.headers, undefined);
  }
  assert.equal((await videoSource(owner, null, { url: "/clip.mp4" })).headers, undefined);
  assert.equal(await videoSource(owner, "session-token", { url: "" }), null);
});

test("video attachments are recognized by case-insensitive extension or filename", () => {
  const { isVideoMedia } = mediaHelpers();
  for (const media of [
    { extension: "webm" },
    { extension: ".MP4" },
    { filename: "clip.M4V" },
    { filename: "clip.mov", extension: "" },
  ]) {
    assert.equal(isVideoMedia(media), true);
  }
  for (const media of [{ extension: "jpg" }, { filename: "clip.webm.exe" }, {}])
    assert.equal(isVideoMedia(media), false);
  const { isAudioMedia } = mediaHelpers();
  for (const media of [{ extension: "MP3" }, { filename: "note.m4a" }, { extension: ".opus" }])
    assert.equal(isAudioMedia(media), true);
  assert.equal(isAudioMedia({ extension: "mp4" }), false);
});

test("the player page plays the original file and reads only the attachment cache", async (t) => {
  const files = fakeFiles(t);
  const { File, written } = files;
  const ios = mediaHelpers(files, {}, "ios");
  const media = { url: "/api/v1/media/message_attachment/clip", extension: "webm" };
  const uri = await ios.playbackUri(owner, "session", media);
  assert.equal(uri, `${accountCache}/attachments/clip.webm`);
  assert.equal(File.downloadFileAsync.mock.calls[0].arguments[0], `${instance}${media.url}`, "never a converted copy");
  assert.deepEqual(File.downloadFileAsync.mock.calls[0].arguments[2].headers, { Authorization: "Bearer session" });

  const { page, readAccess } = ios.playerPage(owner, `${accountCache}/attachments/a</script>.webm`);
  assert.equal(readAccess, `${accountCache}/attachments`);
  assert.ok(page.startsWith(`${readAccess}/`));
  assert.ok(written.get(page).includes(`"${accountCache}/attachments/a\\u003c/script>.webm"`));

  for (const each of [{ extension: "webm" }, { extension: ".OGG" }, { filename: "voice.opus" }])
    assert.equal(ios.decodesNatively(each), false);
  for (const each of [{ extension: "mp4" }, { extension: "mp3" }]) assert.equal(ios.decodesNatively(each), true);
  assert.equal(mediaHelpers().decodesNatively({ extension: "webm" }), true, "Android decodes WebM itself");
});

test("the player plays the cached file in a web view, drives it with app controls and keeps close in the app", async (t) => {
  let hardwareBack;
  let gestureBack;
  let appState;
  const injected = [];
  const goBack = t.mock.fn();
  const removeBack = t.mock.fn();
  const pageFor = t.mock.fn((uri) => ({ page: "file:///cache/player.html", readAccess: "file:///cache", uri }));
  const props = {
    navigation: { canGoBack: () => true, goBack },
    route: { params: { media: { guid: "clip-guid", url: "/clip.webm", extension: "webm", filename: "clip.webm" } } },
  };
  const saved = [];
  const stopAsked = [];
  let saving = null;
  let VideoPlayerScreen;
  const renderer = createHookRenderer(() => VideoPlayerScreen(props));
  ({ VideoPlayerScreen } = nativeModule("../src/screens/VideoPlayerScreen.tsx", {
    react: renderer.react,
    "react-native": {
      View: "View",
      Pressable: "Pressable",
      ActivityIndicator: "Spinner",
      AppState: {
        addEventListener: (_name, handler) => {
          appState = handler;
          return { remove() {} };
        },
      },
      BackHandler: {
        addEventListener: (_name, handler) => {
          hardwareBack = handler;
          return { remove: removeBack };
        },
      },
    },
    "react-native-gesture-handler": { GestureDetector: "GestureDetector" },
    "react-native-reanimated": { __esModule: true, default: { View: "AnimatedView" } },
    "react-native-webview": { WebView: "WebView" },
    "@react-navigation/native": {
      // runs once, as the screen gains focus; the cleanup is its blur
      useFocusEffect: (effect) => renderer.react.useEffect(effect, []),
    },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    "../components/Button": { Button: "Button" },
    "../components/Icon": { Icon: "Icon" },
    "../components/Text": { Text: "Text" },
    "../components/VideoSeekBar": { VideoSeekBar: "VideoSeekBar" },
    "../contexts/SessionContext": {
      useSession: () => ({ instanceUrl: "https://chat.example.com", token: "session" }),
    },
    "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
    "../hooks/useCacheOwner": { useCacheOwner: () => owner },
    "../hooks/useSwipeBack": {
      useSwipeBack: (back) => {
        gestureBack = back;
        return { style: {}, headerGesture: {} };
      },
    },
    "../hooks/useAttachmentDownload": {
      useSaveAttachment: () => (media) => saved.push(media.guid),
      useAttachmentDownload: (guid) => (guid === "clip-guid" ? saving : null),
      confirmStopDownload: (media) => stopAsked.push(media.guid),
    },
    "../lib/attachmentDownloads": { downloadProgress: ({ received, total }) => `Downloading ${received} of ${total}` },
    "../lib/media": {
      ...mediaHelpers(),
      playbackUri: async (_owner, _token, media) => `file:///cache${media.url}`,
      playerPage: pageFor,
    },
    "../theme": { alpha: () => "" },
  }));
  t.after(() => renderer.unmount());
  const find = (node, test) => {
    if (!node || typeof node !== "object") return;
    if (test(node)) return node;
    for (const child of [node.props?.children].flat()) {
      const match = find(child, test);
      if (match) return match;
    }
  };
  const byType = (type) => find(renderer.tree, (node) => node.type === type);
  const button = (title) => find(renderer.tree, (node) => node.type === "Button" && node.props.title === title);

  renderer.flush();
  assert.equal(byType("WebView"), undefined, "nothing plays before the file is downloaded");
  await new Promise(setImmediate);
  renderer.flush();
  assert.deepEqual(
    pageFor.mock.calls[0].arguments,
    [owner, "file:///cache/clip.webm"],
    "the original file, never a converted copy",
  );
  const web = byType("WebView");
  assert.equal(web.props.allowingReadAccessToURL, "file:///cache");
  assert.equal(web.props.mediaPlaybackRequiresUserAction, false);
  web.props.ref.current = { injectJavaScript: (script) => injected.push(script) };

  // the page reports where it is, and the app's controls drive it
  web.props.onMessage({
    nativeEvent: { data: JSON.stringify({ type: "state", time: 30, duration: 120, playing: true }) },
  });
  renderer.flush();
  assert.equal(byType("Spinner"), undefined);
  assert.deepEqual([byType("VideoSeekBar").props.time, byType("VideoSeekBar").props.duration], [30, 120]);
  button("+10s").props.onPress();
  button("Pause").props.onPress();
  byType("VideoSeekBar").props.onSeek(115);
  renderer.flush();
  button("+10s").props.onPress();
  assert.deepEqual(injected, [
    "player.seek(40); true;",
    "player.pause(); true;",
    "player.seek(115); true;",
    "player.seek(120); true;",
  ]);

  // leaving the app pauses: it may keep running in the background for a call
  appState("background");
  assert.equal(injected.at(-1), "player.pause(); true;");

  // Android back, the close button and a swipe pop the route only once
  assert.equal(hardwareBack(), true);
  find(renderer.tree, (node) => node.props?.accessibilityLabel === "Close player").props.onPress();
  gestureBack();
  assert.equal(goBack.mock.callCount(), 1);

  // a page that cannot play says why and still offers to save the file, showing how far that has got
  web.props.onMessage({ nativeEvent: { data: JSON.stringify({ type: "error", code: 4 }) } });
  renderer.flush();
  assert.equal(byType("WebView"), undefined);
  assert.ok(JSON.stringify(renderer.tree).includes("format not supported"));
  assert.equal(button("Save file").props.icon, "download");
  button("Save file").props.onPress();
  assert.deepEqual(saved, ["clip-guid"]);
  saving = { received: 10, total: 40 };
  renderer.flush();
  assert.equal(button("Save file"), undefined);
  assert.equal(button("Downloading 10 of 40").props.icon, "x");
  button("Downloading 10 of 40").props.onPress();
  assert.deepEqual(stopAsked, ["clip-guid"]);
  assert.deepEqual(saved, ["clip-guid"], "pressing it while it downloads starts no other");
  renderer.unmount();
  assert.equal(removeBack.mock.callCount(), 1);
});

test("video positions read as players show them, and a seek bar touch maps onto the video", () => {
  assert.deepEqual([0, 5.9, 65, 600, 3600, 3729, -4, NaN].map(videoSeek.formatPlaybackTime), [
    "0:00",
    "0:05",
    "1:05",
    "10:00",
    "1:00:00",
    "1:02:09",
    "0:00",
    "0:00",
  ]);
  assert.equal(videoSeek.seekTime(50, 200, 120), 30);
  assert.equal(videoSeek.seekTime(-20, 200, 120), 0);
  assert.equal(videoSeek.seekTime(260, 200, 120), 120);
  assert.equal(videoSeek.seekTime(50, 0, 120), 0);
  assert.deepEqual([12.5, 0, NaN, Infinity, null, undefined].map(videoSeek.seekableDuration), [12.5, 0, 0, 0, 0, 0]);
});

test("the player's seek bar follows a drag and seeks where it is let go", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const player = { duration: 120, currentTime: 30 };
  let config;
  const props = {
    get time() {
      return player.currentTime;
    },
    get duration() {
      return player.duration;
    },
    onSeek: (seconds) => (player.currentTime = seconds),
    disabled: false,
  };
  let VideoSeekBar;
  const renderer = createHookRenderer(() => VideoSeekBar(props));
  ({ VideoSeekBar } = nativeModule("../src/components/VideoSeekBar.tsx", {
    react: renderer.react,
    "react-native": {
      View: "View",
      PanResponder: {
        create: (options) => {
          config = options;
          return { panHandlers: { onResponderGrant: "pan" } };
        },
      },
    },
    "../contexts/ThemeContext": { makeStyles: () => () => ({}) },
    "../lib/videoSeek": videoSeek,
    "../theme": { alpha: () => "", radius: {} },
    "./Text": { Text: "Text" },
  }));
  t.after(() => renderer.unmount());
  const find = (node, test) => {
    if (!node || typeof node !== "object") return;
    if (test(node)) return node;
    for (const child of [node.props?.children].flat()) {
      const match = find(child, test);
      if (match) return match;
    }
  };
  const times = () =>
    [renderer.tree.props.children[0], renderer.tree.props.children[2]].map((label) => label.props.children[0]);
  renderer.flush();
  const track = () => find(renderer.tree, (node) => node.props?.accessibilityRole === "adjustable");
  track().props.onLayout({ nativeEvent: { layout: { width: 200 } } });
  renderer.flush();
  assert.deepEqual(times(), ["0:30", "2:00"]);
  assert.equal(track().props.onResponderGrant, "pan");

  // the bar follows the finger, and the player moves only when it lets go
  assert.equal(config.onStartShouldSetPanResponder(), true);
  config.onPanResponderGrant({ nativeEvent: { locationX: 100 } });
  config.onPanResponderMove({}, { dx: 50 });
  renderer.flush();
  assert.deepEqual(times(), ["1:30", "2:00"]);
  assert.equal(player.currentTime, 30);
  config.onPanResponderRelease({}, { dx: 400 });
  renderer.flush();
  assert.equal(player.currentTime, 120);
  assert.deepEqual(times(), ["2:00", "2:00"]);

  // and a screen reader's swipe steps it as the buttons beside it do
  track().props.onAccessibilityAction({ nativeEvent: { actionName: "decrement" } });
  renderer.flush();
  assert.equal(player.currentTime, 110);
  t.mock.timers.tick(1000);
  renderer.flush();
  assert.deepEqual(times(), ["1:50", "2:00"]);

  // nothing to drag while loading, nor along a video with no length
  props.disabled = true;
  renderer.flush();
  assert.equal(config.onStartShouldSetPanResponder(), false);
  props.disabled = false;
  player.duration = NaN;
  renderer.flush();
  assert.equal(config.onStartShouldSetPanResponder(), false);
  assert.equal(renderer.tree.type, "Text");
});

test("video thumbnails are kept as JPEGs, made by one muted player at a time, and reused without one", async (t) => {
  const files = fakeFiles(t);
  const players = [];
  const frames = [
    { id: "first", release: t.mock.fn() },
    { id: "second", release: t.mock.fn() },
  ];
  let finishFirst;
  const firstFrame = new Promise((resolve) => (finishFirst = resolve));
  const createVideoPlayer = t.mock.fn(() => {
    const index = players.length;
    const player = {
      release: t.mock.fn(),
      replaceAsync: t.mock.fn(async () => {}),
      generateThumbnailsAsync: t.mock.fn(async () => {
        assert.equal(player.muted, true);
        assert.equal(player.audioMixingMode, "mixWithOthers");
        if (index === 0) return firstFrame;
        if (index === 2) throw new Error("Unsupported codec");
        return [frames[index]];
      }),
    };
    players.push(player);
    return player;
  });
  const released = [];
  const ImageManipulator = {
    manipulate: (frame) => ({
      renderAsync: async () => ({
        saveAsync: async (options) => {
          assert.equal(options.format, "jpeg");
          const uri = `file:///cache/ImageManipulator/${frame.id}.jpg`;
          files.saved.add(uri);
          return { uri };
        },
        release: () => released.push(`image ${frame.id}`),
      }),
      release: () => released.push(`context ${frame.id}`),
    }),
  };
  const { videoThumbnail, clearAttachmentPreviews } = mediaHelpers(files, { createVideoPlayer }, "android", {
    ImageManipulator,
    SaveFormat: { JPEG: "jpeg" },
  });
  const media = (name) => ({ url: `/api/v1/media/message_attachment/${name}`, extension: "mp4" });
  const kept = (name) => `${accountCache}/thumbnails/_api_v1_media_message_attachment_${name}.jpg`;
  const first = videoThumbnail(owner, "token", media("first"));
  const duplicate = videoThumbnail(owner, "token", media("first"));
  const second = videoThumbnail(owner, "token", media("second"));
  assert.equal(first, duplicate);
  await new Promise(setImmediate);
  assert.equal(players.length, 1, "a second decoder must wait for the first to release");
  finishFirst([frames[0]]);
  assert.equal(await first, kept("first"));
  assert.equal(await second, kept("second"));
  assert.ok(files.saved.has(kept("first")) && !files.saved.has("file:///cache/ImageManipulator/first.jpg"));
  assert.equal(players[0].release.mock.callCount(), 1);
  assert.equal(players[1].release.mock.callCount(), 1);
  assert.equal(frames[0].release.mock.callCount(), 1);
  assert.deepEqual(released, ["image first", "context first", "image second", "context second"]);
  assert.equal(await videoThumbnail(owner, "token", media("first")), kept("first"));
  assert.equal(players.length, 2, "a kept thumbnail needs no player, nor the video");
  await assert.rejects(videoThumbnail(owner, "token", media("broken")), /Unsupported codec/);
  assert.equal(players[2].release.mock.callCount(), 1);
  clearAttachmentPreviews();
  const pending = videoThumbnail(owner, "new-token", media("third"));
  clearAttachmentPreviews();
  await assert.rejects(pending, /session has ended/);
  assert.equal(players.length, 3, "signing out must cancel queued thumbnail generation");
});

test("a video card shows its thumbnail, opens without one, and shows its download only while it is being saved", async (t) => {
  for (const fails of [false, true]) {
    const hooks = [];
    let index = 0;
    let cleanup;
    let runEffect = true;
    let download = null;
    const frame = "file:///cache/thumbnails/clip.jpg";
    const onOpen = t.mock.fn();
    const onLongPress = t.mock.fn();
    const thumbnail = t.mock.fn(async () => {
      if (fails) throw new Error("Unsupported thumbnail codec");
      return frame;
    });
    const createElement = (type, props, ...children) => ({ type, props: { ...props, children } });
    const { AttachmentVideo } = nativeModule("../src/components/AttachmentVideo.tsx", {
      react: {
        __esModule: true,
        default: { createElement },
        useState: (initial) => {
          const slot = index++;
          if (!(slot in hooks)) hooks[slot] = initial;
          return [hooks[slot], (value) => (hooks[slot] = value)];
        },
        useEffect: (effect) => {
          if (runEffect) cleanup = effect();
        },
      },
      "react-native": { ActivityIndicator: "Spinner", Pressable: "Pressable", View: "View" },
      "expo-image": { Image: "Image" },
      "../contexts/SessionContext": {
        useSession: () => ({ instanceUrl: "https://chat.example.com", token: "session" }),
      },
      "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
      "../hooks/useAttachmentDownload": { useAttachmentDownload: (guid) => (guid === "clip-guid" ? download : null) },
      "../hooks/useCacheOwner": { useCacheOwner: () => owner },
      "../lib/media": { videoThumbnail: thumbnail, formatBytes: () => "1 KB", decodesNatively: () => true },
      "../theme": {},
      "./AttachmentFile": { AttachmentFile: "AttachmentFile" },
      "./Icon": { Icon: "Icon" },
      "./Text": { Text: "Text" },
    });
    function render() {
      index = 0;
      const element = AttachmentVideo({
        media: { guid: "clip-guid", url: "/clip.webm", extension: "webm", filename: "clip.webm", size: 1024 },
        onOpen,
        onLongPress,
      });
      runEffect = false;
      const [card, row] = element.props.children;
      return { card, row };
    }
    let { card, row } = render();
    assert.equal(row, null);
    card.props.onPress();
    assert.equal(onOpen.mock.callCount(), 1, "the video can open before thumbnail generation finishes");
    assert.equal(card.props.accessibilityLabel, "Play clip.webm");
    await new Promise(setImmediate);
    download = { received: 10, total: 40 };
    ({ card, row } = render());
    assert.equal(row.type, "AttachmentFile");
    assert.equal(row.props.media.guid, "clip-guid");
    card.props.onPress();
    assert.equal(onOpen.mock.callCount(), 2, "the video still plays while it is being saved");
    const preview = card.props.children[0];
    assert.deepEqual(preview.props.children[0]?.props.source ?? null, fails ? null : { uri: frame });
    card.props.onLongPress();
    assert.equal(onLongPress.mock.callCount(), 1);
    assert.equal(thumbnail.mock.callCount(), 1);
    assert.deepEqual(thumbnail.mock.calls[0].arguments, [owner, "session", { url: "/clip.webm", extension: "webm" }]);
    cleanup();
  }
});

test("a file attachment saves when pressed, shows how far its download has got, and offers to stop it", (t) => {
  const downloads = new Map();
  const stopAsked = [];
  const createElement = (type, props, ...children) => ({ type, props: { ...props, children } });
  const { AttachmentFile } = nativeModule("../src/components/AttachmentFile.tsx", {
    react: { __esModule: true, default: { createElement } },
    "react-native": { Pressable: "Pressable", View: "View" },
    "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
    "../hooks/useAttachmentDownload": {
      useAttachmentDownload: (guid) => downloads.get(guid) ?? null,
      confirmStopDownload: (media) => stopAsked.push(media.guid),
    },
    "../lib/attachmentDownloads": {
      downloadProgress: ({ received, total }) => `Downloading ${received} of ${total}`,
    },
    "../lib/media": { formatBytes: (bytes) => (bytes ? `${bytes} B` : "") },
    "../theme": { radius: {} },
    "./Icon": { Icon: "Icon" },
    "./Text": { Text: "Text" },
  });
  const media = { guid: "g1", url: "/api/v1/media/message_attachment/g1", filename: "report.pdf", size: 2048 };
  const texts = (node) =>
    !node || typeof node !== "object"
      ? []
      : [
          ...(node.type === "Text" ? [[node.props.children].flat().join("")] : []),
          ...[node.props?.children].flat().flatMap(texts),
        ];
  const icons = (node) =>
    !node || typeof node !== "object"
      ? []
      : [...(node.type === "Icon" ? [node.props.name] : []), ...[node.props?.children].flat().flatMap(icons)];
  const onOpen = t.mock.fn();

  let row = AttachmentFile({ media, kind: "file", onOpen, maxWidth: 300 });
  assert.deepEqual(texts(row), ["report.pdf", "2048 B"]);
  assert.equal(icons(row).at(-1), "download");
  assert.equal(row.props.accessibilityHint, "Saves the file");
  row.props.onPress();
  assert.equal(onOpen.mock.callCount(), 1);

  // while it downloads, pressing it asks to stop rather than starting another
  downloads.set("g1", { received: 512, total: 2048 });
  row = AttachmentFile({ media, kind: "file", onOpen, maxWidth: 300 });
  assert.deepEqual(texts(row), ["report.pdf", "Downloading 512 of 2048"]);
  assert.equal(icons(row).at(-1), "x");
  row.props.onPress();
  assert.deepEqual(stopAsked, ["g1"]);
  assert.equal(onOpen.mock.callCount(), 1);
  const bar = JSON.stringify(row).match(/"width":"(\d+)%"/);
  assert.equal(bar?.[1], "25");

  // one not sent yet has nothing to fetch, so pressing it does nothing
  downloads.clear();
  row = AttachmentFile({ media, kind: "file", maxWidth: 300 });
  assert.equal(row.props.onPress, undefined);
  assert.equal(row.props.disabled, true);

  // audio plays when pressed, and a picture that couldn't be shown says so
  row = AttachmentFile({ media: { ...media, filename: "song.mp3" }, kind: "audio", onOpen, maxWidth: 300 });
  assert.deepEqual(texts(row), ["song.mp3", "Play audio · 2048 B"]);
  assert.equal(icons(row).at(-1), "chevron-right");
  row = AttachmentFile({ media: { ...media, filename: "pic.png" }, kind: "broken", onOpen, maxWidth: 300 });
  assert.deepEqual(texts(row), ["pic.png", "This image couldn't be shown"]);
  assert.equal(icons(row)[0], "image-off");
});
