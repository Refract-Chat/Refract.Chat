import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { createHookRenderer } from "./helpers/native-hooks.mjs";

const source = new URL("../src/contexts/UserProfileContext.tsx", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
});
const evaluate = runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname });

function host(t) {
  let inner;
  let keyboardDismissals = 0;
  const session = { user: { id: 10 }, instanceUrl: "https://chat.example" };
  const renderer = createHookRenderer(() => inner.type(inner.props));
  const react = {
    ...renderer.react,
    createContext: () => ({ Provider: "Provider" }),
    useMemo: (create) => create(),
  };
  const modules = {
    react,
    "react-native": { Keyboard: { dismiss: () => keyboardDismissals++ } },
    "../components/UserProfileSheet": { UserProfileSheet: "UserProfileSheet" },
    "./SessionContext": { useSession: () => session },
  };
  const exports = {};
  evaluate((name) => {
    assert.ok(name in modules, `Unexpected native dependency: ${name}`);
    return modules[name];
  }, exports);
  inner = exports.UserProfileProvider({ children: "Application" });
  renderer.flush();
  t.after(() => renderer.unmount());
  return {
    session,
    renderer,
    get sheet() {
      return renderer.tree.props.children.find((child) => child?.type === "UserProfileSheet");
    },
    get keyboardDismissals() {
      return keyboardDismissals;
    },
    open(userId, mode = "profile") {
      const value = renderer.tree.props.value;
      (mode === "profile" ? value.openProfile : value.openActions)({ userId });
      renderer.flush();
    },
    provider() {
      return exports.UserProfileProvider({ children: "Application" });
    },
  };
}

test("a closing profile stays mounted until native dismissal before running its queued action", (t) => {
  const app = host(t);
  let calls = 0;
  app.open(20);
  const opened = app.sheet;
  assert.equal(opened.props.visible, true);
  opened.props.onClose(() => calls++);
  app.renderer.flush();
  assert.equal(app.sheet.props.visible, false);
  assert.equal(app.sheet.props.key, opened.props.key);
  assert.equal(app.sheet.props.target.userId, 20);
  assert.equal(calls, 0);
  // Repeated close events must not erase a pending navigation or call.
  app.sheet.props.onClose();
  app.renderer.flush();
  app.sheet.props.onDismiss();
  app.renderer.flush();
  assert.equal(app.sheet, undefined);
  assert.equal(calls, 1);
  opened.props.onDismiss();
  assert.equal(calls, 1);
});

test("opening a profile while one closes cancels its action and waits for dismissal", (t) => {
  const app = host(t);
  let calls = 0;
  app.open(20);
  const oldSheet = app.sheet;
  oldSheet.props.onClose(() => calls++);
  app.renderer.flush();
  app.open(30, "actions");
  assert.equal(app.sheet.props.target.userId, 20);
  assert.equal(app.sheet.props.visible, false);
  oldSheet.props.onDismiss();
  app.renderer.flush();
  assert.equal(app.sheet.props.target.userId, 30);
  assert.equal(app.sheet.props.initialMode, "actions");
  assert.equal(app.sheet.props.visible, true);
  assert.notEqual(app.sheet.props.key, oldSheet.props.key);
  assert.equal(calls, 0);
  oldSheet.props.onClose(() => calls++);
  oldSheet.props.onDismiss();
  app.renderer.flush();
  assert.equal(app.sheet.props.target.userId, 30);
  assert.equal(app.sheet.props.visible, true);
  assert.equal(calls, 0);
});

test("switching between open profiles presents only the latest requested target", (t) => {
  const app = host(t);
  app.open(20);
  const oldSheet = app.sheet;
  app.open(30);
  app.open(40, "actions");
  assert.equal(app.sheet.props.target.userId, 20);
  assert.equal(app.sheet.props.visible, false);
  app.sheet.props.onDismiss();
  app.renderer.flush();
  assert.equal(app.sheet.props.target.userId, 40);
  assert.equal(app.sheet.props.initialMode, "actions");
  assert.equal(app.sheet.props.visible, true);
  assert.notEqual(app.sheet.props.key, oldSheet.props.key);
});

test("account changes remount the profile host and discard pending callbacks", (t) => {
  const app = host(t);
  const previousKey = app.provider().props.key;
  let calls = 0;
  app.open(20);
  const oldSheet = app.sheet;
  oldSheet.props.onClose(() => calls++);
  app.renderer.flush();
  app.session.user = { id: 11 };
  assert.notEqual(app.provider().props.key, previousKey);
  app.session.instanceUrl = "https://other.example";
  assert.notEqual(app.provider().props.key, previousKey);
  app.renderer.unmount();
  oldSheet.props.onDismiss();
  oldSheet.props.onClose(() => calls++);
  assert.equal(calls, 0);
});

test("invalid profile targets do not interrupt an open or closing profile", (t) => {
  const app = host(t);
  app.open(20);
  const opened = app.sheet;
  for (const userId of [0, -1, 1.5, NaN]) app.open(userId);
  assert.equal(app.sheet.props.key, opened.props.key);
  assert.equal(app.sheet.props.visible, true);
  assert.equal(app.keyboardDismissals, 1);
});
