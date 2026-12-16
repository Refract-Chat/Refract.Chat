import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EditorHistory, type EditorSnapshot } from "../../src/lib/editorHistory.ts";

const snapshot = (text: string, start = text.length, end = start): EditorSnapshot => ({ text, start, end });

describe("editor history", () => {
  it("undoes a typing burst together and preserves the live selection for redo", () => {
    const history = new EditorHistory(snapshot(""));
    history.record(snapshot(""), snapshot("h"), "insertText", 0);
    history.record(snapshot("h"), snapshot("hi"), "insertText", 1_000);
    assert.equal(history.canUndo, true);
    assert.equal(history.canRedo, false);
    assert.deepEqual(history.undo(snapshot("hi", 0, 2)), snapshot(""));
    assert.equal(history.canUndo, false);
    assert.equal(history.canRedo, true);
    assert.deepEqual(history.redo(snapshot("")), snapshot("hi", 0, 2));
    assert.equal(history.redo(snapshot("hi")), null);
  });

  it("starts a new typing group after a pause, cursor move or explicit boundary", () => {
    const history = new EditorHistory(snapshot(""));
    history.record(snapshot(""), snapshot("a"), "insertText", 0);
    history.record(snapshot("a"), snapshot("ab"), "insertText", 1_001);
    history.record(snapshot("ab", 0), snapshot("cab", 1), "insertText", 1_002);
    history.breakGroup();
    history.record(snapshot("cab", 1), snapshot("cdab", 2), "insertText", 1_003);
    assert.deepEqual(history.undo(snapshot("cdab", 2)), snapshot("cab", 1));
    assert.deepEqual(history.undo(snapshot("cab", 1)), snapshot("ab", 0));
    assert.deepEqual(history.undo(snapshot("ab", 0)), snapshot("a"));
    assert.deepEqual(history.undo(snapshot("a")), snapshot(""));
  });

  it("groups repeated backspace and delete separately from typing and each other", () => {
    const history = new EditorHistory(snapshot("abcd", 2));
    history.record(snapshot("abcd", 2), snapshot("acd", 1), "deleteContentBackward", 0);
    history.record(snapshot("acd", 1), snapshot("cd", 0), "deleteContentBackward", 1);
    history.record(snapshot("cd", 0), snapshot("d", 0), "deleteContentForward", 2);
    history.record(snapshot("d", 0), snapshot("", 0), "deleteContentForward", 3);
    history.record(snapshot(""), snapshot("x"), "insertText", 4);
    assert.deepEqual(history.undo(snapshot("x")), snapshot(""));
    assert.deepEqual(history.undo(snapshot("")), snapshot("cd", 0));
    assert.deepEqual(history.undo(snapshot("cd", 0)), snapshot("abcd", 2));
  });

  it("keeps replacement, paste and formatting as individual undo steps", () => {
    const history = new EditorHistory(snapshot("hello"));
    history.record(snapshot("hello"), snapshot("hello!"), "insertText", 0);
    history.record(snapshot("hello!", 0, 5), snapshot("hi!", 2), "insertText", 1);
    history.record(snapshot("hi!", 2), snapshot("hiya!", 4), "insertText", 2);
    history.record(snapshot("hiya!", 4), snapshot("hiya there!", 10), "insertFromPaste", 3);
    history.record(snapshot("hiya there!", 0, 4), snapshot("**hiya** there!", 2, 6), "formatBold", 4);
    assert.deepEqual(history.undo(snapshot("**hiya** there!")), snapshot("hiya there!", 0, 4));
    assert.deepEqual(history.undo(snapshot("hiya there!")), snapshot("hiya!", 4));
    assert.deepEqual(history.undo(snapshot("hiya!")), snapshot("hi!", 2));
    assert.deepEqual(history.undo(snapshot("hi!")), snapshot("hello!", 0, 5));
    assert.deepEqual(history.undo(snapshot("hello!")), snapshot("hello"));
  });

  it("does not group nonlocal changes even when their input type says insertText", () => {
    const history = new EditorHistory(snapshot("cat"));
    history.record(snapshot("cat"), snapshot("cats"), "insertText", 0);
    history.record(snapshot("cats"), snapshot("dogs!"), "insertText", 1);
    assert.deepEqual(history.undo(snapshot("dogs!")), snapshot("cats"));
    assert.deepEqual(history.undo(snapshot("cats")), snapshot("cat"));
  });

  it("editing after undo discards redo and begins a fresh group", () => {
    const history = new EditorHistory(snapshot(""));
    history.record(snapshot(""), snapshot("a"), "insertText", 0);
    history.breakGroup();
    history.record(snapshot("a"), snapshot("ab"), "insertText", 1);
    assert.deepEqual(history.undo(snapshot("ab")), snapshot("a"));
    history.record(snapshot("a"), snapshot("ac"), "insertText", 2);
    assert.equal(history.canRedo, false);
    assert.deepEqual(history.undo(snapshot("ac")), snapshot("a"));
    assert.deepEqual(history.undo(snapshot("a")), snapshot(""));
  });

  it("selection-only changes do not consume undo or discard redo", () => {
    const history = new EditorHistory(snapshot("hi"));
    history.record(snapshot("hi"), snapshot("hi!"), "insertText", 0);
    assert.deepEqual(history.undo(snapshot("hi!")), snapshot("hi"));
    history.record(snapshot("hi"), snapshot("hi", 0, 2));
    assert.equal(history.canUndo, false);
    assert.equal(history.canRedo, true);
    assert.deepEqual(history.redo(snapshot("hi", 0, 2)), snapshot("hi!"));
    assert.deepEqual(history.undo(snapshot("hi!")), snapshot("hi", 0, 2));
  });

  it("a controlled draft change cannot resurrect another message via undo or redo", () => {
    const history = new EditorHistory(snapshot("old"));
    history.record(snapshot("old"), snapshot("old draft"));
    assert.equal(history.undo(snapshot("new draft")), null);
    assert.equal(history.canUndo, false);
    assert.equal(history.canRedo, false);
    history.record(snapshot("new draft"), snapshot("new draft!"));
    assert.deepEqual(history.undo(snapshot("new draft!")), snapshot("new draft"));
    assert.equal(history.redo(snapshot("different draft")), null);
    assert.equal(history.canRedo, false);
    history.record(snapshot("fresh"), snapshot("fresh!"));
    assert.deepEqual(history.undo(snapshot("fresh!")), snapshot("fresh"));
    assert.equal(history.undo(snapshot("fresh")), null);
  });

  it("reset clears both directions, including grouping", () => {
    const history = new EditorHistory(snapshot(""));
    history.record(snapshot(""), snapshot("first"), "insertText", 0);
    history.undo(snapshot("first"));
    history.reset(snapshot(""));
    assert.equal(history.canUndo, false);
    assert.equal(history.canRedo, false);
    history.record(snapshot(""), snapshot("new"), "insertText", 1);
    assert.deepEqual(history.undo(snapshot("new")), snapshot(""));
  });

  it("bounds history to the latest 200 edits while retaining their redo steps", () => {
    const history = new EditorHistory(snapshot("0"));
    for (let index = 1; index <= 205; index++) history.record(snapshot(String(index - 1)), snapshot(String(index)));
    let current = snapshot("205");
    for (let index = 204; index >= 5; index--) {
      current = history.undo(current)!;
      assert.deepEqual(current, snapshot(String(index)));
    }
    assert.equal(history.undo(current), null);
    for (let index = 6; index <= 205; index++) {
      current = history.redo(current)!;
      assert.deepEqual(current, snapshot(String(index)));
    }
    assert.equal(history.redo(current), null);
  });

  it("copies input and output snapshots so callers cannot mutate stored history", () => {
    const initial = snapshot("first");
    const history = new EditorHistory(initial);
    initial.text = "changed";
    const before = snapshot("first");
    const after = snapshot("second");
    history.record(before, after);
    before.text = "changed";
    after.text = "changed";
    const undone = history.undo(snapshot("second"))!;
    assert.deepEqual(undone, snapshot("first"));
    undone.text = "changed";
    assert.deepEqual(history.redo(snapshot("first")), snapshot("second"));
  });

  it("keeps distinct editor metadata for identical text in different history steps", () => {
    const history = new EditorHistory<string>({ ...snapshot(""), metadata: "empty" });
    history.record({ ...snapshot(""), metadata: "empty" }, { ...snapshot("emoji"), metadata: ":S" });
    history.record({ ...snapshot("emoji"), metadata: ":S" }, { ...snapshot(""), metadata: "cleared" });
    history.record({ ...snapshot(""), metadata: "cleared" }, { ...snapshot("emoji"), metadata: ":s" });
    assert.equal(history.undo({ ...snapshot("emoji"), metadata: ":s" })?.metadata, "cleared");
    assert.equal(history.undo({ ...snapshot(""), metadata: "cleared" })?.metadata, ":S");
    assert.equal(history.redo({ ...snapshot("emoji"), metadata: ":S" })?.metadata, "cleared");
    assert.equal(history.redo({ ...snapshot(""), metadata: "cleared" })?.metadata, ":s");
  });
});
