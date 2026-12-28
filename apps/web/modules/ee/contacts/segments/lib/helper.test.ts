import { mockSurveyFindMany } from "./__mocks__/helper-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Prisma } from "@formbricks/database/prisma";
import { InvalidInputError } from "@formbricks/types/errors";
import { MAX_SEGMENT_SURVEY_INTERACTION_IDS_PER_TREE, TBaseFilters } from "@formbricks/types/segment";
import {
  assertSurveyInteractionSurveyIds,
  assertSurveysInWorkspace,
  checkForRecursiveSegmentFilter,
  collectSurveyIdsFromSegmentFilters,
} from "@/modules/ee/contacts/segments/lib/helper";
import { getSegmentsByIds } from "@/modules/ee/contacts/segments/lib/segments";

describe("checkForRecursiveSegmentFilter", () => {
  const WORKSPACE_ID = "workspace-1";
  const segmentReference = (segmentId: string) => ({
    id: `filter-${segmentId}`,
    connector: null,
    resource: { root: { type: "segment", segmentId } },
  });
  const attributeFilter = {
    id: "filter-attribute",
    connector: null,
    resource: {
      id: "resource-attribute",
      root: { type: "attribute", attributeClassName: "user", attributeKey: "email" },
      operator: "equals",
      value: "test@example.com",
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("should throw InvalidInputError when a filter references the same segment ID as the one being checked", async () => {
    const segmentId = "segment-123";
    const filters = [segmentReference(segmentId)];

    await expect(
      checkForRecursiveSegmentFilter(filters as unknown as TBaseFilters, segmentId, WORKSPACE_ID)
    ).rejects.toThrow(new InvalidInputError("Recursive segment filter is not allowed"));

    // The direct reference is refused before any segment is read.
    expect(getSegmentsByIds).not.toHaveBeenCalled();
  });

  test("should complete successfully when filters do not reference the same segment ID as the one being checked", async () => {
    const segmentId = "segment-123";
    const differentSegmentId = "segment-456";

    vi.mocked(getSegmentsByIds).mockResolvedValue([
      { id: differentSegmentId, filters: [attributeFilter] as unknown as TBaseFilters },
    ]);

    await expect(
      checkForRecursiveSegmentFilter(
        [segmentReference(differentSegmentId)] as unknown as TBaseFilters,
        segmentId,
        WORKSPACE_ID
      )
    ).resolves.toBeUndefined();

    expect(getSegmentsByIds).toHaveBeenCalledWith([differentSegmentId], WORKSPACE_ID, undefined);
    expect(getSegmentsByIds).toHaveBeenCalledTimes(1);
  });

  test("should recursively check nested filters for recursive references and throw InvalidInputError", async () => {
    const originalSegmentId = "segment-123";
    const nestedSegmentId = "segment-456";

    vi.mocked(getSegmentsByIds).mockResolvedValueOnce([
      {
        id: nestedSegmentId,
        // The reference back to the original segment sits inside a group.
        filters: [
          { id: "group-1", connector: null, resource: [segmentReference(originalSegmentId)] },
        ] as unknown as TBaseFilters,
      },
    ]);

    await expect(
      checkForRecursiveSegmentFilter(
        [segmentReference(nestedSegmentId)] as unknown as TBaseFilters,
        originalSegmentId,
        WORKSPACE_ID
      )
    ).rejects.toThrow(new InvalidInputError("Recursive segment filter is not allowed"));

    expect(getSegmentsByIds).toHaveBeenCalledWith([nestedSegmentId], WORKSPACE_ID, undefined);
    expect(getSegmentsByIds).toHaveBeenCalledTimes(1);
  });

  test("should detect circular references between multiple segments", async () => {
    const segmentIdA = "segment-A";
    const segmentIdB = "segment-B";
    const segmentIdC = "segment-C";
    // A references B, B references C, C references A.
    const filtersById: Record<string, TBaseFilters> = {
      [segmentIdB]: [segmentReference(segmentIdC)] as unknown as TBaseFilters,
      [segmentIdC]: [segmentReference(segmentIdA)] as unknown as TBaseFilters,
    };
    vi.mocked(getSegmentsByIds).mockImplementation((ids) =>
      Promise.resolve(ids.map((id) => ({ id, filters: filtersById[id] })))
    );

    await expect(
      checkForRecursiveSegmentFilter(
        [segmentReference(segmentIdB)] as unknown as TBaseFilters,
        segmentIdA,
        WORKSPACE_ID
      )
    ).rejects.toThrow(new InvalidInputError("Recursive segment filter is not allowed"));

    expect(getSegmentsByIds).toHaveBeenNthCalledWith(1, [segmentIdB], WORKSPACE_ID, undefined);
    expect(getSegmentsByIds).toHaveBeenNthCalledWith(2, [segmentIdC], WORKSPACE_ID, undefined);
    expect(getSegmentsByIds).toHaveBeenCalledTimes(2);
  });

  test("reads every segment a level references in one query", async () => {
    const segmentId = "segment-123";
    const first = "segment-B";
    const second = "segment-C";

    vi.mocked(getSegmentsByIds).mockImplementation((ids) =>
      Promise.resolve(ids.map((id) => ({ id, filters: [] as unknown as TBaseFilters })))
    );

    await checkForRecursiveSegmentFilter(
      [segmentReference(first), segmentReference(second)] as unknown as TBaseFilters,
      segmentId,
      WORKSPACE_ID
    );

    expect(getSegmentsByIds).toHaveBeenCalledTimes(1);
    expect(getSegmentsByIds).toHaveBeenCalledWith([first, second], WORKSPACE_ID, undefined);
  });

  test("reads the nested segments through the client it is given", async () => {
    const tx = {} as Prisma.TransactionClient;
    vi.mocked(getSegmentsByIds).mockResolvedValue([{ id: "segment-B", filters: [] }]);

    await checkForRecursiveSegmentFilter(
      [segmentReference("segment-B")] as unknown as TBaseFilters,
      "segment-123",
      WORKSPACE_ID,
      tx
    );

    expect(getSegmentsByIds).toHaveBeenCalledWith(["segment-B"], WORKSPACE_ID, tx);
  });

  test("stops on a cycle among other segments that never reaches the checked one", async () => {
    // A references B and B references A: neither is the checked segment, so the walk must end.
    const segmentId = "segment-root";
    const segmentA = "segment-A";
    const segmentB = "segment-B";
    const filtersById: Record<string, TBaseFilters> = {
      [segmentA]: [segmentReference(segmentB)] as unknown as TBaseFilters,
      [segmentB]: [segmentReference(segmentA)] as unknown as TBaseFilters,
    };
    vi.mocked(getSegmentsByIds).mockImplementation((ids) =>
      Promise.resolve(ids.map((id) => ({ id, filters: filtersById[id] })))
    );

    await expect(
      checkForRecursiveSegmentFilter(
        [segmentReference(segmentA)] as unknown as TBaseFilters,
        segmentId,
        WORKSPACE_ID
      )
    ).resolves.toBeUndefined();

    expect(getSegmentsByIds).toHaveBeenCalledTimes(2);
  });

  test("ignores a referenced segment that no longer exists", async () => {
    const segmentId = "segment-123";
    const missing = "segment-gone";
    vi.mocked(getSegmentsByIds).mockResolvedValue([]);

    await expect(
      checkForRecursiveSegmentFilter(
        [segmentReference(missing)] as unknown as TBaseFilters,
        segmentId,
        WORKSPACE_ID
      )
    ).resolves.toBeUndefined();
  });

  test("keeps following the segments that still exist beside a missing one", async () => {
    const segmentId = "segment-root";
    const missing = "segment-gone";
    const existing = "segment-existing";
    vi.mocked(getSegmentsByIds).mockImplementation((ids) =>
      Promise.resolve(
        ids
          .filter((id) => id === existing)
          .map((id) => ({
            id,
            filters: [segmentReference(segmentId)] as unknown as TBaseFilters,
          }))
      )
    );

    await expect(
      checkForRecursiveSegmentFilter(
        [segmentReference(missing), segmentReference(existing)] as unknown as TBaseFilters,
        segmentId,
        WORKSPACE_ID
      )
    ).rejects.toThrow(new InvalidInputError("Recursive segment filter is not allowed"));
  });
});

describe("collectSurveyIdsFromSegmentFilters", () => {
  test("collects ids from specific-scope survey interaction filters, including nested groups", () => {
    const filters = [
      {
        id: "f1",
        connector: null,
        resource: {
          id: "si1",
          root: { type: "surveyInteraction" },
          qualifier: { operator: "haveSeen" },
          value: { surveyScope: "specific", surveyIds: ["s1", "s2"], within: { amount: 1, unit: "months" } },
        },
      },
      {
        id: "group1",
        connector: "and",
        resource: [
          {
            id: "f2",
            connector: null,
            resource: {
              id: "si2",
              root: { type: "surveyInteraction" },
              qualifier: { operator: "haveCompleted" },
              value: { surveyScope: "specific", surveyIds: ["s3"], within: { amount: 1, unit: "months" } },
            },
          },
        ],
      },
    ];

    expect(collectSurveyIdsFromSegmentFilters(filters as unknown as TBaseFilters)).toEqual([
      "s1",
      "s2",
      "s3",
    ]);
  });

  test("ignores any-scope survey interaction filters and other filter types", () => {
    const filters = [
      {
        id: "f1",
        connector: null,
        resource: {
          id: "si1",
          root: { type: "surveyInteraction" },
          qualifier: { operator: "haveSeen" },
          value: { surveyScope: "any", surveyIds: [], within: { amount: 1, unit: "months" } },
        },
      },
      {
        id: "f2",
        connector: "and",
        resource: {
          id: "attr1",
          root: { type: "attribute", contactAttributeKey: "email" },
          qualifier: { operator: "equals" },
          value: "a@b.com",
        },
      },
    ];

    expect(collectSurveyIdsFromSegmentFilters(filters as unknown as TBaseFilters)).toEqual([]);
  });
});

describe("assertSurveyInteractionSurveyIds", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const buildSpecificFilter = (surveyIds: string[]): TBaseFilters =>
    [
      {
        id: "f1",
        connector: null,
        resource: {
          id: "si1",
          root: { type: "surveyInteraction" },
          qualifier: { operator: "haveSeen" },
          value: { surveyScope: "specific", surveyIds, within: { amount: 1, unit: "months" } },
        },
      },
    ] as unknown as TBaseFilters;

  test("skips the DB lookup when there are no specific survey ids", async () => {
    await assertSurveyInteractionSurveyIds(buildSpecificFilter([]), "workspace-1");
    expect(mockSurveyFindMany).not.toHaveBeenCalled();
  });

  test("passes when every referenced survey belongs to the workspace", async () => {
    mockSurveyFindMany.mockResolvedValue([{ id: "s1" }, { id: "s2" }]);

    await expect(
      assertSurveyInteractionSurveyIds(buildSpecificFilter(["s1", "s2"]), "workspace-1")
    ).resolves.toBeUndefined();

    expect(mockSurveyFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["s1", "s2"] }, workspaceId: "workspace-1" },
      select: { id: true },
    });
  });

  test("throws when a referenced survey is missing from the workspace", async () => {
    mockSurveyFindMany.mockResolvedValue([{ id: "s1" }]);

    await expect(
      assertSurveyInteractionSurveyIds(buildSpecificFilter(["s1", "s2"]), "workspace-1")
    ).rejects.toThrow(new InvalidInputError("Survey not found in workspace: s2"));
  });

  test("deduplicates ids collected across filters before querying", async () => {
    const filters = [...buildSpecificFilter(["s1", "s2"]), ...buildSpecificFilter(["s2", "s1"])];
    mockSurveyFindMany.mockResolvedValue([{ id: "s1" }, { id: "s2" }]);

    await expect(assertSurveyInteractionSurveyIds(filters, "workspace-1")).resolves.toBeUndefined();

    expect(mockSurveyFindMany).toHaveBeenCalledTimes(1);
    expect(mockSurveyFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["s1", "s2"] }, workspaceId: "workspace-1" },
      select: { id: true },
    });
  });

  test("splits an oversized id list into bounded sequential batches, all workspace-scoped", async () => {
    const surveyIds = Array.from({ length: 450 }, (_, index) => `s_${index}`);
    mockSurveyFindMany.mockImplementation(({ where }) =>
      Promise.resolve(where.id.in.map((id: string) => ({ id })))
    );

    await expect(
      assertSurveyInteractionSurveyIds(buildSpecificFilter(surveyIds), "workspace-1")
    ).resolves.toBeUndefined();

    // 450 ids at a batch size of 200 -> 200 / 200 / 50, each query scoped to the workspace.
    const batchSizes = mockSurveyFindMany.mock.calls.map(([args]) => args.where.id.in.length);
    expect(batchSizes).toEqual([200, 200, 50]);
    for (const [args] of mockSurveyFindMany.mock.calls) {
      expect(args.where.workspaceId).toBe("workspace-1");
    }
  });

  test("throws on the first missing id in collection order and stops querying further batches", async () => {
    const surveyIds = Array.from({ length: 450 }, (_, index) => `s_${index}`);
    // Two ids in the second batch are foreign/unknown; the earlier one must win, and the third
    // batch must never be queried.
    mockSurveyFindMany.mockImplementation(({ where }) =>
      Promise.resolve(
        where.id.in.filter((id: string) => id !== "s_205" && id !== "s_210").map((id: string) => ({ id }))
      )
    );

    await expect(
      assertSurveyInteractionSurveyIds(buildSpecificFilter(surveyIds), "workspace-1")
    ).rejects.toThrow(new InvalidInputError("Survey not found in workspace: s_205"));

    expect(mockSurveyFindMany).toHaveBeenCalledTimes(2);
  });

  test("a parsed-tree-max payload (the tree-wide id cap) resolves in exactly five batches", async () => {
    // Callers pass ZSegmentFilters-parsed trees, so the largest total this guard can receive is
    // MAX_SEGMENT_SURVEY_INTERACTION_IDS_PER_TREE ids — pin that worst case: ceil(1000/200) = 5
    // sequential batches, no more.
    const filterCount = MAX_SEGMENT_SURVEY_INTERACTION_IDS_PER_TREE / 100;
    const filters = Array.from({ length: filterCount }, (_, filterIndex) => ({
      id: `f_${filterIndex}`,
      connector: filterIndex === 0 ? null : "and",
      resource: {
        id: `si_${filterIndex}`,
        root: { type: "surveyInteraction" },
        qualifier: { operator: "haveSeen" },
        value: {
          surveyScope: "specific",
          surveyIds: Array.from({ length: 100 }, (_survey, idIndex) => `s_${filterIndex * 100 + idIndex}`),
          within: { amount: 1, unit: "months" },
        },
      },
    })) as unknown as TBaseFilters;
    mockSurveyFindMany.mockImplementation(({ where }) =>
      Promise.resolve(where.id.in.map((id: string) => ({ id })))
    );

    await expect(assertSurveyInteractionSurveyIds(filters, "workspace-1")).resolves.toBeUndefined();

    const batchSizes = mockSurveyFindMany.mock.calls.map(([args]) => args.where.id.in.length);
    expect(batchSizes).toEqual([200, 200, 200, 200, 200]);
  });
});

describe("assertSurveysInWorkspace (ENG-3282)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const visibleWhere = { OR: [{ visibility: "workspace" as const }, { ownerId: "user-1" }] };

  test("scopes the lookup to the caller's visibility and rejects a survey it does not admit", async () => {
    mockSurveyFindMany.mockResolvedValue([{ id: "s1" }]);

    await expect(assertSurveysInWorkspace(["s1", "s2", "s1"], "workspace-1", visibleWhere)).rejects.toThrow(
      new InvalidInputError("Survey not found in workspace: s2")
    );
    expect(mockSurveyFindMany).toHaveBeenCalledOnce();
    expect(mockSurveyFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["s1", "s2"] }, workspaceId: "workspace-1", AND: [visibleWhere] },
      select: { id: true },
    });
  });

  test("passes when the caller's visibility admits every survey", async () => {
    mockSurveyFindMany.mockResolvedValue([{ id: "s1" }, { id: "s2" }]);

    await expect(
      assertSurveysInWorkspace(["s1", "s2"], "workspace-1", visibleWhere)
    ).resolves.toBeUndefined();
  });
});
