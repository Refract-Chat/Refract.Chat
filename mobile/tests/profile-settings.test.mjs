import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as sdk from "@refract-chat/sdk";
import { createHookRenderer } from "./helpers/native-hooks.mjs";

const tick = () => new Promise((resolve) => setImmediate(resolve));
function moduleSource(relative) {
  const sourceUrl = new URL(relative, import.meta.url);
  return ts.transpileModule(readFileSync(sourceUrl, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
}

const picture = { guid: "picture", url: "/old.png", extension: "png", filename: "old.png", size: 4, createdAt: null };
const profile = {
  userId: 10,
  user: { id: 10, username: "alice", displayName: "Alice", icon: picture, banner: picture, avatarShape: "circle" },
  bio: "Existing biography",
  pronouns: "she/her",
  primaryColor: null,
  accentColor: null,
  background: picture,
};

function editor({ load = async () => ({ profile }), save, pick = async () => null, upload, user = profile.user } = {}) {
  let Screen;
  const saves = [];
  const updates = [];
  const renderer = createHookRenderer(() => Screen({ navigation: { goBack() {} } }));
  const modules = {
    react: renderer.react,
    "react-native": { ActivityIndicator: "ActivityIndicator", Image: "Image", ScrollView: "ScrollView", View: "View" },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ bottom: 0 }) },
    "@refract-chat/sdk": {
      ...sdk,
      api: {
        user: {
          getProfile: load,
          updateUserProfile: async (params) => {
            saves.push(params);
            if (save) return save(params);
            return { user: { ...user, ...params, icon: params.icon === null ? null : user.icon } };
          },
        },
      },
    },
    "../components/Avatar": { Avatar: "Avatar" },
    "../components/Button": { Button: "Button" },
    "../components/Screen": { Screen: "Screen" },
    "../components/ScreenHeader": { ScreenHeader: "ScreenHeader" },
    "../components/SettingsRows": { Card: "Card", ChoiceRow: "ChoiceRow", Hint: "Hint", SectionLabel: "SectionLabel" },
    "../components/Text": { Text: "Text" },
    "../components/TextField": { TextField: "TextField" },
    "../contexts/SessionContext": {
      useSession: () => ({
        user,
        instanceUrl: "https://chat.example",
        instance: {
          profiles: { avatarMaxBytes: 8, bannerMaxBytes: 9, backgroundMaxBytes: 10 },
          uploads: { maxFileSizeBytes: 6, imageExtensions: ["png"] },
        },
        token: "session",
        updateUser: (user) => updates.push(user),
      }),
    },
    "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
    "../lib/media": { mediaSource: (_, __, media) => ({ uri: media.url }) },
    "../lib/profileMedia": { pickProfilePicture: pick, uploadProfilePicture: upload },
    "../theme": { radius: {} },
  };
  const exports = {};
  runInThisContext(`(function(require, exports) { ${moduleSource("../src/screens/ProfileSettingsScreen.tsx")}\n})`)(
    (name) => {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
    exports,
  );
  Screen = exports.ProfileSettingsScreen;
  renderer.flush();
  const visit = (node) =>
    node && typeof node === "object" ? [node, ...(node.props?.children ?? []).flatMap(visit)] : [];
  return {
    renderer,
    saves,
    updates,
    find: (key, value) => visit(renderer.tree).find((node) => node.props[key] === value)?.props,
    async settle() {
      await tick();
      renderer.flush();
    },
  };
}

test("the editor waits for the saved profile before offering fields or saving", async () => {
  let resolve;
  const app = editor({
    load: () =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  assert.equal(app.find("label", "About me"), undefined);
  assert.equal(app.find("title", "Save profile"), undefined);
  resolve({ profile });
  await app.settle();
  assert.equal(app.find("label", "About me").value, "Existing biography");
  assert.equal(app.find("title", "Save profile").disabled, true);
});

test("saving one field preserves all untouched profile fields and updates the account", async () => {
  const app = editor();
  await app.settle();
  app.find("label", "Display name").onChangeText("  New Alice  ");
  app.renderer.flush();
  app.find("title", "Save profile").onPress();
  await app.settle();
  assert.deepEqual(app.saves, [{ displayName: "New Alice" }]);
  assert.equal(app.updates[0].displayName, "New Alice");
  assert.equal(app.find("label", "About me").value, profile.bio);
  assert.equal(app.find("title", "Save profile").disabled, true);
});

for (const [previous, next] of [
  ["everyone", "mutual_servers"],
  ["mutual_servers", "nobody"],
  ["nobody", "everyone"],
]) {
  test(`search privacy loads ${previous} from the private account and saves only ${next}`, async () => {
    const app = editor({ user: { ...profile.user, searchVisibility: previous } });
    await app.settle();
    assert.equal(app.find("label", "Who can find you and send friend requests?").value, previous);
    assert.equal(app.find("title", "Save profile").disabled, true);
    app.find("label", "Who can find you and send friend requests?").onChange(next);
    app.renderer.flush();
    app.find("title", "Save profile").onPress();
    await app.settle();
    assert.deepEqual(app.saves, [{ searchVisibility: next }]);
    assert.equal(app.updates[0].searchVisibility, next);
    assert.equal(app.find("label", "Who can find you and send friend requests?").value, next);
    assert.equal(app.find("title", "Save profile").disabled, true);
    assert.equal(app.find("label", "About me").value, profile.bio);
  });
}

test("search privacy defaults to shared servers and returning to the saved choice clears the edit", async () => {
  const app = editor();
  await app.settle();
  assert.equal(app.find("label", "Who can find you and send friend requests?").value, "mutual_servers");
  app.find("label", "Who can find you and send friend requests?").onChange("everyone");
  app.renderer.flush();
  assert.equal(app.find("title", "Save profile").disabled, false);
  app.find("label", "Who can find you and send friend requests?").onChange("mutual_servers");
  app.renderer.flush();
  assert.equal(app.find("title", "Save profile").disabled, true);
  assert.deepEqual(app.saves, []);
});

test("failed search privacy saves keep the chosen setting available to retry", async () => {
  const app = editor({
    save: async () => {
      throw new Error("Offline");
    },
  });
  await app.settle();
  app.find("label", "Who can find you and send friend requests?").onChange("nobody");
  app.renderer.flush();
  app.find("title", "Save profile").onPress();
  await app.settle();
  assert.deepEqual(app.saves, [{ searchVisibility: "nobody" }]);
  assert.equal(app.find("label", "Who can find you and send friend requests?").value, "nobody");
  assert.equal(app.find("title", "Save profile").disabled, false);
  assert.equal(app.updates.length, 0);
});

test("who can message you defaults to friends and saves only that setting", async () => {
  const app = editor();
  await app.settle();
  assert.equal(app.find("label", "Who can message you?").value, "friends");
  app.find("label", "Who can message you?").onChange("friends_of_friends");
  app.renderer.flush();
  app.find("title", "Save profile").onPress();
  await app.settle();
  assert.deepEqual(app.saves, [{ messagePolicy: "friends_of_friends" }]);
  assert.equal(app.find("label", "Who can message you?").value, "friends_of_friends");
  assert.equal(app.find("title", "Save profile").disabled, true);
});

test("invalid names and colours are refused without making a save request", async () => {
  const app = editor();
  await app.settle();
  app.find("label", "Username").onChangeText("bad@name");
  app.renderer.flush();
  app.find("title", "Save profile").onPress();
  app.renderer.flush();
  assert.equal(app.saves.length, 0);
  app.find("label", "Username").onChangeText("alice");
  app.find("label", "Primary colour").onChangeText("blue");
  app.renderer.flush();
  app.find("title", "Save profile").onPress();
  assert.equal(app.saves.length, 0);
});

test("picture upload uses the matching type and lower instance limit, and waits for Save", async () => {
  const file = { uri: "file:///new.png", name: "new.png", isImage: true, mimeType: "image/png" };
  const uploaded = [];
  const app = editor({
    pick: async () => file,
    upload: async (...args) => {
      uploaded.push(args);
      return { mediaId: 42, preview: { ...picture, url: file.uri } };
    },
  });
  await app.settle();
  app.find("title", "Change profile picture").onPress();
  await app.settle();
  assert.deepEqual(uploaded[0].slice(0, 4), [file, sdk.MediaType.USER_ICON, 6, ["png"]]);
  assert.equal(uploaded[0][4](), true);
  assert.equal(app.saves.length, 0);
  assert.equal(app.find("name", "Alice").media.url, file.uri);
  app.find("title", "Save profile").onPress();
  await app.settle();
  assert.deepEqual(app.saves, [{ icon: 42 }]);
});

test("removing a picture clears only that picture and failed saves retain the draft", async () => {
  const app = editor({
    save: async () => {
      throw new Error("Offline");
    },
  });
  await app.settle();
  app.find("title", "Remove profile background").onPress();
  app.renderer.flush();
  app.find("title", "Save profile").onPress();
  await app.settle();
  assert.deepEqual(app.saves, [{ background: null }]);
  assert.equal(app.find("title", "Save profile").disabled, false);
  assert.equal(app.find("title", "Upload profile background").disabled, false);
  assert.equal(app.updates.length, 0);
});

function pictureHelper({ picked, bytes = 4 } = {}) {
  const uploads = [];
  const calls = [];
  const modules = {
    "expo-image-picker": {
      UIImagePickerPreferredAssetRepresentationMode: { Compatible: "compatible" },
      launchImageLibraryAsync: async (options) => {
        calls.push(options);
        return picked;
      },
    },
    "@refract-chat/sdk": {
      ...sdk,
      api: {
        media: {
          uploadMediaFile: async (params) => {
            uploads.push(params);
            return { media: { id: 20, guid: "uploaded", url: "/pending.png" } };
          },
        },
      },
    },
    "./media": { formatBytes: (count) => `${count} bytes` },
  };
  const exports = {};
  runInThisContext(`(function(require, exports, fetch, Blob) { ${moduleSource("../src/lib/profileMedia.ts")}\n})`)(
    (name) => modules[name],
    exports,
    async () => ({ blob: async () => new Blob([new Uint8Array(bytes)]) }),
    Blob,
  );
  return { ...exports, uploads, calls };
}

test("image picker cancellation produces no pending image and preserves compatible exported formats", async () => {
  const canceled = pictureHelper({ picked: { canceled: true, assets: null } });
  assert.equal(await canceled.pickProfilePicture(), null);
  const helper = pictureHelper({
    picked: {
      canceled: false,
      assets: [{ uri: "file:///cache/export.jpg", fileName: "Original.HEIC", mimeType: "image/heic" }],
    },
  });
  assert.deepEqual(await helper.pickProfilePicture(), {
    uri: "file:///cache/export.jpg",
    name: "Original.jpg",
    mimeType: "image/jpeg",
    isImage: true,
  });
  assert.deepEqual(helper.calls[0].mediaTypes, ["images"]);
  assert.equal(helper.calls[0].allowsMultipleSelection, false);
});

test("empty, oversized and unsupported profile pictures never reach the upload API", async () => {
  const file = { uri: "file:///photo.png", name: "photo.png", mimeType: "image/png", isImage: true };
  for (const bytes of [0, 6]) {
    const helper = pictureHelper({ bytes });
    await assert.rejects(helper.uploadProfilePicture(file, sdk.MediaType.USER_ICON, 5));
    assert.equal(helper.uploads.length, 0);
  }
  const helper = pictureHelper();
  await assert.rejects(helper.uploadProfilePicture({ ...file, name: "photo.svg" }, sdk.MediaType.USER_ICON, 5));
  assert.equal(helper.uploads.length, 0);
});

test("profile image uploads send a typed binary blob and use a local pending preview", async () => {
  const helper = pictureHelper();
  const result = await helper.uploadProfilePicture(
    { uri: "file:///photo.png", name: "photo.png", mimeType: "image/png", isImage: true },
    sdk.MediaType.USER_BANNER,
    5,
  );
  assert.equal(helper.uploads[0].file.type, "image/png");
  assert.equal(helper.uploads[0].file.size, 4);
  assert.equal(helper.uploads[0].mediaType, sdk.MediaType.USER_BANNER);
  assert.equal(result.mediaId, 20);
  assert.equal(result.preview.url, "file:///photo.png");
});

test("a picture whose screen or sign-in ended while reading is never uploaded", async () => {
  const helper = pictureHelper();
  await assert.rejects(
    helper.uploadProfilePicture(
      { uri: "file:///photo.png", name: "photo.png", mimeType: "image/png", isImage: true },
      sdk.MediaType.USER_ICON,
      5,
      ["png"],
      () => false,
    ),
    /cancelled/,
  );
  assert.equal(helper.uploads.length, 0);
});
