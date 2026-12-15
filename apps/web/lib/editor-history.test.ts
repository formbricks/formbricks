/**
 * @vitest-environment jsdom
 */
import { describe, expect, test } from "vitest";
import {
  EMPTY_HISTORY,
  HISTORY_COALESCE_MS,
  HISTORY_LIMIT,
  type TEditorHistory,
  getHistoryShortcut,
  isInDialog,
  isTypingTarget,
  mapHistory,
  recordEdit,
  redoStep,
  startsNewStep,
  undoStep,
} from "./editor-history";

type TDoc = { text: string };
const doc = (text: string): TDoc => ({ text });
const empty: TEditorHistory<TDoc> = EMPTY_HISTORY;

describe("editor history", () => {
  test("an edit can be undone, then redone", () => {
    const a = doc("a");
    const b = doc("b");
    const history = recordEdit(empty, a, 1_000);

    const undone = undoStep(history, b);
    expect(undone?.value).toBe(a);

    const redone = redoStep(undone!.history, a);
    expect(redone?.value).toBe(b);
    expect(redone?.history.past).toEqual([a]);
  });

  test("quick successive edits are one step, so one undo reverts a burst of typing", () => {
    const a = doc("a");
    let history = recordEdit(empty, a, 1_000);
    expect(startsNewStep(history, 1_000 + HISTORY_COALESCE_MS - 1)).toBe(false);
    history = recordEdit(history, doc("ab"), 1_000 + HISTORY_COALESCE_MS - 1);

    expect(history.past).toEqual([a]);
    expect(undoStep(history, doc("abc"))?.value).toBe(a);
  });

  test("edits further apart are separate steps", () => {
    const a = doc("a");
    const b = doc("b");
    let history = recordEdit(empty, a, 1_000);
    expect(startsNewStep(history, 1_000 + HISTORY_COALESCE_MS)).toBe(true);
    history = recordEdit(history, b, 1_000 + HISTORY_COALESCE_MS);

    expect(history.past).toEqual([a, b]);
  });

  test("the first edit always starts a step", () => {
    expect(startsNewStep(empty, 0)).toBe(true);
  });

  test("an edit right after an undo is its own step, not merged into the one before", () => {
    const history = recordEdit(recordEdit(empty, doc("a"), 1_000), doc("b"), 5_000);
    const undone = undoStep(history, doc("c"))!;
    const edited = recordEdit(undone.history, doc("b"), 5_001);

    expect(edited.past).toEqual([doc("a"), doc("b")]);
  });

  test("a new edit after an undo clears what could be redone", () => {
    const history = recordEdit(empty, doc("a"), 1_000);
    const undone = undoStep(history, doc("b"))!;
    const edited = recordEdit(undone.history, doc("a"), 5_000);

    expect(edited.future).toEqual([]);
    expect(redoStep(edited, doc("c"))).toBeNull();
  });

  test("keeps only the latest steps", () => {
    let history = empty;
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) {
      history = recordEdit(history, doc(String(i)), i * HISTORY_COALESCE_MS * 2);
    }
    expect(history.past).toHaveLength(HISTORY_LIMIT);
    expect(history.past[0]).toEqual(doc("5"));
  });

  test("redo keeps the history capped", () => {
    const full: TEditorHistory<TDoc> = {
      past: Array.from({ length: HISTORY_LIMIT }, (_, i) => doc(String(i))),
      future: [doc("next")],
      lastRecordedAt: 0,
    };
    const redone = redoStep(full, doc("current"))!;
    expect(redone.history.past).toHaveLength(HISTORY_LIMIT);
    expect(redone.history.past.at(-1)).toEqual(doc("current"));
  });

  test("nothing to undo or redo returns null", () => {
    expect(undoStep(empty, doc("a"))).toBeNull();
    expect(redoStep(empty, doc("a"))).toBeNull();
  });

  test("keyboard undo is left to text fields, rich text and code editors", () => {
    const input = document.createElement("input");
    const plain = document.createElement("div");
    const codeMirror = document.createElement("div");
    codeMirror.className = "cm-editor";
    const insideCodeMirror = document.createElement("div");
    codeMirror.appendChild(insideCodeMirror);
    const richText = document.createElement("div");
    richText.contentEditable = "true";
    // jsdom does not derive isContentEditable from the attribute.
    Object.defineProperty(richText, "isContentEditable", { value: true });

    expect(isTypingTarget(input)).toBe(true);
    expect(isTypingTarget(document.createElement("textarea"))).toBe(true);
    expect(isTypingTarget(document.createElement("select"))).toBe(true);
    expect(isTypingTarget(insideCodeMirror)).toBe(true);
    expect(isTypingTarget(richText)).toBe(true);
    expect(isTypingTarget(plain)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe("mapHistory", () => {
  test("rewrites every snapshot both ways and keeps the coalesce time", () => {
    const history: TEditorHistory<TDoc> = { past: [doc("a")], future: [doc("c")], lastRecordedAt: 7 };
    const next = mapHistory(history, (snapshot) => doc(snapshot.text.toUpperCase()));
    expect(next).toEqual({ past: [doc("A")], future: [doc("C")], lastRecordedAt: 7 });
  });
});

describe("isInDialog", () => {
  test("a press inside a dialog, alert or modal is in one", () => {
    for (const [name, value] of [
      ["role", "dialog"],
      ["role", "alertdialog"],
      ["aria-modal", "true"],
    ]) {
      const layer = document.createElement("div");
      layer.setAttribute(name, value);
      const button = document.createElement("button");
      layer.appendChild(button);
      expect(isInDialog(button)).toBe(true);
    }
  });

  test("a press on the page is not", () => {
    expect(isInDialog(document.createElement("button"))).toBe(false);
    expect(isInDialog(null)).toBe(false);
  });
});

describe("getHistoryShortcut", () => {
  const press = (
    key: string,
    modifiers: Partial<{ metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {},
    target: EventTarget | null = document.body
  ) =>
    getHistoryShortcut({
      key,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      target,
      ...modifiers,
    });

  test("Cmd+Z and Ctrl+Z undo", () => {
    expect(press("z", { metaKey: true })).toBe("undo");
    expect(press("z", { ctrlKey: true })).toBe("undo");
  });

  test("Shift+Cmd+Z, Shift+Ctrl+Z and Ctrl+Y redo", () => {
    // With Shift held the browser reports a capital Z.
    expect(press("Z", { metaKey: true, shiftKey: true })).toBe("redo");
    expect(press("Z", { ctrlKey: true, shiftKey: true })).toBe("redo");
    expect(press("y", { ctrlKey: true })).toBe("redo");
  });

  test("other keys and combinations are left alone", () => {
    expect(press("z")).toBeNull();
    expect(press("z", { metaKey: true, altKey: true })).toBeNull();
    expect(press("y", { metaKey: true })).toBeNull();
    expect(press("y", { ctrlKey: true, shiftKey: true })).toBeNull();
    expect(press("x", { metaKey: true })).toBeNull();
  });

  test("a field being typed in keeps its own undo", () => {
    expect(press("z", { metaKey: true }, document.createElement("input"))).toBeNull();
    expect(press("Z", { metaKey: true, shiftKey: true }, document.createElement("textarea"))).toBeNull();
  });
});
