/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { capturePostHogClientEventWhenReady } from "@/lib/posthog/client";
import { useTrackWorkflowSurface } from "./use-track-workflow-surface";

vi.mock("@/lib/posthog/client", () => ({ capturePostHogClientEventWhenReady: vi.fn() }));

test("a visit starts once the workflow loads and cancels pending capture on leaving", () => {
  const cancel = vi.fn();
  const capture = vi.mocked(capturePostHogClientEventWhenReady).mockReturnValue(cancel);
  const { rerender, unmount } = renderHook(
    (status: string | null) =>
      useTrackWorkflowSurface(status ? "builder" : null, {
        workflowId: "wf1",
        workflowStatus: status ?? undefined,
      }),
    { initialProps: null as string | null }
  );
  expect(capture).not.toHaveBeenCalled();
  rerender("draft");
  expect(capture).toHaveBeenCalledWith(
    "workflow_surface_viewed",
    expect.objectContaining({
      workflow_id: "wf1",
      workflow_status: "draft",
    })
  );
  rerender("enabled");
  expect(capture).toHaveBeenCalledTimes(1);
  expect(cancel).not.toHaveBeenCalled();
  unmount();
  expect(cancel).toHaveBeenCalledOnce();
});
