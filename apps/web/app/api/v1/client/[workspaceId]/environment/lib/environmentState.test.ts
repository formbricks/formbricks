import {
  mockActionClasses,
  mockSurveys,
  mockWorkspace,
  mockWorkspaceStateData,
  workspaceId,
} from "./__mocks__/environmentState-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ErrorCode } from "@formbricks/cache";
import { DEFAULT_CREATIVE_STYLE } from "@formbricks/creatives";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { cache } from "@/lib/cache";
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

  test("should return the correct environment state", async () => {
    const result = await getWorkspaceState(workspaceId);

    // Backwards compat: response includes `project` alongside `workspace`,
    // and each survey includes `projectOverwrites` alongside `workspaceOverwrites`
    const surveysWithLegacy = mockSurveys.map((s) => ({
      ...s,
      projectOverwrites: (s as Record<string, unknown>).workspaceOverwrites ?? null,
    }));

    const expectedData = {
      recaptchaSiteKey: "mock_recaptcha_site_key",
      surveys: surveysWithLegacy,
      actionClasses: mockActionClasses,
      workspace: mockWorkspace,
      project: mockWorkspace,
    };

    expect(result.data).toEqual(expectedData);
    expect(getWorkspaceStateData).toHaveBeenCalledWith(workspaceId);
    expect(prisma.workspace.updateMany).not.toHaveBeenCalled();
  });

  test("sends the workspace custom CSS once: not repeated in the legacy project alias (ENG-3552)", async () => {
    const compiledCss = "@layer fb-workspace { #fbjs .x { color: red !important } }";
    vi.mocked(getWorkspaceStateData).mockResolvedValue({
      ...mockWorkspaceStateData,
      workspace: {
        ...mockWorkspaceStateData.workspace,
        workspaceSettings: { ...mockWorkspace, customCss: { light: compiledCss } },
      },
    });

    const result = await getWorkspaceState(workspaceId);
    const data = result.data as typeof result.data & { project: Record<string, unknown> };

    expect(data.workspace.customCss).toEqual({ light: compiledCss });
    // Old SDKs read `project` and know nothing of custom CSS; everything else in it is unchanged.
    expect(data.project).toEqual(mockWorkspace);
    expect(JSON.stringify(data).split(compiledCss)).toHaveLength(2);
  });

  test("adds creatives only when the workspace has deliverable ones (ENG-3994)", async () => {
    const creative: WorkspaceStateData["creatives"][number] = {
      id: "creative-1",
      type: "feedbackButton",
      defaultLanguage: "en-US",
      languages: [{ default: true, enabled: true, language: { code: "en-US", alias: null } }],
      languageMatch: { keys: {}, bases: {} },
      surveyLanguageMatch: { keys: {}, bases: {} },
      autoSelectLanguage: false,
      style: DEFAULT_CREATIVE_STYLE,
      content: { label: { "en-US": "Feedback" }, icon: null },
      position: { desktop: { edge: "right", offset: 50 }, phone: null },
      destination: { type: "link", url: "https://example.com" },
      showOn: "pageView",
      triggers: [],
      conditions: null,
      displayPercentage: null,
      startAt: null,
      endAt: null,
    };
    vi.mocked(getWorkspaceStateData).mockResolvedValue({ ...mockWorkspaceStateData, creatives: [creative] });

    const withCreatives = await getWorkspaceState(workspaceId);
    vi.mocked(getWorkspaceStateData).mockResolvedValue(mockWorkspaceStateData);
    const withoutCreatives = await getWorkspaceState(workspaceId);

    expect(withCreatives.data.creatives).toEqual([creative]);
    // Old SDKs and cached states never see the key unless there is something to show.
    expect(withoutCreatives.data).not.toHaveProperty("creatives");
  });

  test("should throw ResourceNotFoundError if workspace not found", async () => {
    vi.mocked(getWorkspaceStateData).mockRejectedValue(new ResourceNotFoundError("workspace", workspaceId));
    await expect(getWorkspaceState(workspaceId)).rejects.toThrow(ResourceNotFoundError);
  });

  test("should throw ResourceNotFoundError if organization not found", async () => {
    vi.mocked(getWorkspaceStateData).mockRejectedValue(new ResourceNotFoundError("organization", null));
    await expect(getWorkspaceState(workspaceId)).rejects.toThrow(ResourceNotFoundError);
  });

  test("should update workspace when app setup not completed", async () => {
    const incompleteData = {
      ...mockWorkspaceStateData,
      workspace: {
        ...mockWorkspaceStateData.workspace,
        appSetupCompleted: false,
      },
    };
    vi.mocked(getWorkspaceStateData).mockResolvedValue(incompleteData);

    const result = await getWorkspaceState(workspaceId);

    expect(prisma.workspace.updateMany).toHaveBeenCalledWith({
      where: { id: workspaceId, appSetupCompleted: false },
      data: { appSetupCompleted: true },
    });
    expect(result.data).toBeDefined();
  });

  test("should include recaptchaSiteKey if recaptcha variables are set", async () => {
    const result = await getWorkspaceState(workspaceId);

    expect(result.data.recaptchaSiteKey).toBe("mock_recaptcha_site_key");
  });

  test("should cache workspace state with the correct key and TTL", async () => {
    await getWorkspaceState(workspaceId);

    expect(cache.get).toHaveBeenCalledWith(`fb:env:${workspaceId}:state`);
    expect(cache.set).toHaveBeenCalledWith(
      `fb:env:${workspaceId}:state`,
      expect.objectContaining({ data: expect.any(Object) }),
      60 * 1000
    );
  });

  test("bounds database refreshes for a hot workspace while Redis is unavailable", async () => {
    const outageWorkspaceId = "outage-workspace";
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    vi.mocked(cache.get).mockResolvedValue({ ok: false, error: { code: ErrorCode.RedisConnectionError } });

    await getWorkspaceState(outageWorkspaceId);
    await getWorkspaceState(outageWorkspaceId);
    expect(getWorkspaceStateData).toHaveBeenCalledTimes(1);
    expect(cache.set).not.toHaveBeenCalled();

    clock.mockReturnValue(now + 10_001);
    await getWorkspaceState(outageWorkspaceId);
    expect(getWorkspaceStateData).toHaveBeenCalledTimes(2);
    clock.mockRestore();
  });

  test("uses Redis again when it recovers after an outage", async () => {
    const recoveringWorkspaceId = "recovering-workspace";
    vi.mocked(cache.get).mockResolvedValueOnce({
      ok: false,
      error: { code: ErrorCode.RedisConnectionError },
    });

    const duringOutage = await getWorkspaceState(recoveringWorkspaceId);
    const recovered = { data: { ...duringOutage.data, recaptchaSiteKey: "recovered" } };
    vi.mocked(cache.get).mockResolvedValue({ ok: true, data: recovered });

    await expect(getWorkspaceState(recoveringWorkspaceId)).resolves.toEqual(recovered);
    expect(getWorkspaceStateData).toHaveBeenCalledOnce();
  });

  test("coalesces concurrent database refreshes during a Redis outage", async () => {
    vi.mocked(cache.get).mockResolvedValue({ ok: false, error: { code: ErrorCode.RedisConnectionError } });
    let finishLoad: ((value: WorkspaceStateData) => void) | undefined;
    vi.mocked(getWorkspaceStateData).mockReturnValue(
      new Promise<WorkspaceStateData>((resolve) => {
        finishLoad = resolve;
      })
    );

    const first = getWorkspaceState("concurrent-outage-workspace");
    const second = getWorkspaceState("concurrent-outage-workspace");
    await vi.waitFor(() => expect(getWorkspaceStateData).toHaveBeenCalledOnce());
    finishLoad?.(mockWorkspaceStateData);

    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(getWorkspaceStateData).toHaveBeenCalledOnce();
  });

  // ENG-3762: when a hot workspace's state expires, the requests that miss together load it once.
  test("loads and caches the state once for concurrent misses while Redis is healthy", async () => {
    let finishLoad: ((value: WorkspaceStateData) => void) | undefined;
    vi.mocked(getWorkspaceStateData).mockReturnValue(
      new Promise<WorkspaceStateData>((resolve) => {
        finishLoad = resolve;
      })
    );

    const requests = Array.from({ length: 50 }, () => getWorkspaceState("expired-hot-workspace"));
    await vi.waitFor(() => expect(getWorkspaceStateData).toHaveBeenCalled());
    finishLoad?.(mockWorkspaceStateData);

    await Promise.all(requests);
    expect(getWorkspaceStateData).toHaveBeenCalledOnce();
    expect(cache.set).toHaveBeenCalledOnce();
  });

  test("loads again on the next miss once a healthy load has finished", async () => {
    await getWorkspaceState("reloaded-workspace");
    await getWorkspaceState("reloaded-workspace");

    expect(getWorkspaceStateData).toHaveBeenCalledTimes(2);
  });
});
