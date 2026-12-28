import {
  APP_SURVEY_ID,
  FOREIGN_SURVEY_ID,
  ORGANIZATION_ID,
  SESSION,
  UNKNOWN_ID,
  USER_ID,
  WORKSPACE_ID,
  base,
  created,
  feedbackButton,
  grantReadOnlyAccess,
  invalidParamNames,
  patch,
  readCreative,
  store,
  storedDeviceCounts,
  storedPageCounts,
} from "./__mocks__/operations-setup";
import { describe, expect, test, vi } from "vitest";
import { zCreativeStats, zPausedCreatives } from "@formbricks/api-v3-schemas";
import { queueV3AuditLog, skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { readJson } from "@/app/api/v3/lib/test-utils";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { getCreativesAccess } from "@/modules/ee/creatives/lib/access";
import type { TCreativesAccess, TCreativesOperation } from "@/modules/ee/creatives/lib/access-rules";
import { lockDestinationSurvey, pauseSurveyCreativeRecords } from "@/modules/ee/creatives/lib/repository";
import type { TCreativeDayDeviceCount } from "@/modules/ee/creatives/lib/stats-repository";
import {
  archiveV3Creative,
  createV3Creative,
  deleteV3Creative,
  duplicateV3Creative,
  getV3Creative,
  getV3CreativeStats,
  listV3Creatives,
  patchV3Creative,
  pauseV3SurveyCreatives,
  restoreV3Creative,
} from "./operations";
import { ZV3CreativeStatsQuery } from "./schemas";

describe("getV3CreativeStats", () => {
  const stats = (creativeId: string, query: Record<string, string> = {}) =>
    getV3CreativeStats({ ...base, creativeId, query: ZV3CreativeStatsQuery.parse(query) });

  /** The response body, checked against the contract. */
  const statsOf = async (response: Response) => {
    expect(response.status).toBe(200);
    return zCreativeStats.parse((await readJson(response)).data);
  };

  const count = (
    creativeId: string,
    date: string,
    deviceType: TCreativeDayDeviceCount["deviceType"],
    impressions: number,
    clicks: number
  ) => storedDeviceCounts.push({ creativeId, date, deviceType, impressions, clicks });

  const countPage = (creativeId: string, date: string, page: string, impressions: number, clicks: number) =>
    storedPageCounts.push({ creativeId, date, page, impressions, clicks });

  test("counts every UTC day of the range, days without counts included, with totals and Click rate", async () => {
    const { id } = await created(feedbackButton());
    count(id, "2026-10-14", "phone", 30, 3);
    count(id, "2026-10-14", "desktop", 70, 1);
    count(id, "2026-10-16", "desktop", 50, 0);
    count(id, "2026-10-17", "desktop", 999, 9);

    const data = await statsOf(await stats(id, { from: "2026-10-14", to: "2026-10-16" }));

    expect(data).toEqual({
      creativeId: id,
      from: "2026-10-14",
      to: "2026-10-16",
      groupBy: null,
      totals: { impressions: 150, clicks: 4, clickRate: 4 / 150 },
      days: [
        { date: "2026-10-14", impressions: 100, clicks: 4, clickRate: 0.04 },
        { date: "2026-10-15", impressions: 0, clicks: 0, clickRate: null },
        { date: "2026-10-16", impressions: 50, clicks: 0, clickRate: 0 },
      ],
    });
  });

  test("by device type, lists phone, tablet and desktop, the ones without counts too", async () => {
    const { id } = await created(feedbackButton());
    count(id, "2026-10-15", "desktop", 40, 2);
    count(id, "2026-10-16", "desktop", 60, 3);
    count(id, "2026-10-16", "phone", 20, 4);

    const data = await statsOf(await stats(id, { from: "2026-10-15", to: "2026-10-16", groupBy: "device" }));

    expect(data.groupBy).toBe("device");
    expect(data.devices).toEqual([
      { deviceType: "phone", impressions: 20, clicks: 4, clickRate: 0.2 },
      { deviceType: "tablet", impressions: 0, clicks: 0, clickRate: null },
      { deviceType: "desktop", impressions: 100, clicks: 5, clickRate: 0.05 },
    ]);
    expect(data.pages).toBeUndefined();
  });

  test("by page, lists the most Impressions first, then the most Clicks, and `(other)` last", async () => {
    const { id } = await created(feedbackButton());
    countPage(id, "2026-10-15", "example.com/", 10, 1);
    countPage(id, "2026-10-15", "(other)", 50, 0);
    countPage(id, "2026-10-16", "example.com/pricing", 30, 6);
    countPage(id, "2026-10-16", "example.com/", 15, 0);
    countPage(id, "2026-10-16", "example.com/blog", 25, 2);
    countPage(id, "2026-10-16", "example.com/about", 25, 3);

    const data = await statsOf(await stats(id, { from: "2026-10-15", to: "2026-10-16", groupBy: "page" }));

    expect(data.groupBy).toBe("page");
    expect(data.pages).toEqual([
      { page: "example.com/pricing", impressions: 30, clicks: 6, clickRate: 0.2 },
      { page: "example.com/about", impressions: 25, clicks: 3, clickRate: 0.12 },
      { page: "example.com/blog", impressions: 25, clicks: 2, clickRate: 0.08 },
      { page: "example.com/", impressions: 25, clicks: 1, clickRate: 0.04 },
      { page: "(other)", impressions: 50, clicks: 0, clickRate: 0 },
    ]);
    expect(data.devices).toBeUndefined();
  });

  test("covers the 30 UTC days up to today when no range is given, and from 29 days before `to`", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-16T23:30:00-05:00"));
    try {
      const { id } = await created(feedbackButton());

      const latest = await statsOf(await stats(id));
      const ending = await statsOf(await stats(id, { to: "2026-09-30" }));
      const starting = await statsOf(await stats(id, { from: "2026-10-10" }));

      expect([latest.from, latest.to, latest.days.length]).toEqual(["2026-09-18", "2026-10-17", 30]);
      expect([ending.from, ending.to]).toEqual(["2026-09-01", "2026-09-30"]);
      expect([starting.from, starting.to]).toEqual(["2026-10-10", "2026-10-17"]);
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([
    ["`from` after `to`", { from: "2026-10-17", to: "2026-10-16" }, "from"],
    ["a range longer than 366 days", { from: "2025-10-15", to: "2026-10-16" }, "from"],
  ])("answers 400 for %s", async (_name, query, param) => {
    const { id } = await created(feedbackButton());

    const response = await stats(id, query);

    expect(response.status).toBe(400);
    expect(await invalidParamNames(response)).toEqual([param]);
  });

  test("the route refuses a day that isn't `YYYY-MM-DD`, an unknown breakdown and unknown parameters", () => {
    expect(ZV3CreativeStatsQuery.safeParse({ from: "2026-10-16T00:00:00Z" }).success).toBe(false);
    expect(ZV3CreativeStatsQuery.safeParse({ groupBy: "browser" }).success).toBe(false);
    expect(ZV3CreativeStatsQuery.safeParse({ limit: "10" }).success).toBe(false);
  });

  test("a range of exactly 366 days is fine", async () => {
    const { id } = await created(feedbackButton());

    const data = await statsOf(await stats(id, { from: "2025-10-16", to: "2026-10-16" }));

    expect(data.days).toHaveLength(366);
  });

  test("an archived creative keeps its counts, and a duplicate starts with none", async () => {
    const source = await created(feedbackButton());
    count(source.id, "2026-10-16", "phone", 5, 1);
    await archiveV3Creative({ ...base, creativeId: source.id });
    const copy = await readCreative(await duplicateV3Creative({ ...base, creativeId: source.id }));

    const range = { from: "2026-10-16", to: "2026-10-16" };
    expect((await statsOf(await stats(source.id, range))).totals.impressions).toBe(5);
    expect((await statsOf(await stats(copy.id, range))).totals.impressions).toBe(0);
  });

  test("needs read access, and an unknown creative answers the same 403", async () => {
    const { id } = await created(feedbackButton());
    vi.mocked(requireV3WorkspaceAccess).mockImplementation((_auth, workspaceId, permission) =>
      Promise.resolve(
        permission === "read"
          ? { workspaceId, organizationId: ORGANIZATION_ID }
          : Response.json({ code: "forbidden" }, { status: 403 })
      )
    );

    expect((await stats(id)).status).toBe(200);
    expect((await stats(UNKNOWN_ID)).status).toBe(403);

    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(Response.json({}, { status: 403 }));
    expect((await stats(id)).status).toBe(403);
  });
});

describe("pauseV3SurveyCreatives", () => {
  const pauseBody = (surveyId = APP_SURVEY_ID) => ({ workspaceId: WORKSPACE_ID, surveyId });
  const pause = (surveyId?: string, overrides: Partial<Parameters<typeof pauseV3SurveyCreatives>[0]> = {}) =>
    pauseV3SurveyCreatives({ ...base, body: pauseBody(surveyId), ...overrides });

  const auditLog = (): TV3AuditLog => ({
    action: "updated",
    targetType: "creative",
    userId: USER_ID,
    userType: "user",
    targetId: "unknown",
    organizationId: "unknown",
    status: "failure",
    apiUrl: "http://localhost/api/v3/creatives/pause",
  });

  test("pauses the survey's In progress creatives with one write after locking the survey, and names them", async () => {
    const first = await created(feedbackButton({ status: "inProgress" }));
    const second = await created(feedbackButton({ status: "inProgress" }));
    const draft = await created(feedbackButton());

    const response = await pause();
    const data = zPausedCreatives.parse((await readJson(response)).data);

    expect(response.status).toBe(200);
    expect(data.paused).toBe(2);
    expect([...data.creativeIds].sort((a: string, b: string) => a.localeCompare(b))).toEqual(
      [first.id, second.id].sort((a: string, b: string) => a.localeCompare(b))
    );
    expect(store.get(first.id)?.status).toBe("paused");
    expect(store.get(draft.id)?.status).toBe("draft");
    expect(pauseSurveyCreativeRecords).toHaveBeenCalledOnce();
    expect(pauseSurveyCreativeRecords).toHaveBeenCalledWith(
      expect.anything(),
      APP_SURVEY_ID,
      WORKSPACE_ID,
      expect.any(Date)
    );
    // The survey-side lock order: the survey first, then the creatives' rows.
    expect(vi.mocked(lockDestinationSurvey).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(pauseSurveyCreativeRecords).mock.invocationCallOrder[0]
    );
  });

  test("a survey with nothing to pause answers 200 with none paused", async () => {
    await created(feedbackButton({ status: "paused" }));

    const response = await pause();

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toEqual({ paused: 0, creativeIds: [] });
  });

  test("audits each paused creative as a status update by the caller, and not the request itself", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    const log = auditLog();

    await pause(APP_SURVEY_ID, { authentication: SESSION, auditLog: log });

    expect(queueV3AuditLog).toHaveBeenCalledOnce();
    expect(queueV3AuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "creative",
        targetId: id,
        userId: USER_ID,
        organizationId: ORGANIZATION_ID,
        status: "success",
        oldObject: { status: "inProgress" },
        newObject: { status: "paused" },
      }),
      "req_1",
      expect.anything()
    );
    expect(skipV3AuditLog).toHaveBeenCalledWith(log);
  });

  test.each([
    ["unknown", UNKNOWN_ID],
    ["in another workspace", FOREIGN_SURVEY_ID],
  ])("an %s survey answers the same 403 as an unknown id, and pauses nothing", async (_kind, surveyId) => {
    const response = await pause(surveyId);

    expect(response.status).toBe(403);
    expect((await readJson(response)).code).toBe("forbidden");
    expect(pauseSurveyCreativeRecords).not.toHaveBeenCalled();
  });

  test("needs read/write access to the workspace: a read-only member is refused", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    grantReadOnlyAccess();

    const response = await pause();

    expect(response.status).toBe(403);
    expect(store.get(id)?.status).toBe("inProgress");
    expect(pauseSurveyCreativeRecords).not.toHaveBeenCalled();
  });

  test("is refused when Creatives is not available, and pauses nothing", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    vi.mocked(getCreativesAccess).mockResolvedValue("none");

    const response = await pause();

    expect(response.status).toBe(403);
    expect((await readJson(response)).code).toBe("creatives_not_entitled");
    expect(store.get(id)?.status).toBe("inProgress");
  });
});

describe("the licence gate (ENG-6602)", () => {
  // Pausing and closing are PATCHes too, run separately: neither gets past the gate without Creatives.
  type TGateCase = TCreativesOperation | "pause" | "close";

  /** Every operation, on one published creative of the workspace (list and create on the workspace). */
  const runOperation: Record<TGateCase, (id: string) => Promise<Response>> = {
    list: () =>
      listV3Creatives({ ...base, searchParams: new URLSearchParams(`workspaceId=${WORKSPACE_ID}`) }),
    get: (id) => getV3Creative({ ...base, creativeId: id }),
    stats: (id) => getV3CreativeStats({ ...base, creativeId: id, query: ZV3CreativeStatsQuery.parse({}) }),
    create: () => createV3Creative({ ...base, body: feedbackButton() }),
    update: (id) => patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) }),
    pause: (id) => patchV3Creative({ ...base, creativeId: id, body: patch({ status: "paused" }) }),
    close: (id) => patchV3Creative({ ...base, creativeId: id, body: patch({ status: "completed" }) }),
    delete: (id) => deleteV3Creative({ ...base, creativeId: id }),
    archive: (id) => archiveV3Creative({ ...base, creativeId: id }),
    restore: (id) => restoreV3Creative({ ...base, creativeId: id }),
    duplicate: (id) => duplicateV3Creative({ ...base, creativeId: id }),
  };
  const SUCCESS_STATUS: Record<TGateCase, number> = {
    list: 200,
    get: 200,
    stats: 200,
    create: 201,
    update: 200,
    pause: 200,
    close: 200,
    delete: 204,
    archive: 200,
    restore: 200,
    duplicate: 201,
  };
  const OPERATIONS = Object.keys(SUCCESS_STATUS) as TGateCase[];

  const publishedCreative = async (): Promise<string> =>
    (await created(feedbackButton({ status: "inProgress" }))).id;

  const withAccess = (access: TCreativesAccess) => vi.mocked(getCreativesAccess).mockResolvedValue(access);

  const expectNotEntitled = async (response: Response, detail: RegExp) => {
    expect(response.status).toBe(403);
    expect(await readJson(response)).toMatchObject({
      title: "Forbidden",
      status: 403,
      code: "creatives_not_entitled",
      detail: expect.stringMatching(detail),
    });
  };

  test("with the licence, every operation works as before", async () => {
    for (const operation of OPERATIONS) {
      const id = await publishedCreative();
      const response = await runOperation[operation](id);
      expect({ operation, status: response.status }).toEqual({
        operation,
        status: SUCCESS_STATUS[operation],
      });
    }
  });

  // No wind-down (ENG-7847): without Creatives a workspace that still has some can't read, pause, close
  // or delete them either. Nothing is deleted, so they come back with the licence.
  test("without it, every operation is refused and nothing is written", async () => {
    for (const operation of OPERATIONS) {
      const id = await publishedCreative();
      const before = structuredClone(store.get(id));
      withAccess("none");

      await expectNotEntitled(
        await runOperation[operation](id),
        /^Creatives is not available on this instance$/
      );
      expect(store.get(id)).toEqual(before);
      withAccess("full");
    }
    expect(store.size).toBe(OPERATIONS.length);
  });

  test("is decided for the creative's own workspace and organization", async () => {
    const id = await publishedCreative();
    vi.mocked(getCreativesAccess).mockClear();

    await getV3Creative({ ...base, creativeId: id });

    expect(getCreativesAccess).toHaveBeenCalledWith({
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
    });
  });

  test("comes after the caller's own access, so it says nothing about creatives the caller can't see", async () => {
    const id = await publishedCreative();
    withAccess("none");
    vi.mocked(getCreativesAccess).mockClear();

    const unknown = await getV3Creative({ ...base, creativeId: UNKNOWN_ID });
    expect(unknown.status).toBe(403);
    expect((await readJson(unknown)).code).toBe("forbidden");

    vi.mocked(requireV3WorkspaceAccess).mockImplementation(() =>
      Promise.resolve(Response.json({ code: "forbidden" }, { status: 403 }))
    );
    for (const operation of ["get", "list", "create"] as const) {
      const response = await runOperation[operation](id);
      expect(response.status).toBe(403);
      expect((await readJson(response)).code).toBe("forbidden");
    }
    expect(getCreativesAccess).not.toHaveBeenCalled();
  });
});
