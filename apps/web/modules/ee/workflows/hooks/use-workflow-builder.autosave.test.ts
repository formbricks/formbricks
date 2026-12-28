/**
 * @vitest-environment jsdom
 */
import {
  SETTLE_PAST_WINDOW_MS,
  apiWorkflow,
  archiveWorkflow,
  disableWorkflow,
  enableWorkflow,
  getWorkflow,
  offlineError,
  renderBuilder,
  toastError,
  toastSuccess,
  unarchiveWorkflow,
  updateWorkflow,
} from "./__mocks__/use-workflow-builder-setup";
import { act, waitFor } from "@testing-library/react";
import { createStore } from "jotai";
import { describe, expect, test } from "vitest";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import {
  hasWorkflowSaveFailedAtom,
  hydrateWorkflowEditorAtom,
  isWorkflowDirtyAtom,
  setWorkflowNameAtom,
  workflowNameAtom,
  workflowSaveErrorAtom,
} from "@/modules/ee/workflows/state/editor";

describe("autosave", () => {
  test("does not retry a failed autosave until the draft changes again", { timeout: 15000 }, async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockRejectedValue(new Error("persistent 500"));

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    act(() => {
      store.set(setWorkflowNameAtom, "Doomed edit");
    });
    await waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(1), { timeout: 4000 });

    // The same draft is not retried on the next debounce window (no PATCH/toast loop)…
    await new Promise((resolve) => setTimeout(resolve, SETTLE_PAST_WINDOW_MS));
    expect(updateWorkflow).toHaveBeenCalledTimes(1);

    // …but a further edit produces a fresh attempt.
    act(() => {
      store.set(setWorkflowNameAtom, "Doomed edit, take two");
    });
    await waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(2), { timeout: 4000 });
  });

  test("retries the failed draft when connectivity returns", { timeout: 15000 }, async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockRejectedValue(offlineError());

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    act(() => {
      store.set(setWorkflowNameAtom, "Edited while offline");
    });
    await waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(1), { timeout: 4000 });
    await waitFor(() => expect(store.get(workflowSaveErrorAtom)?.kind).toBe("unreachable"));

    // The guard holds the identical draft back while nothing has changed…
    await new Promise((resolve) => setTimeout(resolve, SETTLE_PAST_WINDOW_MS));
    expect(updateWorkflow).toHaveBeenCalledTimes(1);

    // …until the browser reports it is back online, which clears the guard and re-arms the debounce
    // without the user having to touch anything.
    updateWorkflow.mockResolvedValue(apiWorkflow);
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(2), { timeout: 4000 });
    await waitFor(() => expect(store.get(workflowSaveErrorAtom)).toBeNull());
    expect(result.current.isDirty).toBe(false);
  });

  test("does not retry a rejected draft when connectivity returns", { timeout: 15000 }, async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockRejectedValue(new V3ApiError({ status: 422, detail: "Definition is invalid." }));

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    act(() => {
      store.set(setWorkflowNameAtom, "Rejected edit");
    });
    await waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(1), { timeout: 4000 });
    await waitFor(() => expect(store.get(workflowSaveErrorAtom)?.kind).toBe("rejected"));

    // Being back online says nothing about a draft the API actively refused; re-sending it would
    // just fail again on every network flap.
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await new Promise((resolve) => setTimeout(resolve, SETTLE_PAST_WINDOW_MS));
    expect(updateWorkflow).toHaveBeenCalledTimes(1);
    expect(store.get(workflowSaveErrorAtom)?.detail).toBe("Definition is invalid.");
  });

  test("clears the failed state once a save succeeds", { timeout: 15000 }, async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockRejectedValueOnce(offlineError()).mockResolvedValue(apiWorkflow);

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    act(() => {
      store.set(setWorkflowNameAtom, "First attempt");
    });
    await waitFor(() => expect(store.get(hasWorkflowSaveFailedAtom)).toBe(true), { timeout: 4000 });

    act(() => {
      store.set(setWorkflowNameAtom, "Second attempt");
    });
    await waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(2), { timeout: 4000 });

    await waitFor(() => expect(store.get(workflowSaveErrorAtom)).toBeNull());
    expect(store.get(hasWorkflowSaveFailedAtom)).toBe(false);
    expect(result.current.isDirty).toBe(false);
  });

  test("flushes a dirty draft on unmount instead of dropping the debounce window", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockResolvedValue(apiWorkflow);

    const { result, store, unmount } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    act(() => {
      store.set(setWorkflowNameAtom, "Edited just before leaving");
    });
    expect(updateWorkflow).not.toHaveBeenCalled();

    unmount();

    expect(updateWorkflow).toHaveBeenCalledWith(
      "wf-api",
      expect.objectContaining({ name: "Edited just before leaving" })
    );
  });

  test("flushes edits typed during an in-flight save instead of dropping them", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    let releaseFirstSave: () => void = () => undefined;
    updateWorkflow
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseFirstSave = () => resolve(apiWorkflow);
          })
      )
      .mockResolvedValue(apiWorkflow);

    const { result, store, unmount } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    // Autosave fires for the first edit and its PATCH stays open (a slow network, up to the 15s
    // mutation timeout).
    act(() => {
      store.set(setWorkflowNameAtom, "In flight");
    });
    await waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(1), { timeout: 4000 });

    // The user keeps typing while that write is open, then navigates away.
    act(() => {
      store.set(setWorkflowNameAtom, "Typed during the save");
    });
    unmount();

    // Still only the open write: save() refuses to overlap it, and this is the window where the
    // newer edits used to be dropped with no error at all, fully online.
    expect(updateWorkflow).toHaveBeenCalledTimes(1);

    await act(() => {
      releaseFirstSave();
      return Promise.resolve();
    });

    await waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(2));
  });

  // Pins the guarantee, not one mechanism: today the deferred flush self-terminates because
  // hydrating another workflow clears isSaving and yields a clean draft. If that ever stops being
  // true, a flush armed for one workflow could PATCH another — this test is the fence.
  test("never lets a deferred flush PATCH a workflow it was not armed for", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    let releaseFirstSave: () => void = () => undefined;
    updateWorkflow
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseFirstSave = () => resolve(apiWorkflow);
          })
      )
      .mockResolvedValue(apiWorkflow);

    const store = createStore();
    const { result, unmount } = renderBuilder({ workflowId: "wf-api", isReadOnly: false }, store);
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    act(() => {
      store.set(setWorkflowNameAtom, "In flight");
    });
    await waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(1), { timeout: 4000 });

    act(() => {
      store.set(setWorkflowNameAtom, "Typed during the save");
    });
    unmount();

    // The layout (and this store) outlive the editor page, so a different workflow can land here
    // before the pending write settles.
    act(() => {
      store.set(hydrateWorkflowEditorAtom, {
        workflow: { ...apiWorkflow, id: "wf-other", name: "Another workflow" },
        flowNodes: [],
        isReadOnly: false,
      });
      store.set(setWorkflowNameAtom, "Edited on the other workflow");
    });

    await act(() => {
      releaseFirstSave();
      return Promise.resolve();
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(updateWorkflow).toHaveBeenCalledTimes(1);
    expect(updateWorkflow).not.toHaveBeenCalledWith("wf-other", expect.anything());
  });

  test("keeps an unsaved draft when the same workflow re-mounts", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockRejectedValue(offlineError());
    const store = createStore();

    const first = renderBuilder({ workflowId: "wf-api", isReadOnly: false }, store);
    await waitFor(() => expect(first.result.current.workflow?.id).toBe("wf-api"));

    act(() => {
      store.set(setWorkflowNameAtom, "Survives the tab switch");
    });
    await waitFor(() => expect(store.get(hasWorkflowSaveFailedAtom)).toBe(true), { timeout: 4000 });
    first.unmount();

    // Coming back to the edit tab: same workflow, same store, a fresh page instance that refetches.
    const second = renderBuilder({ workflowId: "wf-api", isReadOnly: false }, store);

    // No skeleton over work that never left — the editor already holds this workflow.
    expect(second.result.current.isLoading).toBe(false);

    await waitFor(() => expect(getWorkflow).toHaveBeenCalledTimes(2));
    // Hydrating here would rebuild from initialWorkflowEditorState and re-seed lastSavedDraft from
    // the server, destroying the draft AND making it read clean.
    expect(store.get(workflowNameAtom)).toBe("Survives the tab switch");
    expect(store.get(isWorkflowDirtyAtom)).toBe(true);
    second.unmount();
  });

  test("re-hydrates on remount when the draft is clean", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    const store = createStore();

    const first = renderBuilder({ workflowId: "wf-api", isReadOnly: false }, store);
    await waitFor(() => expect(first.result.current.workflow?.id).toBe("wf-api"));
    first.unmount();

    // Nothing local to protect, so a remount must still pick up changes made elsewhere.
    getWorkflow.mockResolvedValue({ ...apiWorkflow, name: "Renamed on the server", status: "enabled" });
    const second = renderBuilder({ workflowId: "wf-api", isReadOnly: false }, store);

    await waitFor(() => expect(store.get(workflowNameAtom)).toBe("Renamed on the server"));
    expect(second.result.current.isEnabled).toBe(true);
    expect(store.get(isWorkflowDirtyAtom)).toBe(false);
    second.unmount();
  });
});

describe("transition", () => {
  test("flushes a dirty draft before enabling", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockResolvedValue(apiWorkflow);
    enableWorkflow.mockResolvedValue({ ...apiWorkflow, status: "enabled" });

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    act(() => {
      store.set(setWorkflowNameAtom, "Renamed before enable");
    });
    await act(() => result.current.enable());

    expect(updateWorkflow).toHaveBeenCalledWith(
      "wf-api",
      expect.objectContaining({ name: "Renamed before enable" })
    );
    expect(enableWorkflow).toHaveBeenCalledWith("wf-api");
    expect(updateWorkflow.mock.invocationCallOrder[0]).toBeLessThan(
      enableWorkflow.mock.invocationCallOrder[0]
    );
  });

  test("enable calls the API + success toast", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    enableWorkflow.mockResolvedValue(apiWorkflow);

    const { result } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    await act(() => result.current.enable());

    await waitFor(() => expect(enableWorkflow).toHaveBeenCalledWith("wf-api"));
    expect(toastSuccess).toHaveBeenCalledWith("workspace.workflows.enable_success");
  });

  test.each([
    ["disable", disableWorkflow, "disable_success"],
    ["archive", archiveWorkflow, "archive_success"],
    ["unarchive", unarchiveWorkflow, "unarchive_success"],
  ] as const)("%s calls the API + success toast", async (op, mock, successKey) => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    mock.mockResolvedValue(apiWorkflow);

    const { result } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    await act(() => result.current[op]());

    await waitFor(() => expect(mock).toHaveBeenCalledWith("wf-api"));
    expect(toastSuccess).toHaveBeenCalledWith(`workspace.workflows.${successKey}`);
  });

  test("API failure surfaces a failure toast", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    archiveWorkflow.mockRejectedValue(offlineError());

    const { result } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    await act(async () => {
      await result.current.archive();
    });

    expect(toastError).toHaveBeenCalledWith("workspace.workflows.archive_failed");
  });

  test("read-only members never fire a lifecycle request", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);

    const { result } = renderBuilder({ workflowId: "wf-api", isReadOnly: true });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    await act(() => result.current.enable());
    await act(() => result.current.disable());
    await act(() => result.current.archive());
    await act(() => result.current.unarchive());

    // The server rejects these with 403; the hook must not even attempt them.
    expect(enableWorkflow).not.toHaveBeenCalled();
    expect(disableWorkflow).not.toHaveBeenCalled();
    expect(archiveWorkflow).not.toHaveBeenCalled();
    expect(unarchiveWorkflow).not.toHaveBeenCalled();
  });

  test("blocks enable with a toast when the pre-flight flush fails", async () => {
    getWorkflow.mockResolvedValue(apiWorkflow);
    updateWorkflow.mockRejectedValue(offlineError());

    const { result, store } = renderBuilder({ workflowId: "wf-api", isReadOnly: false });
    await waitFor(() => expect(result.current.workflow?.id).toBe("wf-api"));

    act(() => {
      store.set(setWorkflowNameAtom, "Renamed but unsaveable");
    });
    await act(() => result.current.enable());

    // Enabling would publish a definition other than the one on screen. The flush is silent, so
    // without this toast the click would look like it did nothing at all.
    expect(enableWorkflow).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith("workspace.workflows.enable_blocked_unsaved_changes");
  });
});
