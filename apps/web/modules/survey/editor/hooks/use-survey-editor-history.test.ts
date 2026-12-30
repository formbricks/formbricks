/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { HISTORY_COALESCE_MS } from "@/lib/editor-history";
import { type TAppliedStep, useSurveyEditorHistory } from "./use-survey-editor-history";

const makeSurvey = (overrides: Partial<TSurvey> = {}) =>
  ({ id: "survey-1", name: "Survey", status: "draft", ...overrides }) as unknown as TSurvey;

const onStepApplied = vi.fn<(applied: TAppliedStep) => void>();

/** The editor's own shape: `localSurvey` in state, the history watching it. */
const renderEditor = (initial: TSurvey, canEdit = true) =>
  renderHook(
    ({ canEdit: editable }: { canEdit: boolean }) => {
      const [localSurvey, setLocalSurvey] = useState<TSurvey | null>(initial);
      const history = useSurveyEditorHistory({
        localSurvey,
        setLocalSurvey,
        canEdit: editable,
        onStepApplied,
      });
      return { localSurvey, setLocalSurvey, history };
    },
    { initialProps: { canEdit } }
  );

type TEditor = ReturnType<typeof renderEditor>;

const rename = (editor: TEditor, name: string) =>
  act(() => {
    editor.result.current.setLocalSurvey((current) => (current ? { ...current, name } : current));
  });

/** Lets the coalesce window pass, so the next edit is a step of its own. */
const pause = () =>
  act(() => {
    vi.advanceTimersByTime(HISTORY_COALESCE_MS);
  });

const press = (init: KeyboardEventInit, target: EventTarget = document.body) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
  });

describe("useSurveyEditorHistory", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("the survey the editor opens with is no step", () => {
    const editor = renderEditor(makeSurvey());
    expect(editor.result.current.history.canUndo).toBe(false);
    expect(editor.result.current.history.canRedo).toBe(false);
  });

  test("an edit can be undone and redone", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    rename(editor, "B");
    expect(editor.result.current.history.canUndo).toBe(true);

    act(() => editor.result.current.history.undo());
    expect(editor.result.current.localSurvey?.name).toBe("A");
    expect(editor.result.current.history.canUndo).toBe(false);
    expect(editor.result.current.history.canRedo).toBe(true);

    act(() => editor.result.current.history.redo());
    expect(editor.result.current.localSurvey?.name).toBe("B");
    expect(editor.result.current.history.canRedo).toBe(false);
  });

  test("a grouped step says so on every undo and redo, an ordinary one doesn't", () => {
    onStepApplied.mockClear();
    const editor = renderEditor(makeSurvey({ name: "A" }));
    rename(editor, "B");
    act(() => editor.result.current.history.setIsGrouped(true));
    rename(editor, "C");
    pause();
    rename(editor, "D");
    act(() => editor.result.current.history.setIsGrouped(false));

    act(() => editor.result.current.history.undo());
    act(() => editor.result.current.history.redo());
    act(() => editor.result.current.history.undo());
    act(() => editor.result.current.history.undo());
    const steps = onStepApplied.mock.calls.map(([{ action, isGroup, from, to }]) => [
      action,
      isGroup,
      `${from.name}${to.name}`,
    ]);
    expect(steps).toEqual([
      ["undo", true, "DB"],
      ["redo", true, "BD"],
      ["undo", true, "DB"],
      ["undo", false, "BA"],
    ]);

    // The redo it hands out is the current one, not the one of the undo it came with.
    act(() => onStepApplied.mock.calls[0][0].redo());
    expect(editor.result.current.localSurvey?.name).toBe("B");
  });

  test("undo and redo keep the latest saved question number", () => {
    const editor = renderEditor(makeSurvey({ status: "inProgress", highestQuestionNumber: 4 }));
    rename(editor, "Edited");
    act(() => {
      editor.result.current.history.setLocalSurveyFromServer((current) => ({
        ...current,
        highestQuestionNumber: 5,
      }));
    });
    act(() => editor.result.current.history.undo());
    expect(editor.result.current.localSurvey?.highestQuestionNumber).toBe(5);
    act(() => editor.result.current.history.redo());
    expect(editor.result.current.localSurvey?.highestQuestionNumber).toBe(5);
  });

  test("an undo and a redo are not recorded as new edits", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    rename(editor, "B");
    act(() => editor.result.current.history.undo());
    // Were the undo's write recorded, the redo would have been cleared.
    expect(editor.result.current.history.canRedo).toBe(true);
    act(() => editor.result.current.history.redo());
    act(() => editor.result.current.history.undo());
    expect(editor.result.current.localSurvey?.name).toBe("A");
  });

  test("a burst of typing is one step, edits further apart are separate steps", () => {
    const editor = renderEditor(makeSurvey({ name: "" }));
    rename(editor, "H");
    rename(editor, "Hi");
    pause();
    rename(editor, "Hi there");

    act(() => editor.result.current.history.undo());
    expect(editor.result.current.localSurvey?.name).toBe("Hi");
    act(() => editor.result.current.history.undo());
    expect(editor.result.current.localSurvey?.name).toBe("");
  });

  test("a new edit after an undo clears what could be redone", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    rename(editor, "B");
    act(() => editor.result.current.history.undo());
    rename(editor, "C");
    expect(editor.result.current.history.canRedo).toBe(false);
  });

  test("a write that changes nothing structurally is no step", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    act(() => {
      editor.result.current.setLocalSurvey((current) => (current ? { ...current } : current));
    });
    expect(editor.result.current.history.canUndo).toBe(false);
  });

  test("what the server answers is written without a step", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    act(() => {
      editor.result.current.history.setLocalSurveyFromServer((current) => ({ ...current, name: "Stored" }));
    });
    expect(editor.result.current.localSurvey?.name).toBe("Stored");
    expect(editor.result.current.history.canUndo).toBe(false);

    // The next edit undoes back to the server's survey, not past it.
    pause();
    rename(editor, "B");
    act(() => editor.result.current.history.undo());
    expect(editor.result.current.localSurvey?.name).toBe("Stored");
  });

  test("undo after the server deleted the segment restores the app survey on a temporary one", () => {
    const deleted = { id: "private-segment", filters: [] } as unknown as TSurvey["segment"];
    const editor = renderEditor(makeSurvey({ name: "A", type: "app", segment: deleted }));
    // The author makes it a link survey; the autosave's answer says the server deleted the segment.
    act(() => {
      editor.result.current.setLocalSurvey((current) => (current ? { ...current, type: "link" } : current));
    });
    act(() => {
      editor.result.current.history.setLocalSurveyFromServer((current) => ({ ...current, segment: null }));
    });

    act(() => editor.result.current.history.undo());
    expect(editor.result.current.localSurvey?.type).toBe("app");
    // Not the deleted id: the next save creates the private segment again.
    expect(editor.result.current.localSurvey?.segment?.id).toBe("temp");

    act(() => editor.result.current.history.redo());
    expect(editor.result.current.localSurvey?.segment).toBeNull();
  });

  test("a save keeps the history, with the segment it created in place of the temporary one", () => {
    const temp = { id: "temp", filters: [] } as unknown as TSurvey["segment"];
    const created = { id: "created-segment", filters: [] } as unknown as TSurvey["segment"];
    const editor = renderEditor(makeSurvey({ name: "A", segment: temp }));
    rename(editor, "B");
    act(() => {
      editor.result.current.history.setLocalSurveyFromServer((current) => ({ ...current, segment: created }));
    });

    act(() => editor.result.current.history.undo());
    expect(editor.result.current.localSurvey?.name).toBe("A");
    expect(editor.result.current.localSurvey?.segment).toEqual(created);
  });

  test("another survey loading starts an empty history", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    rename(editor, "B");
    act(() => editor.result.current.setLocalSurvey(makeSurvey({ id: "survey-2", name: "Other" })));
    expect(editor.result.current.history.canUndo).toBe(false);
  });

  test("nothing can be undone while the survey must not change", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    rename(editor, "B");
    editor.rerender({ canEdit: false });
    expect(editor.result.current.history.canUndo).toBe(false);

    act(() => editor.result.current.history.undo());
    press({ key: "z", metaKey: true });
    expect(editor.result.current.localSurvey?.name).toBe("B");
  });

  test("startStep makes the next change a step of its own within the coalesce window", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    rename(editor, "B");
    act(() => editor.result.current.history.startStep());
    rename(editor, "C");

    act(() => editor.result.current.history.undo());
    expect(editor.result.current.localSurvey?.name).toBe("B");
  });

  test("a group is one step however long it takes, apart from the edits around it", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    rename(editor, "before");
    act(() => editor.result.current.history.setIsGrouped(true));
    rename(editor, "first");
    pause();
    rename(editor, "second");
    pause();
    rename(editor, "last");
    act(() => editor.result.current.history.setIsGrouped(false));
    rename(editor, "after");

    act(() => editor.result.current.history.undo());
    expect(editor.result.current.localSurvey?.name).toBe("last");
    act(() => editor.result.current.history.undo());
    expect(editor.result.current.localSurvey?.name).toBe("before");
  });

  test("undo and redo wait for a group to end", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    rename(editor, "B");
    act(() => editor.result.current.history.setIsGrouped(true));
    expect(editor.result.current.history.canUndo).toBe(false);
    act(() => editor.result.current.history.undo());
    expect(editor.result.current.localSurvey?.name).toBe("B");

    act(() => editor.result.current.history.setIsGrouped(false));
    expect(editor.result.current.history.canUndo).toBe(true);
  });

  test("a group without a change adds no step", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    act(() => editor.result.current.history.setIsGrouped(true));
    act(() => editor.result.current.history.setIsGrouped(false));
    expect(editor.result.current.history.canUndo).toBe(false);
  });

  test("Cmd+Z undoes and Shift+Cmd+Z redoes outside text fields", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    rename(editor, "B");

    press({ key: "z", metaKey: true });
    expect(editor.result.current.localSurvey?.name).toBe("A");
    press({ key: "Z", metaKey: true, shiftKey: true });
    expect(editor.result.current.localSurvey?.name).toBe("B");
  });

  test("Cmd+Z in a text field is left to the field", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    rename(editor, "B");
    const input = document.createElement("input");
    document.body.appendChild(input);

    press({ key: "z", metaKey: true }, input);
    expect(editor.result.current.localSurvey?.name).toBe("B");
    input.remove();
  });

  test("Cmd+Z inside a dialog or popover leaves the survey alone", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    rename(editor, "B");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const button = document.createElement("button");
    dialog.appendChild(button);
    document.body.appendChild(dialog);

    press({ key: "z", metaKey: true }, button);
    expect(editor.result.current.localSurvey?.name).toBe("B");
    dialog.remove();
  });

  test("a key press something else already handled is left alone", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    rename(editor, "B");
    const handled = (event: Event) => event.preventDefault();
    document.body.addEventListener("keydown", handled);

    press({ key: "z", metaKey: true, cancelable: true });
    expect(editor.result.current.localSurvey?.name).toBe("B");
    document.body.removeEventListener("keydown", handled);
  });

  test("undo and redo bump the revision the editor remounts its fields on", () => {
    const editor = renderEditor(makeSurvey({ name: "A" }));
    const before = editor.result.current.history.revision;
    rename(editor, "B");
    expect(editor.result.current.history.revision).toBe(before);
    act(() => editor.result.current.history.undo());
    expect(editor.result.current.history.revision).toBe(before + 1);
  });
});
