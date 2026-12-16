import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import ts from "typescript";

/**
 * Load an app source file in Node with its imports replaced by `modules`, so
 * code that reaches native modules can be exercised. `relative` is from
 * `tests/`; any import not in `modules` fails the test.
 */
export function nativeModule(relative, modules) {
  const source = new URL(relative, new URL("../", import.meta.url));
  const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  });
  const exports = {};
  runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname })((name) => {
    assert.ok(name in modules, `Unexpected native dependency: ${name}`);
    return modules[name];
  }, exports);
  return exports;
}
