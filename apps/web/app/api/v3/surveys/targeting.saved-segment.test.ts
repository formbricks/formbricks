import "./__mocks__/targeting-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { InvalidInputError, ResourceNotFoundError, TooManyRequestsError } from "@formbricks/types/errors";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import {
  getWorkspaceContactDirectoryId,
  lockWorkspaceDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { assertActorCanTargetWithSegment } from "@/modules/ee/contacts/segments/lib/access";
import { isNestedByAnotherSegment } from "@/modules/ee/contacts/segments/lib/segments";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import {
  assertV3SurveySegmentTarget,
  detachV3SurveyToOwnSegment,
  lockV3SurveyOwnSegmentAttributeKeys,
  lockV3SurveySegmentTarget,
} from "./saved-segment-targeting";
import type { TV3SurveyTargetingFilters } from "./schemas";
import {
  V3SurveyTargetingChangedError,
  V3SurveyTargetingRateLimitedError,
  chargeV3SurveySegmentWrite,
} from "./targeting";

describe("assertV3SurveySegmentTarget (ENG-7746)", () => {
  const SEGMENT_ID = "clsgshared0000000000000001";
  const actor = { enforced: true, kind: "apiKey" } as const;
  const check = () => assertV3SurveySegmentTarget({ workspaceId: "ws_1", segmentId: SEGMENT_ID, actor });
  const storedSegment = (overrides: Record<string, unknown> = {}) => ({
    id: SEGMENT_ID,
    isPrivate: false,
    filters: [],
    surveys: [{ id: "survey_other" }],
    ...overrides,
  });

  beforeEach(() => {
    vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue("dir_1");
    vi.mocked(prisma.segment.findFirst).mockResolvedValue(storedSegment() as never);
    vi.mocked(assertActorCanTargetWithSegment).mockResolvedValue(undefined);
  });

  test("accepts a shared segment of the workspace's directory, checked as the caller", async () => {
    await expect(check()).resolves.toEqual({ directoryId: "dir_1" });

    expect(prisma.segment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: SEGMENT_ID, directoryId: "dir_1" } })
    );
    expect(assertActorCanTargetWithSegment).toHaveBeenCalledWith(
      actor,
      { id: SEGMENT_ID, isPrivate: false, filters: [], surveys: ["survey_other"] },
      "ws_1",
      undefined
    );
  });

  test.each([
    [
      "the workspace has no directory",
      () => vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(null),
    ],
    [
      "the segment is not in the directory",
      () => vi.mocked(prisma.segment.findFirst).mockResolvedValue(null),
    ],
    [
      "the segment is private to a survey the caller can't see",
      () =>
        vi
          .mocked(assertActorCanTargetWithSegment)
          .mockRejectedValue(new ResourceNotFoundError("segment", SEGMENT_ID)),
    ],
  ])("answers not found when %s", async (_label, arrange) => {
    arrange();

    await expect(check()).rejects.toMatchObject({
      invalidParams: [
        {
          name: "targeting.segmentId",
          code: "invalid_reference",
          identifier: SEGMENT_ID,
          reason: expect.stringContaining("was not found in this survey's contact directory"),
        },
      ],
    });
  });

  test("relays a filter that reads a survey the caller can't see", async () => {
    vi.mocked(assertActorCanTargetWithSegment).mockRejectedValue(
      new InvalidInputError("reads a hidden survey")
    );

    await expect(check()).rejects.toMatchObject({
      invalidParams: [
        { name: "targeting.segmentId", code: "invalid_reference", reason: "reads a hidden survey" },
      ],
    });
  });

  test("refuses a private segment: it is another survey's own targeting", async () => {
    vi.mocked(prisma.segment.findFirst).mockResolvedValue(storedSegment({ isPrivate: true }) as never);

    await expect(check()).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);
    await expect(check()).rejects.toMatchObject({
      invalidParams: [{ name: "targeting.segmentId", reason: expect.stringContaining("shared segment") }],
    });
  });
});

describe("lockV3SurveySegmentTarget (ENG-7746)", () => {
  // Holding the rows (a delete waits, a filter edit after the checks is refused) is proven by
  // `lib/segment-targeting.concurrent-writes.integration.test.ts`; here, the refusals and the re-check's mapping.
  const actor = { enforced: true, kind: "apiKey" } as const;
  const target = {
    workspaceId: "ws_1",
    segmentId: "clsgshared0000000000000001",
    directoryId: "dir_1",
    actor,
  };

  test.each([
    ["the workspace moved to another directory", { id: "dir_2", matchingKey: "email" as const }, []],
    ["the segment was deleted or made private", { id: "dir_1", matchingKey: "email" as const }, []],
  ])("refuses the write when %s", async (_label, directory, rows) => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue(directory);
    const tx = { $queryRaw: vi.fn().mockResolvedValue(rows) };

    await expect(lockV3SurveySegmentTarget(tx as never, target)).rejects.toMatchObject({
      invalidParams: [{ name: "targeting.segmentId", code: "invalid_reference" }],
    });
    expect(assertActorCanTargetWithSegment).not.toHaveBeenCalled();
  });

  test("re-checks the caller's sight on the filters as locked, refusing as the checks refuse", async () => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue({ id: "dir_1", matchingKey: "email" });
    const tx = { $queryRaw: vi.fn().mockResolvedValue([{ id: target.segmentId, filters: [] }]) };
    vi.mocked(assertActorCanTargetWithSegment).mockRejectedValueOnce(
      new InvalidInputError("Segment filters reference a survey you don't have access to")
    );

    await expect(lockV3SurveySegmentTarget(tx as never, target)).rejects.toMatchObject({
      invalidParams: [{ name: "targeting.segmentId", code: "invalid_reference" }],
    });
    // The re-check runs through the transaction, so its reads take no second pool connection.
    expect(assertActorCanTargetWithSegment).toHaveBeenCalledWith(
      actor,
      { id: target.segmentId, isPrivate: false, filters: [], surveys: [] },
      "ws_1",
      tx
    );
  });

  test("answers a deadlock with a segment write as a targeting conflict", async () => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue({ id: "dir_1", matchingKey: "email" });
    const tx = { $queryRaw: vi.fn().mockRejectedValue(new Error("deadlock detected")) };

    await expect(lockV3SurveySegmentTarget(tx as never, target)).rejects.toBeInstanceOf(
      V3SurveyTargetingChangedError
    );
  });
});

describe("chargeV3SurveySegmentWrite (ENG-7746)", () => {
  test("spends the workspace's state-mutation budget, as the app's segment attach and reset do", async () => {
    await chargeV3SurveySegmentWrite("ws_1");

    expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.actions.stateMutation, "ws_1");
  });

  test("turns a spent budget into its own error, keeping the limiter's refusal", async () => {
    const refusal = new TooManyRequestsError("Maximum number of requests reached. Try again in 30s", 30);
    vi.mocked(applyRateLimit).mockRejectedValueOnce(refusal);

    const error = await chargeV3SurveySegmentWrite("ws_1").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(V3SurveyTargetingRateLimitedError);
    expect((error as V3SurveyTargetingRateLimitedError).refusal).toBe(refusal);
  });

  test("rethrows anything but the limiter's refusal", async () => {
    vi.mocked(applyRateLimit).mockRejectedValueOnce(new Error("valkey down"));

    await expect(chargeV3SurveySegmentWrite("ws_1")).rejects.toThrow("valkey down");
  });
});

describe("detachV3SurveyToOwnSegment (ENG-7746)", () => {
  const SURVEY_ID = "clsv1234567890123456789012";
  const OWN_ID = "clsgown0000000000000000001";
  const filters = [
    {
      id: "f",
      connector: null,
      resource: {
        id: "r",
        root: { type: "attribute", contactAttributeKey: "plan" },
        qualifier: { operator: "equals" },
        value: "pro",
      },
    },
  ] as unknown as TV3SurveyTargetingFilters;
  const detach = (tx: unknown, directoryId: string | null = "dir_1") =>
    detachV3SurveyToOwnSegment(tx as never, {
      surveyId: SURVEY_ID,
      workspaceId: "ws_1",
      directoryId,
      filters,
    });
  const makeTx = (existing: unknown, presentKeys: string[] = ["plan"]) => ({
    // The `FOR KEY SHARE` read of the directory's keys the filters name.
    $queryRaw: vi.fn().mockResolvedValue(presentKeys.map((key) => ({ key }))),
    segment: {
      findUnique: vi.fn().mockResolvedValue(existing),
      upsert: vi.fn().mockResolvedValue({ id: OWN_ID }),
    },
  });

  beforeEach(() => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue({ id: "dir_1", matchingKey: "email" });
    vi.mocked(isNestedByAnotherSegment).mockResolvedValue(false);
  });

  test("holds the directory and gives the survey a new private segment with the filters, never connecting it", async () => {
    const tx = makeTx(null);

    await expect(detach(tx)).resolves.toBe(OWN_ID);

    expect(lockWorkspaceDirectory).toHaveBeenCalledWith(tx, "ws_1");
    expect(tx.segment.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { directoryId_title: { directoryId: "dir_1", title: SURVEY_ID } } })
    );
    expect(tx.segment.upsert).toHaveBeenCalledWith({
      where: {
        directoryId_title: { directoryId: "dir_1", title: SURVEY_ID },
        isPrivate: true,
        surveys: { every: { id: SURVEY_ID } },
      },
      create: {
        title: SURVEY_ID,
        isPrivate: true,
        filters,
        workspaceId: "ws_1",
        directoryId: "dir_1",
      },
      update: { filters },
      select: { id: true },
    });
    // The survey update connects it, under the survey's compare-and-set.
    expect(JSON.stringify(tx.segment.upsert.mock.calls[0][0])).not.toContain('"connect"');
  });

  test("holds the attribute keys the filters name before it writes the segment", async () => {
    const tx = makeTx(null);

    await detach(tx);

    const [sql, directoryId, keys] = tx.$queryRaw.mock.calls[0] as [readonly string[], unknown, unknown];
    expect(sql.join("?")).toContain("FOR KEY SHARE");
    expect([directoryId, keys]).toEqual(["dir_1", ["plan"]]);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.segment.upsert.mock.invocationCallOrder[0]
    );
  });

  test("refuses a key deleted since the checks as a 422 on its filter, writing nothing", async () => {
    const tx = makeTx(null, []);

    await expect(detach(tx)).rejects.toMatchObject({
      invalidParams: [
        {
          name: "targeting.filters.0.resource.root.contactAttributeKey",
          code: "invalid_reference",
          identifier: "plan",
        },
      ],
    });
    expect(tx.segment.upsert).not.toHaveBeenCalled();
  });

  test("keys the segment in the workspace while it has no directory", async () => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue(null);
    const tx = makeTx(null);

    await detach(tx, null);

    // No directory has no keys to delete: nothing to hold.
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.segment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ workspaceId_title: { workspaceId: "ws_1", title: SURVEY_ID } }),
        create: expect.objectContaining({ directoryId: null }),
      })
    );
  });

  test.each([
    ["was unlinked from its directory", null],
    ["moved to another directory", { id: "dir_2", matchingKey: "email" as const }],
  ])(
    "refuses with 409, writing nothing, when the workspace %s since the filters were validated",
    async (_label, directory) => {
      vi.mocked(lockWorkspaceDirectory).mockResolvedValue(directory);
      const tx = makeTx(null);

      await expect(detach(tx)).rejects.toBeInstanceOf(V3SurveyTargetingChangedError);
      expect(tx.$queryRaw).not.toHaveBeenCalled();
      expect(tx.segment.upsert).not.toHaveBeenCalled();
    }
  );

  test("refuses with 409 when the workspace gained a directory since filters validated without one", async () => {
    const tx = makeTx(null);

    await expect(detach(tx, null)).rejects.toBeInstanceOf(V3SurveyTargetingChangedError);
    expect(tx.segment.upsert).not.toHaveBeenCalled();
  });

  test("reuses the survey's own private segment left from before, used by nothing else", async () => {
    const tx = makeTx({ id: OWN_ID, isPrivate: true, filters: [], surveys: [] });

    await expect(detach(tx)).resolves.toBe(OWN_ID);
    expect(isNestedByAnotherSegment).toHaveBeenCalledWith(OWN_ID, tx);
    expect(tx.segment.upsert).toHaveBeenCalled();
  });

  test.each([
    ["another survey uses it", { id: OWN_ID, isPrivate: true, filters: [], surveys: [{ id: "clsvother" }] }],
    ["it is a shared segment", { id: OWN_ID, isPrivate: false, filters: [], surveys: [] }],
  ])("refuses when the survey's own segment key is taken: %s", async (_label, existing) => {
    const tx = makeTx(existing);

    await expect(detach(tx)).rejects.toMatchObject({ invalidParams: [{ name: "targeting.filters" }] });
    expect(tx.segment.upsert).not.toHaveBeenCalled();
  });

  test("refuses new filters on a left-over private segment another segment nests (ENG-7269)", async () => {
    vi.mocked(isNestedByAnotherSegment).mockResolvedValue(true);
    const tx = makeTx({ id: OWN_ID, isPrivate: true, filters: [], surveys: [] });

    await expect(detach(tx)).rejects.toMatchObject({
      invalidParams: [{ name: "targeting.filters", reason: expect.stringContaining("another segment") }],
    });
    expect(tx.segment.upsert).not.toHaveBeenCalled();
  });

  test.each([
    ["P2002", "a concurrent detach created it first"],
    ["P2025", "another survey linked it since the read"],
  ])("answers a %s (%s) as a targeting conflict", async (code) => {
    const tx = makeTx(null);
    tx.segment.upsert.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("conflict", { code, clientVersion: "7" })
    );

    await expect(detach(tx)).rejects.toBeInstanceOf(V3SurveyTargetingChangedError);
  });
});

describe("lockV3SurveyOwnSegmentAttributeKeys (ENG-7746)", () => {
  const filters = [
    {
      id: "f",
      connector: null,
      resource: {
        id: "r",
        root: { type: "attribute", contactAttributeKey: "plan" },
        qualifier: { operator: "equals" },
        value: "pro",
      },
    },
  ] as unknown as TV3SurveyTargetingFilters;
  const lock = (tx: unknown, directoryId: string | null) =>
    lockV3SurveyOwnSegmentAttributeKeys(tx as never, {
      workspaceId: "ws_1",
      directoryId,
      filters,
      storedFilters: [],
    });

  test("holds the keys in the directory the filters were validated against", async () => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue({ id: "dir_1", matchingKey: "email" });
    const tx = { $queryRaw: vi.fn().mockResolvedValue([{ key: "plan" }]) };

    await expect(lock(tx, "dir_1")).resolves.toBeUndefined();
    expect(lockWorkspaceDirectory).toHaveBeenCalledWith(tx, "ws_1");
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  test("refuses with 409, holding no key, when the workspace was unlinked since the filters were validated", async () => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue(null);
    const tx = { $queryRaw: vi.fn() };

    await expect(lock(tx, "dir_1")).rejects.toBeInstanceOf(V3SurveyTargetingChangedError);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  test("holds nothing and goes on for a workspace that had and has no directory", async () => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue(null);
    const tx = { $queryRaw: vi.fn() };

    await expect(lock(tx, null)).resolves.toBeUndefined();
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});
