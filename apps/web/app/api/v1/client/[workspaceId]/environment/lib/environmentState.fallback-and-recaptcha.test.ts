import {
  mockActionClasses,
  mockSurveys,
  mockWorkspaceStateData,
  workspaceId,
} from "./__mocks__/environmentState-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ErrorCode } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { TSurvey } from "@formbricks/types/surveys/types";
import { cache } from "@/lib/cache";
import { capturePostHogEvent } from "@/lib/posthog";
import { WorkspaceStateData, getWorkspaceStateData } from "./data";
import { getWorkspaceState } from "./environmentState";

describe("getWorkspaceState", () => {
  beforeEach(() => {
    vi.resetAllMocks();

    vi.mocked(cache.get).mockResolvedValue({ ok: true, data: null });
    vi.mocked(cache.set).mockResolvedValue({ ok: true, data: undefined });

    // Default mocks for successful retrieval
    vi.mocked(getWorkspaceStateData).mockResolvedValue(mockWorkspaceStateData);
    vi.mocked(prisma.workspace.updateMany).mockResolvedValue({ count: 1 });
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  test("loads a miss on its own once the process holds the most healthy loads it coalesces", async () => {
    let finishHeld: ((value: WorkspaceStateData) => void) | undefined;
    vi.mocked(getWorkspaceStateData).mockReturnValue(
      new Promise<WorkspaceStateData>((resolve) => {
        finishHeld = resolve;
      })
    );
    const held = Array.from({ length: 10_000 }, (_, index) => getWorkspaceState(`held-workspace-${index}`));
    await vi.waitFor(() => expect(getWorkspaceStateData).toHaveBeenCalledTimes(10_000), { timeout: 10_000 });

    vi.mocked(getWorkspaceStateData).mockResolvedValue(mockWorkspaceStateData);
    await Promise.all([getWorkspaceState("over-the-cap"), getWorkspaceState("over-the-cap")]);
    expect(getWorkspaceStateData).toHaveBeenCalledTimes(10_002);

    finishHeld?.(mockWorkspaceStateData);
    await Promise.all(held);
  });

  test("counts a workspace's outage state once when two loads past the coalescing cap both store it", async () => {
    vi.mocked(cache.get).mockResolvedValue({ ok: false, error: { code: ErrorCode.RedisConnectionError } });
    let finishHeld: ((value: WorkspaceStateData) => void) | undefined;
    vi.mocked(getWorkspaceStateData).mockReturnValue(
      new Promise<WorkspaceStateData>((resolve) => {
        finishHeld = resolve;
      })
    );
    const held = Array.from({ length: 10_000 }, (_, index) => getWorkspaceState(`held-outage-${index}`));
    await vi.waitFor(() => expect(getWorkspaceStateData).toHaveBeenCalledTimes(10_000), { timeout: 10_000 });

    // Large states, so the 16 MiB outage budget decides which ones stay.
    vi.mocked(getWorkspaceStateData).mockResolvedValue({
      ...mockWorkspaceStateData,
      actionClasses: [{ ...mockActionClasses[0], name: "x".repeat(250_000) }],
    });
    const [state] = await Promise.all([getWorkspaceState("loaded-twice"), getWorkspaceState("loaded-twice")]);
    expect(getWorkspaceStateData).toHaveBeenCalledTimes(10_002);

    // Fill the budget to exactly what fits beside one copy of "loaded-twice": counted twice, it is evicted.
    const entryBytes = JSON.stringify(state).length * 2;
    const fillers = Math.floor((16 * 1024 * 1024) / entryBytes) - 1;
    for (let index = 0; index < fillers; index += 1) {
      await getWorkspaceState(`outage-filler-${index}`);
    }
    const loadsBefore = vi.mocked(getWorkspaceStateData).mock.calls.length;
    await getWorkspaceState("loaded-twice");
    expect(getWorkspaceStateData).toHaveBeenCalledTimes(loadsBefore);

    finishHeld?.(mockWorkspaceStateData);
    await Promise.all(held);
  });

  test("lets a failed healthy load go, so the next miss loads again", async () => {
    vi.mocked(getWorkspaceStateData)
      .mockRejectedValueOnce(new Error("database unavailable"))
      .mockResolvedValueOnce(mockWorkspaceStateData);

    await expect(getWorkspaceState("failing-workspace")).rejects.toThrow("database unavailable");
    await expect(getWorkspaceState("failing-workspace")).resolves.toHaveProperty("data");
    expect(getWorkspaceStateData).toHaveBeenCalledTimes(2);
  });

  test("falls back and logs safely when the cache read throws", async () => {
    vi.mocked(cache.get).mockRejectedValueOnce(new Error("cache read failed"));

    await expect(getWorkspaceState("thrown-read-workspace")).resolves.toHaveProperty("data");
    expect(getWorkspaceStateData).toHaveBeenCalledOnce();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({ errName: "Error" }),
      "Workspace state cache read threw; using outage fallback"
    );
    expect(JSON.stringify(vi.mocked(logger.debug).mock.calls)).not.toContain("cache read failed");
  });

  test("returns fresh state and logs safely when the cache write throws", async () => {
    vi.mocked(cache.set).mockRejectedValueOnce(new Error("cache write failed"));

    await expect(getWorkspaceState("thrown-write-workspace")).resolves.toHaveProperty("data");
    expect(getWorkspaceStateData).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ errName: "Error" }),
      "Workspace state cache write threw"
    );
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain("cache write failed");
  });

  test("evicts the oldest fallback state when a Redis outage exceeds the local entry limit", async () => {
    vi.mocked(cache.get).mockResolvedValue({ ok: false, error: { code: ErrorCode.RedisConnectionError } });

    for (let index = 0; index < 101; index += 1) {
      await getWorkspaceState(`eviction-workspace-${index}`);
    }
    expect(getWorkspaceStateData).toHaveBeenCalledTimes(101);

    await getWorkspaceState("eviction-workspace-0");
    expect(getWorkspaceStateData).toHaveBeenCalledTimes(102);
  });

  test("should propagate database update errors", async () => {
    const incompleteData = {
      ...mockWorkspaceStateData,
      workspace: {
        ...mockWorkspaceStateData.workspace,
        appSetupCompleted: false,
      },
    };
    vi.mocked(getWorkspaceStateData).mockResolvedValue(incompleteData);
    vi.mocked(prisma.workspace.updateMany).mockRejectedValue(new Error("Database error"));

    // Should throw error since Promise.all will fail if database update fails
    await expect(getWorkspaceState(workspaceId)).rejects.toThrow("Database error");
  });

  test("should include recaptchaSiteKey when IS_RECAPTCHA_CONFIGURED is true", async () => {
    const result = await getWorkspaceState(workspaceId);

    expect(result.data).toHaveProperty("recaptchaSiteKey");
    expect(result.data.recaptchaSiteKey).toBe("mock_recaptcha_site_key");
  });

  test("should handle different survey types and statuses", async () => {
    const mixedSurveys = [
      ...mockSurveys,
      {
        ...mockSurveys[0],
        id: "survey-web-draft",
        type: "app", // Use valid survey type
        status: "draft",
      } as TSurvey,
      {
        ...mockSurveys[0],
        id: "survey-link-completed",
        type: "link",
        status: "completed",
      } as TSurvey,
    ];

    const modifiedData = {
      ...mockWorkspaceStateData,
      surveys: mixedSurveys as unknown as TJsWorkspaceStateSurvey[],
    };
    vi.mocked(getWorkspaceStateData).mockResolvedValue(modifiedData);

    const result = await getWorkspaceState(workspaceId);

    // Backwards compat: each survey includes `projectOverwrites`
    const expectedSurveys = mixedSurveys.map((s) => ({
      ...s,
      projectOverwrites: (s as Record<string, unknown>).workspaceOverwrites ?? null,
    }));
    expect(result.data.surveys).toEqual(expectedSurveys);
  });

  test("should handle empty surveys array", async () => {
    const emptyData = {
      ...mockWorkspaceStateData,
      surveys: [],
    };
    vi.mocked(getWorkspaceStateData).mockResolvedValue(emptyData);

    const result = await getWorkspaceState(workspaceId);

    expect(result.data.surveys).toEqual([]);
  });

  test("should handle empty actionClasses array", async () => {
    const emptyData = {
      ...mockWorkspaceStateData,
      actionClasses: [],
    };
    vi.mocked(getWorkspaceStateData).mockResolvedValue(emptyData);

    const result = await getWorkspaceState(workspaceId);

    expect(result.data.actionClasses).toEqual([]);
  });

  test("should capture app_connected PostHog event when app setup completes", async () => {
    const noCodeAction = {
      ...mockActionClasses[0],
      id: "action-2",
      type: "noCode" as const,
      key: null,
    };
    const incompleteWorkspaceData = {
      ...mockWorkspaceStateData,
      workspace: {
        ...mockWorkspaceStateData.workspace,
        appSetupCompleted: false,
      },
      actionClasses: [...mockActionClasses, noCodeAction],
    };
    vi.mocked(getWorkspaceStateData).mockResolvedValue(incompleteWorkspaceData);

    await getWorkspaceState(workspaceId);

    expect(capturePostHogEvent).toHaveBeenCalledWith(
      workspaceId,
      "app_connected",
      {
        num_surveys: 1,
        num_code_actions: 1,
        num_no_code_actions: 1,
        organization_id: "mock-org-id",
        workspace_id: workspaceId,
      },
      { organizationId: "mock-org-id", workspaceId }
    );
  });

  test("does not capture app_connected when another request already connected the app", async () => {
    vi.mocked(getWorkspaceStateData).mockResolvedValue({
      ...mockWorkspaceStateData,
      workspace: { ...mockWorkspaceStateData.workspace, appSetupCompleted: false },
    });
    vi.mocked(prisma.workspace.updateMany).mockResolvedValue({ count: 0 });

    await getWorkspaceState(workspaceId);

    expect(capturePostHogEvent).not.toHaveBeenCalled();
  });

  test("should not capture app_connected event when app setup already completed", async () => {
    vi.mocked(getWorkspaceStateData).mockResolvedValue(mockWorkspaceStateData);

    await getWorkspaceState(workspaceId);

    expect(capturePostHogEvent).not.toHaveBeenCalled();
  });
});
