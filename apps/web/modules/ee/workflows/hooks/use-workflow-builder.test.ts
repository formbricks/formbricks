/**
 * @vitest-environment jsdom
 */
import {
  AUTOSAVE_DELAY_MS,
  SETTLE_PAST_WINDOW_MS,
  apiWorkflow,
  getWorkflow,
  offlineError,
  renderBuilder,
  routerRefresh,
  toastError,
  toastSuccess,
  trackWorkflowEvent,
  updateWorkflow,
} from "./__mocks__/use-workflow-builder-setup";
import { act, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import type { TWorkflowResource } from "@formbricks/workflows";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import {
  setWorkflowAtom,
  setWorkflowNameAtom,
  workflowSaveErrorAtom,
} from "@/modules/ee/workflows/state/editor";

// Keystrokes spaced well inside one window, and a settle past two: long enough for a timer that
// should have been cancelled to fire.
const KEYSTROKE_GAP_MS = AUTOSAVE_DELAY_MS / 5;

describe("load", () => {
  test("fetches via API and hydrates the editor", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);

    const { result } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });

    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));
    expect(getWorkflow).toHaveBeenCalledWith("wf-api", expect.any(AbortSignal));
  });

  test("surfaces load error via toast and loadError, without leaking the raw message", async () => {
    getWorkflow.mockRejectedValue(offlineError());

    const { result } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });

    await waitFor(() => expect(result.current.loadError).toBe("workspace.workflows.load_failed"));
    expect(toastError).toHaveBeenCalledWith("workspace.workflows.load_failed");
  });

  test("skips load when loadOnMount is false", () => {
    renderBuilder({ workflowId: "wf-api", isReadOnly: false, loadOnMount: false });

    expect(getWorkflow).not.toHaveBeenCalled();
  });
});

describe("canEdit flags", () => {
  test.each([
    ["draft", false, true, true],
    ["disabled", false, true, true],
    ["enabled", false, false, true],
    ["archived", false, false, false],
    ["draft", true, false, false],
  ] as const)(
    "status=%s isReadOnly=%s → canEditDefinition=%s canEditMetadata=%s",
    async (status, isReadOnly, expectedDef, expectedMeta) => {
      getWorkflow.mockResolvedValue({ ...apiWorkflow, status });

      const { result } = renderBuilder({ workflowId: "wf-api", isReadOnly });

      await waitFor(() => expect(result.current.workflow).toBeTruthy());
      expect(result.current.canEditDefinition).toBe(expectedDef);
      expect(result.current.canEditMetadata).toBe(expectedMeta);
    }
  );
});

describe("save", () => {
  test("rejects empty name with a toast", async () => {
    getWorkflow.mockResolvedValue({ ...apiWorkflow, name: "  " });

    const { result } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow).toBeTruthy());

    await act(async () => {
      await result.current.save();
    });

    expect(toastError).toHaveBeenCalledWith("workspace.workflows.name_required");
    expect(updateWorkflow).not.toHaveBeenCalled();
  });

  test("reports a missing name even while another save is in flight", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    // Never settles, so the first save stays in flight and the overlap guard stays armed.
    updateWorkflow.mockReturnValue(new Promise(() => undefined));

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    await act(async () => {
      void result.current.save();
    });
    await waitFor(() => expect(result.current.isSaving).toBe(true));
    expect(updateWorkflow).toHaveBeenCalledTimes(1);

    await act(async () => {
      store.set(setWorkflowNameAtom, "   ");
    });
    await act(async () => {
      await expect(result.current.save()).resolves.toBe(false);
    });

    // The overlap guard must not swallow the validation message: the title field commits with
    // Enter, so a silent refusal here reads as "Enter did nothing" all over again.
    expect(toastError).toHaveBeenCalledWith("workspace.workflows.name_required");
    // Still no second PATCH — the guard's actual job is intact.
    expect(updateWorkflow).toHaveBeenCalledTimes(1);
  });

  test("PATCHes via API", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockResolvedValue(apiWorkflow);

    const { result } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    await act(async () => {
      await result.current.save();
    });

    expect(updateWorkflow).toHaveBeenCalledWith("wf-api", expect.objectContaining({ name: "From API" }));
    expect(toastSuccess).toHaveBeenCalledWith("workspace.workflows.save_success");
    // Server-resolved props (email authoring context) must catch up with the saved definition.
    expect(routerRefresh).toHaveBeenCalled();
  });

  test("reports a transport failure with friendly copy, not the browser's message", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockRejectedValue(offlineError());

    const { result } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    await act(async () => {
      await result.current.save();
    });

    expect(toastError).toHaveBeenCalledWith("workspace.workflows.save_failed");
    expect(routerRefresh).not.toHaveBeenCalled();
    // Analytics sees the coarse kind only, never the browser's message.
    expect(trackWorkflowEvent).toHaveBeenCalledWith("workflow_autosave_failed", {
      error_kind: "unreachable",
      silent: false,
    });
  });

  test("surfaces the server's detail when the API rejects the draft", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockRejectedValue(new V3ApiError({ status: 422, detail: "Definition is invalid." }));

    const { result } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    await act(async () => {
      await result.current.save();
    });

    expect(toastError).toHaveBeenCalledWith("Definition is invalid.");
    expect(trackWorkflowEvent).toHaveBeenCalledWith("workflow_autosave_failed", {
      error_kind: "rejected",
      silent: false,
    });
  });

  test("sends the definition only over the version it read, and each save's own version to the next", async () => {
    getWorkflow.mockResolvedValue({ ...apiWorkflow, updatedAt: "2026-12-09T10:00:00.000Z" });
    updateWorkflow
      .mockResolvedValueOnce({ ...apiWorkflow, updatedAt: "2026-12-09T10:00:01.000Z" })
      .mockResolvedValueOnce({ ...apiWorkflow, updatedAt: "2026-12-09T10:00:02.000Z" });

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    await act(async () => {
      await result.current.save({ silent: true });
    });
    await act(async () => {
      store.set(setWorkflowNameAtom, "Renamed");
    });
    await act(async () => {
      await result.current.save({ silent: true });
    });

    // The second save carries what the first one answered, so the editor never conflicts with itself.
    expect(updateWorkflow.mock.calls.map(([, patch]) => patch.updatedAt)).toEqual([
      "2026-12-09T10:00:00.000Z",
      "2026-12-09T10:00:01.000Z",
    ]);
    expect(store.get(workflowSaveErrorAtom)).toBeNull();
  });

  test("a refresh that brings another editor's definition leaves the precondition on the version this draft was read at", async () => {
    getWorkflow.mockResolvedValue({ ...apiWorkflow, updatedAt: "2026-12-09T10:00:00.000Z" });
    updateWorkflow.mockResolvedValue(apiWorkflow);

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    // Another editor saved a different definition, then a webhook regeneration reread the workflow
    // (use-workflow-webhook): the snapshot moves on, the draft here still holds the old definition.
    await act(async () => {
      store.set(setWorkflowAtom, {
        ...apiWorkflow,
        updatedAt: "2026-12-09T10:00:05.000Z",
        definition: { ...apiWorkflow.definition, nodes: [{ id: "their-step" }] },
      } as unknown as TWorkflowResource);
    });
    await act(async () => {
      await result.current.save({ silent: true });
    });

    // The save is refused as changed elsewhere instead of writing over the other editor's steps.
    expect(updateWorkflow).toHaveBeenCalledWith(
      "wf-api",
      expect.objectContaining({ updatedAt: "2026-12-09T10:00:00.000Z" })
    );
  });

  test("a refresh that only moved the workflow's metadata takes its version, so the next save doesn't conflict", async () => {
    getWorkflow.mockResolvedValue({ ...apiWorkflow, updatedAt: "2026-12-09T10:00:00.000Z" });
    updateWorkflow.mockResolvedValue(apiWorkflow);

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    // A webhook regeneration moves `updatedAt` and leaves the definition as it was.
    await act(async () => {
      store.set(setWorkflowAtom, {
        ...apiWorkflow,
        updatedAt: "2026-12-09T10:00:05.000Z",
        definition: structuredClone(apiWorkflow.definition),
      });
    });
    await act(async () => {
      await result.current.save({ silent: true });
    });

    expect(updateWorkflow).toHaveBeenCalledWith(
      "wf-api",
      expect.objectContaining({ updatedAt: "2026-12-09T10:00:05.000Z" })
    );
  });

  test("sends a name change on an enabled workflow without a precondition", async () => {
    getWorkflow.mockResolvedValue({
      ...apiWorkflow,
      status: "enabled",
      updatedAt: "2026-12-09T10:00:00.000Z",
    });
    updateWorkflow.mockResolvedValue({ ...apiWorkflow, status: "enabled" });

    const { result } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    await act(async () => {
      await result.current.save({ silent: true });
    });

    // A secret header Replace moves `updatedAt` without touching the definition; a rename must not 409.
    expect(updateWorkflow).toHaveBeenCalledWith("wf-api", { name: "From API", description: "Desc" });
  });

  test("says the workflow changed elsewhere when the save is refused as stale", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockRejectedValue(
      new V3ApiError({ status: 409, detail: "The workflow was modified since it was last read." })
    );

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    await act(async () => {
      await result.current.save({ silent: true });
    });
    // The header pill quotes this, and the stale draft is not re-sent by itself.
    expect(store.get(workflowSaveErrorAtom)).toEqual(
      expect.objectContaining({ kind: "rejected", detail: "workspace.workflows.changed_elsewhere" })
    );

    await act(async () => {
      await result.current.save();
    });
    expect(toastError).toHaveBeenCalledWith("workspace.workflows.changed_elsewhere");
  });

  test("does not flag a failed state for a draft that never left the client", async () => {
    getWorkflow.mockResolvedValue({ ...apiWorkflow, name: "  " });

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow).toBeTruthy());

    await act(async () => {
      await result.current.save({ silent: true });
    });

    // "Save failed" means the server refused it. An unfinished draft is the validation UI's job.
    expect(updateWorkflow).not.toHaveBeenCalled();
    expect(store.get(workflowSaveErrorAtom)).toBeNull();
  });
});

describe("silent save (autosave mode)", () => {
  test("saves without a success toast", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockResolvedValue(apiWorkflow);

    const { result } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    await act(async () => {
      await result.current.save({ silent: true });
    });

    expect(updateWorkflow).toHaveBeenCalledWith("wf-api", expect.objectContaining({ name: "From API" }));
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  test("skips an invalid draft quietly instead of toasting", async () => {
    getWorkflow.mockResolvedValue({ ...apiWorkflow, name: "  " });

    const { result } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow).toBeTruthy());

    await act(async () => {
      await result.current.save({ silent: true });
    });

    expect(updateWorkflow).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  test("records a silent failure as persistent state instead of a toast", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockRejectedValue(offlineError());

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    await act(async () => {
      await result.current.save({ silent: true });
    });

    // A toast here would fade before the user noticed it; the header pill reads the state instead
    // and stays failed until a save lands.
    expect(toastError).not.toHaveBeenCalled();
    expect(store.get(workflowSaveErrorAtom)).toEqual(
      expect.objectContaining({ kind: "unreachable", detail: null })
    );
  });
});

describe("autosave", () => {
  test("persists a dirty draft after the debounce window without toasting", { timeout: 10000 }, async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockResolvedValue(apiWorkflow);

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    act(() => {
      store.set(setWorkflowNameAtom, "Renamed by autosave");
    });

    // Debounced: nothing is sent synchronously with the edit.
    expect(updateWorkflow).not.toHaveBeenCalled();
    await waitFor(
      () =>
        expect(updateWorkflow).toHaveBeenCalledWith(
          "wf-api",
          expect.objectContaining({ name: "Renamed by autosave" })
        ),
      { timeout: 4000 }
    );
    expect(toastSuccess).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.isDirty).toBe(false));
  });

  test("collapses a typing burst into one save carrying the final value", { timeout: 15000 }, async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockResolvedValue(apiWorkflow);

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    // A fake clock from here on: a runner pausing between keystrokes must not let a window elapse.
    vi.useFakeTimers();
    try {
      // Keystrokes spaced under the debounce window: each one must restart the timer rather than
      // queue its own PATCH.
      for (const name of ["N", "Na", "Nam", "Name"]) {
        act(() => {
          store.set(setWorkflowNameAtom, name);
        });
        await act(() => vi.advanceTimersByTimeAsync(KEYSTROKE_GAP_MS));
      }
      expect(updateWorkflow).not.toHaveBeenCalled();

      await act(() => vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS));
      expect(updateWorkflow).toHaveBeenCalledTimes(1);
      // The first PATCH carries "Name" either way — save() reads the store, not the timer's closure —
      // so settle past a full debounce window: an uncancelled timer would land its own call here.
      await act(() => vi.advanceTimersByTimeAsync(SETTLE_PAST_WINDOW_MS));
      expect(updateWorkflow).toHaveBeenCalledTimes(1);
      expect(updateWorkflow).toHaveBeenCalledWith("wf-api", expect.objectContaining({ name: "Name" }));
    } finally {
      vi.useRealTimers();
    }
  });

  test("does not autosave for read-only viewers", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: true });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    act(() => {
      store.set(setWorkflowNameAtom, "Renamed");
    });

    await new Promise((resolve) => setTimeout(resolve, SETTLE_PAST_WINDOW_MS));
    expect(updateWorkflow).not.toHaveBeenCalled();
  });

  test(
    "a normalizing schema parse does not leave the draft permanently dirty (no autosave loop)",
    { timeout: 15000 },
    async () => {
      getWorkflow.mockResolvedValue(apiWorkflow);
      updateWorkflow.mockResolvedValue(apiWorkflow);

      const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
      await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

      act(() => {
        store.set(setWorkflowNameAtom, "Edited once");
      });
      await waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(1), { timeout: 4000 });

      // The parsed payload differs structurally from the editor state (schemaVersion default),
      // but the saved snapshot must be the editor state itself — clean, no repeat saves.
      await waitFor(() => expect(result.current.isDirty).toBe(false));
      await new Promise((resolve) => setTimeout(resolve, SETTLE_PAST_WINDOW_MS));
      expect(updateWorkflow).toHaveBeenCalledTimes(1);
    }
  );
});
