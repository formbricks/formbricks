import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Prisma } from "@formbricks/database/prisma";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { MAX_SEGMENT_SURVEY_INTERACTION_IDS_PER_TREE, TBaseFilters } from "@formbricks/types/segment";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import {
  SEGMENT_FILTERS_READ_HIDDEN_SURVEY_MESSAGE,
  assertAddedSegmentSurveyFiltersVisible,
  assertAddedSurveyInteractionSurveyIds,
  assertNoAddedPrivateSegmentReferences,
  assertNoAddedRestrictedSurveyReferences,
  assertSegmentSurveyFiltersVisible,
  assertSurveyInteractionSurveyIds,
  assertSurveysInWorkspace,
  checkForRecursiveSegmentFilter,
  collectNestedSegmentIds,
  collectSurveyIdsFromSegmentFilters,
  getAddedSegmentSurveyIds,
  getSurveyIdsReadBySegments,
  isPrivateSegmentOfHiddenSurvey,
  lockSegmentForFilterEdit,
  lockSegmentNestingInDirectory,
  restoreHiddenSegmentSurveyIds,
  segmentFiltersReadHiddenSurvey,
} from "@/modules/ee/contacts/segments/lib/helper";
import {
  RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE,
  SegmentRuleRefusedError,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import {
  getOtherWorkspaceSurveyIds,
  getRestrictedSurveyIds,
  getSegment,
  getSegmentInWorkspace,
  getSegmentsByIds,
  getVisibleFilterSurveyIds,
  hasReachablePrivateSegment,
  lockSegmentsNestingSegmentInItsScope,
} from "@/modules/ee/contacts/segments/lib/segments";

/** The batched lookup's arguments, as the code under test builds them. */
type TSurveyBatchArgs = { where: { id: { in: string[] }; workspaceId?: string } };
const mockSurveyFindMany = vi.fn<(args: TSurveyBatchArgs) => Promise<{ id: string }[]>>();
const mockSurveyFindFirst = vi.fn();

vi.mock("@formbricks/database", () => ({
  prisma: {
    survey: {
      findMany: (args: TSurveyBatchArgs) => mockSurveyFindMany(args),
      findFirst: (...args: unknown[]) => mockSurveyFindFirst(...args),
    },
  },
}));

// Mock dependencies
vi.mock("@/modules/ee/contacts/segments/lib/segments", () => ({
  getOtherWorkspaceSurveyIds: vi.fn(),
  getRestrictedSurveyIds: vi.fn(),
  getSegment: vi.fn(),
  getSegmentInWorkspace: vi.fn(),
  getSegmentsByIds: vi.fn(),
  getVisibleFilterSurveyIds: vi.fn(),
  hasReachablePrivateSegment: vi.fn(),
  lockSegmentsNestingSegmentInItsScope: vi.fn(),
}));

vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  getWorkspaceContactDirectory: vi.fn(async () => ({ id: "cldirectory0000000000001" })),
}));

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
    vi.mocked(getSegmentsByIds).mockImplementation(async (ids) =>
      ids.map((id) => ({ id, filters: filtersById[id] }))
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

    vi.mocked(getSegmentsByIds).mockImplementation(async (ids) =>
      ids.map((id) => ({ id, filters: [] as unknown as TBaseFilters }))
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
    vi.mocked(getSegmentsByIds).mockImplementation(async (ids) =>
      ids.map((id) => ({ id, filters: filtersById[id] }))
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
    vi.mocked(getSegmentsByIds).mockImplementation(async (ids) =>
      ids
        .filter((id) => id === existing)
        .map((id) => ({
          id,
          filters: [segmentReference(segmentId)] as unknown as TBaseFilters,
        }))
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
    mockSurveyFindMany.mockImplementation(async ({ where }) => where.id.in.map((id: string) => ({ id })));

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
    mockSurveyFindMany.mockImplementation(async ({ where }) =>
      where.id.in.filter((id: string) => id !== "s_205" && id !== "s_210").map((id: string) => ({ id }))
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
          surveyIds: Array.from({ length: 100 }, (_, idIndex) => `s_${filterIndex * 100 + idIndex}`),
          within: { amount: 1, unit: "months" },
        },
      },
    })) as unknown as TBaseFilters;
    mockSurveyFindMany.mockImplementation(async ({ where }) => where.id.in.map((id: string) => ({ id })));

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

describe("segmentFiltersReadHiddenSurvey (ENG-6870)", () => {
  const workspaceId = "ws1";
  const restrictedId = "clrestricted00000000000001";
  const visibleId = "clvisible000000000000000001";
  const member: TSurveyActorContext = {
    enforced: true,
    isOrganizationAdmin: false,
    kind: "user",
    userId: "u1",
  };
  const owner: TSurveyActorContext = {
    enforced: true,
    isOrganizationAdmin: true,
    kind: "user",
    userId: "u0",
  };
  const apiKey: TSurveyActorContext = { enforced: true, kind: "apiKey" };

  const interaction = (surveyScope: "any" | "specific", surveyIds: string[] = []) => ({
    id: `f-${surveyScope}-${surveyIds.join("-")}`,
    connector: null,
    resource: {
      id: "r1",
      root: { type: "surveyInteraction" },
      qualifier: { operator: "haveCompleted" },
      value: { surveyScope, surveyIds, within: { amount: 30, unit: "days" } },
    },
  });
  const nestedSegment = (segmentId: string) => ({
    id: `f-seg-${segmentId}`,
    connector: "and",
    resource: {
      id: "r2",
      root: { type: "segment", segmentId },
      qualifier: { operator: "userIsIn" },
      value: segmentId,
    },
  });
  const tree = (...filters: unknown[]) => filters as TBaseFilters;
  const segment = (id: string, filters: TBaseFilters) =>
    ({ id, filters, workspaceId }) as unknown as Awaited<ReturnType<typeof getSegmentInWorkspace>>;
  const memberHiddenWhere = {
    AND: [
      expect.objectContaining({ OR: expect.arrayContaining([{ visibility: "restricted" }]) }),
      { OR: [{ ownerId: null }, { ownerId: { not: "u1" } }] },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockSurveyFindFirst.mockResolvedValue(null);
  });

  test("an organization owner or manager sees every survey: nothing to look up", async () => {
    const result = await segmentFiltersReadHiddenSurvey(
      tree(interaction("specific", [restrictedId]), nestedSegment("clnested000000000000000001")),
      workspaceId,
      owner
    );

    expect(result).toBe(false);
    expect(mockSurveyFindFirst).not.toHaveBeenCalled();
    expect(getSegment).not.toHaveBeenCalled();
  });

  test("a specific filter on a survey hidden from a member reads a hidden survey", async () => {
    mockSurveyFindFirst.mockResolvedValue({ id: restrictedId });

    const result = await segmentFiltersReadHiddenSurvey(
      tree(interaction("specific", [visibleId, restrictedId])),
      workspaceId,
      member
    );

    expect(result).toBe(true);
    expect(mockSurveyFindFirst).toHaveBeenCalledWith({
      where: { id: { in: [visibleId, restrictedId] }, AND: [memberHiddenWhere] },
      select: { id: true },
    });
  });

  test("an API key is held to the restricted-survey clause", async () => {
    mockSurveyFindFirst.mockResolvedValue({ id: restrictedId });

    expect(
      await segmentFiltersReadHiddenSurvey(tree(interaction("specific", [restrictedId])), workspaceId, apiKey)
    ).toBe(true);
    expect(mockSurveyFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: [expect.objectContaining({ OR: expect.arrayContaining([{ visibility: "restricted" }]) })],
        }),
      })
    );
  });

  // `any` only reads workspace-visible surveys, so it never needs the caller to see more.
  test("`any` scope names no survey and costs no query", async () => {
    expect(await segmentFiltersReadHiddenSurvey(tree(interaction("any")), workspaceId, member)).toBe(false);
    expect(mockSurveyFindFirst).not.toHaveBeenCalled();
  });

  test("follows nested segment filters, at any depth and inside groups", async () => {
    const outer = "clouter0000000000000000001";
    const inner = "clinner0000000000000000001";
    vi.mocked(getSegmentInWorkspace).mockImplementation(async (id: string) =>
      id === outer
        ? segment(outer, tree({ id: "g", connector: null, resource: tree(nestedSegment(inner)) }))
        : segment(inner, tree(interaction("specific", [restrictedId])))
    );
    mockSurveyFindFirst.mockResolvedValue({ id: restrictedId });

    expect(await segmentFiltersReadHiddenSurvey(tree(nestedSegment(outer)), workspaceId, member)).toBe(true);
    expect(mockSurveyFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: [restrictedId] } }) })
    );
  });

  // `getSegmentInWorkspace` answers not found for a segment of another directory than the workspace's.
  test("skips what evaluation skips: itself, a missing segment and another directory's segment", async () => {
    const self = "clself00000000000000000001";
    const missing = "clmissing00000000000000001";
    const foreign = "clforeign00000000000000001";
    vi.mocked(getSegmentInWorkspace).mockImplementation(async (id: string, ws: string) => {
      expect(ws).toBe(workspaceId);
      if (id === missing || id === foreign) throw new ResourceNotFoundError("segment", id);
      throw new Error(`unexpected lookup of ${id}`);
    });

    const result = await segmentFiltersReadHiddenSurvey(
      tree(nestedSegment(self), nestedSegment(missing), nestedSegment(foreign)),
      workspaceId,
      member,
      self
    );

    expect(result).toBe(false);
    expect(getSegmentInWorkspace).toHaveBeenCalledTimes(2);
    expect(mockSurveyFindFirst).not.toHaveBeenCalled();
  });

  test("looks a large id set up in bounded batches and stops at the first hidden one", async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `clsv${String(i).padStart(22, "0")}`);
    mockSurveyFindFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: ids[300] });

    expect(
      await segmentFiltersReadHiddenSurvey(tree(interaction("specific", ids)), workspaceId, member)
    ).toBe(true);
    expect(mockSurveyFindFirst).toHaveBeenCalledTimes(2);
    expect(mockSurveyFindFirst.mock.calls[0][0].where.id.in).toHaveLength(200);
  });

  // CodeRabbit on #9935: many references sharing one nested chain must not each walk it again.
  test("getSurveyIdsReadBySegments reads a chain shared by several segments once", async () => {
    const shared = "clshared00000000000000001";
    vi.mocked(getSegmentInWorkspace).mockImplementation(async (id: string) =>
      segment(id, tree(interaction("specific", [restrictedId])))
    );
    const referencing = Array.from({ length: 5 }, (_, i) => ({
      id: `clref${String(i).padStart(21, "0")}`,
      filters: tree(nestedSegment(shared), interaction("specific", [visibleId])),
    }));

    const read = await getSurveyIdsReadBySegments(referencing, workspaceId);

    expect([...read].sort()).toEqual([restrictedId, visibleId].sort());
    expect(getSegmentInWorkspace).toHaveBeenCalledTimes(1);
  });

  // CodeRabbit on #9935: a draft may store a non-id; it reads nothing and must not reach id validation.
  test("getSurveyIdsReadBySegments skips survey ids that are not ids", async () => {
    const read = await getSurveyIdsReadBySegments(
      [
        {
          id: "clseg0000000000000000001",
          filters: tree(interaction("specific", ["not an id", "", visibleId])),
        },
      ],
      workspaceId
    );

    expect([...read]).toEqual([visibleId]);
  });

  test("assertSegmentSurveyFiltersVisible turns a hidden survey into InvalidInputError", async () => {
    mockSurveyFindFirst.mockResolvedValue({ id: restrictedId });

    await expect(
      assertSegmentSurveyFiltersVisible(tree(interaction("specific", [restrictedId])), workspaceId, member)
    ).rejects.toThrow(new InvalidInputError(SEGMENT_FILTERS_READ_HIDDEN_SURVEY_MESSAGE));
  });
});

describe("edits of a filter holding a hidden survey (ENG-6955)", () => {
  const workspaceId = "ws1";
  const hiddenId = "clrestricted00000000000001";
  const visibleId = "clvisible000000000000000001";
  const nestedSegmentId = "clnested000000000000000001";
  const member: TSurveyActorContext = {
    enforced: true,
    isOrganizationAdmin: false,
    kind: "user",
    userId: "u1",
  };
  const owner: TSurveyActorContext = { ...member, isOrganizationAdmin: true, userId: "u0" };
  const leaf = (id: string, surveyIds: string[], operator = "haveCompleted", amount = 30) =>
    ({
      id,
      connector: null,
      resource: {
        id: `${id}-r`,
        root: { type: "surveyInteraction" },
        qualifier: { operator },
        value: { surveyScope: "specific", surveyIds, within: { amount, unit: "days" } },
      },
    }) as unknown as TBaseFilters[number];
  const nested = (segmentId: string) =>
    ({
      id: `seg-${segmentId}`,
      connector: "and",
      resource: {
        id: "r2",
        root: { type: "segment", segmentId },
        qualifier: { operator: "userIsIn" },
        value: segmentId,
      },
    }) as unknown as TBaseFilters[number];
  const stored = [leaf("f1", [hiddenId])];
  const surveyIdsOf = (filters: TBaseFilters) =>
    filters.map(
      (filter) => (filter.resource as unknown as { value: { surveyIds: string[] } }).value.surveyIds
    );

  beforeEach(() => {
    vi.clearAllMocks();
    mockSurveyFindFirst.mockResolvedValue({ id: hiddenId });
    vi.mocked(getOtherWorkspaceSurveyIds).mockResolvedValue([]);
  });

  test("an unchanged filter adds nothing and the member passes", async () => {
    expect(await getAddedSegmentSurveyIds([leaf("f1", [hiddenId])], stored, workspaceId)).toEqual([]);
    await expect(
      assertAddedSegmentSurveyFiltersVisible([leaf("f1", [hiddenId])], stored, workspaceId, member)
    ).resolves.toBeUndefined();
    expect(mockSurveyFindFirst).not.toHaveBeenCalled();
  });

  test.each([
    ["operator", leaf("f1", [hiddenId], "haveNotCompleted")],
    ["within", leaf("f1", [hiddenId], "haveCompleted", 7)],
  ])("a changed %s makes the hidden id count as added and the member is refused", async (_, edited) => {
    expect(await getAddedSegmentSurveyIds([edited], stored, workspaceId)).toEqual([hiddenId]);
    await expect(
      assertAddedSegmentSurveyFiltersVisible([edited], stored, workspaceId, member)
    ).rejects.toThrow(SEGMENT_FILTERS_READ_HIDDEN_SURVEY_MESSAGE);
  });

  test("a changed filter is refused even when a sibling filter still reads the same hidden survey", async () => {
    const twoReaders = [leaf("f1", [hiddenId]), leaf("f2", [hiddenId], "haveSeen")];
    const edited = [leaf("f1", [hiddenId], "haveNotCompleted"), leaf("f2", [hiddenId], "haveSeen")];
    expect(await getAddedSegmentSurveyIds(edited, twoReaders, workspaceId)).toEqual([hiddenId]);
    await expect(
      assertAddedSegmentSurveyFiltersVisible(edited, twoReaders, workspaceId, member)
    ).rejects.toThrow(InvalidInputError);
  });

  test("a changed filter is refused even when a nested segment in the stored tree reads the same survey", async () => {
    vi.mocked(getSegmentInWorkspace).mockResolvedValue({
      id: nestedSegmentId,
      workspaceId,
      filters: [leaf("n1", [hiddenId])],
    } as unknown as Awaited<ReturnType<typeof getSegmentInWorkspace>>);
    const withSegment = [leaf("f1", [hiddenId]), nested(nestedSegmentId)];
    const edited = [leaf("f1", [hiddenId], "haveNotCompleted"), nested(nestedSegmentId)];
    expect(await getAddedSegmentSurveyIds(edited, withSegment, workspaceId)).toEqual([hiddenId]);
    // The same tree, unchanged, adds nothing.
    expect(await getAddedSegmentSurveyIds(withSegment, withSegment, workspaceId)).toEqual([]);
  });

  test("a nested segment that is new still counts by set difference", async () => {
    vi.mocked(getSegmentInWorkspace).mockResolvedValue({
      id: nestedSegmentId,
      workspaceId,
      filters: [leaf("n1", [hiddenId])],
    } as unknown as Awaited<ReturnType<typeof getSegmentInWorkspace>>);
    expect(await getAddedSegmentSurveyIds([nested(nestedSegmentId)], [], workspaceId)).toEqual([hiddenId]);
  });

  test("a duplicated filter id counts the hidden id as added", async () => {
    const copies = [leaf("f1", [hiddenId]), leaf("f1", [hiddenId])];
    expect(await getAddedSegmentSurveyIds(copies, stored, workspaceId)).toEqual([hiddenId]);
    await expect(assertAddedSegmentSurveyFiltersVisible(copies, stored, workspaceId, member)).rejects.toThrow(
      InvalidInputError
    );
  });

  test("adding or removing a visible survey in a filter holding a hidden one counts the hidden one as added", async () => {
    const mixed = [leaf("f1", [visibleId, hiddenId])];
    expect(await getAddedSegmentSurveyIds([leaf("f1", [hiddenId])], mixed, workspaceId)).toEqual([hiddenId]);
    expect(
      await getAddedSegmentSurveyIds(
        [leaf("f1", [visibleId, hiddenId])],
        [leaf("f1", [hiddenId])],
        workspaceId
      )
    ).toEqual([visibleId, hiddenId]);
  });

  test("an organization owner changes the filter freely", async () => {
    await expect(
      assertAddedSegmentSurveyFiltersVisible(
        [leaf("f1", [hiddenId], "haveNotCompleted", 7)],
        stored,
        workspaceId,
        owner
      )
    ).resolves.toBeUndefined();
  });

  test("restoring refuses a locked rule whose terms changed, naming it, and keeps an unchanged one", async () => {
    vi.mocked(getVisibleFilterSurveyIds).mockResolvedValue(new Set());
    const where = { visibility: "workspace" as const };
    const refusal = restoreHiddenSegmentSurveyIds(
      [leaf("f1", [], "haveNotCompleted")],
      stored,
      workspaceId,
      where
    );
    await expect(refusal).rejects.toThrow(SegmentRuleRefusedError);
    await expect(refusal).rejects.toThrow(/The rule f1 uses surveys you can't see/);

    const restored = await restoreHiddenSegmentSurveyIds([leaf("f1", [])], stored, workspaceId, where);
    expect(surveyIdsOf(restored)).toEqual([[hiddenId]]);
    // The same set a read redacts: the page's workspace, its directory, the caller's visibility.
    expect(getVisibleFilterSurveyIds).toHaveBeenCalledWith([hiddenId], {
      workspaceIds: [workspaceId],
      directoryId: "cldirectory0000000000001",
      visibleSurveyWhere: where,
    });
  });

  test("restoring refuses reshaping [visible, hidden] into [other visible, hidden] (ENG-6955)", async () => {
    vi.mocked(getVisibleFilterSurveyIds).mockResolvedValue(new Set([visibleId]));
    const where = { visibility: "workspace" as const };
    const storedMixed = [leaf("f1", [visibleId, hiddenId])];
    // ENG-7539: a mixed rule is locked as a whole: its visible surveys can't change either.
    await expect(
      restoreHiddenSegmentSurveyIds([leaf("f1", [])], storedMixed, workspaceId, where)
    ).rejects.toThrow(SegmentRuleRefusedError);
    // Sent back as read, its hidden one is kept.
    expect(
      surveyIdsOf(
        await restoreHiddenSegmentSurveyIds([leaf("f1", [visibleId])], storedMixed, workspaceId, where)
      )
    ).toEqual([[visibleId, hiddenId]]);
    // Its operator can't change.
    await expect(
      restoreHiddenSegmentSurveyIds(
        [leaf("f1", [visibleId], "haveNotCompleted")],
        storedMixed,
        workspaceId,
        where
      )
    ).rejects.toThrow(SegmentRuleRefusedError);
  });

  test("a locked rule switched to scope any is refused; a removed one drops its hidden ids", async () => {
    vi.mocked(getVisibleFilterSurveyIds).mockResolvedValue(new Set());
    const anyScope = {
      ...leaf("f1", []),
      resource: {
        ...(leaf("f1", []).resource as object),
        value: { surveyScope: "any", surveyIds: [], within: { amount: 30, unit: "days" } },
      },
    } as unknown as TBaseFilters[number];
    await expect(
      restoreHiddenSegmentSurveyIds([anyScope], stored, workspaceId, { visibility: "workspace" })
    ).rejects.toThrow(SegmentRuleRefusedError);
    expect(await restoreHiddenSegmentSurveyIds([], stored, workspaceId, { visibility: "workspace" })).toEqual(
      []
    );
  });
});

describe("survey ids of a shared segment edited from another workspace (decision 24)", () => {
  const workspaceId = "ws-b";
  const ownId = "clown0000000000000000000001";
  const otherWorkspaceId = "clother000000000000000000001";
  const hiddenId = "clhidden00000000000000000001";
  const interaction = (filterId: string, surveyIds: string[]) => ({
    id: filterId,
    connector: null,
    resource: {
      id: `${filterId}-r`,
      root: { type: "surveyInteraction" },
      qualifier: { operator: "haveNotSeen" },
      value: { surveyScope: "specific", surveyIds, within: { amount: 30, unit: "days" } },
    },
  });
  const tree = (...filters: unknown[]) => filters as TBaseFilters;
  const idsOf = (filters: TBaseFilters) =>
    filters.map(
      (filter) => (filter.resource as unknown as { value: { surveyIds: string[] } }).value.surveyIds
    );

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("an edit is only checked for the survey ids it adds", async () => {
    mockSurveyFindMany.mockResolvedValue([{ id: ownId }]);

    await assertAddedSurveyInteractionSurveyIds(
      tree(interaction("f1", [otherWorkspaceId, ownId])),
      tree(interaction("f1", [otherWorkspaceId])),
      workspaceId
    );

    expect(mockSurveyFindMany).toHaveBeenCalledTimes(1);
    expect(mockSurveyFindMany.mock.calls[0][0].where.id.in).toEqual([ownId]);
  });

  test("an added survey of another workspace is refused", async () => {
    mockSurveyFindMany.mockResolvedValue([]);

    await expect(
      assertAddedSurveyInteractionSurveyIds(tree(interaction("f1", [otherWorkspaceId])), tree(), workspaceId)
    ).rejects.toThrow(InvalidInputError);
  });

  test("a survey of another workspace the editor removed stays removed", async () => {
    vi.mocked(getVisibleFilterSurveyIds).mockResolvedValue(new Set([ownId, otherWorkspaceId]));

    const restored = await restoreHiddenSegmentSurveyIds(
      tree(interaction("f1", [ownId])),
      tree(interaction("f1", [ownId, otherWorkspaceId])),
      workspaceId,
      { visibility: "workspace" }
    );

    expect(idsOf(restored)).toEqual([[ownId]]);
  });

  test("a hidden survey comes back into an unchanged filter that also names another workspace's survey", async () => {
    vi.mocked(getVisibleFilterSurveyIds).mockResolvedValue(new Set([ownId, otherWorkspaceId]));

    const restored = await restoreHiddenSegmentSurveyIds(
      tree(interaction("f1", [ownId, otherWorkspaceId])),
      tree(interaction("f1", [ownId, otherWorkspaceId, hiddenId])),
      workspaceId,
      { visibility: "workspace" }
    );

    expect(idsOf(restored)).toEqual([[ownId, otherWorkspaceId, hiddenId]]);
  });

  test("removing another workspace's survey from a filter that holds a hidden one is refused (ENG-6955)", async () => {
    vi.mocked(getVisibleFilterSurveyIds).mockResolvedValue(new Set([ownId, otherWorkspaceId]));

    await expect(
      restoreHiddenSegmentSurveyIds(
        tree(interaction("f1", [ownId])),
        tree(interaction("f1", [ownId, otherWorkspaceId, hiddenId])),
        workspaceId,
        { visibility: "workspace" }
      )
    ).rejects.toThrow(SegmentRuleRefusedError);
  });
});

describe("assertNoAddedRestrictedSurveyReferences (ENG-7539)", () => {
  const restrictedId = "clrestricted00000000000001";
  const ownSurveyId = "clownsurvey000000000000001";
  const scope = { workspaceIds: ["clworkspace00000000000001"], directoryId: "cldirectory0000000000001" };
  const rule = (id: string, surveyIds: string[], operator = "haveSeen") => ({
    id,
    connector: null,
    resource: {
      id: `${id}-r`,
      root: { type: "surveyInteraction" },
      qualifier: { operator },
      value: { surveyScope: "specific", surveyIds, within: { amount: 30, unit: "days" } },
    },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRestrictedSurveyIds).mockImplementation(async (ids) =>
      ids.filter((id) => id === restrictedId || id === ownSurveyId)
    );
  });

  test("refuses a Restricted survey a write newly names, as a bad request", async () => {
    const refusal = assertNoAddedRestrictedSurveyReferences([rule("f1", [restrictedId])], [], scope);
    await expect(refusal).rejects.toThrow(SegmentRuleRefusedError);
    await expect(refusal).rejects.toThrow(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE);
    expect(getRestrictedSurveyIds).toHaveBeenCalledWith([restrictedId], scope);
  });

  test("keeps a reference already stored, even when the rule is edited", async () => {
    const stored = [rule("f1", [restrictedId])];
    await expect(
      assertNoAddedRestrictedSurveyReferences([rule("f1", [restrictedId], "haveNotSeen")], stored, scope)
    ).resolves.toBeUndefined();
    expect(getRestrictedSurveyIds).not.toHaveBeenCalled();
  });

  test("refuses copying a stored reference into a new rule", async () => {
    const stored = [rule("f1", [restrictedId])];
    await expect(
      assertNoAddedRestrictedSurveyReferences(
        [rule("f1", [restrictedId]), rule("f2", [restrictedId])],
        stored,
        scope
      )
    ).rejects.toThrow(SegmentRuleRefusedError);
  });

  test("lets a survey's own private segment name that survey", async () => {
    await expect(
      assertNoAddedRestrictedSurveyReferences([rule("f1", [ownSurveyId])], [], {
        ...scope,
        ownSurveyIds: [ownSurveyId],
      })
    ).resolves.toBeUndefined();
    await expect(
      assertNoAddedRestrictedSurveyReferences([rule("f1", [ownSurveyId, restrictedId])], [], {
        ...scope,
        ownSurveyIds: [ownSurveyId],
      })
    ).rejects.toThrow(SegmentRuleRefusedError);
  });

  test("lets a survey that is not Restricted through", async () => {
    await expect(
      assertNoAddedRestrictedSurveyReferences([rule("f1", ["clvisible000000000000000001"])], [], scope)
    ).resolves.toBeUndefined();
  });

  test("ENG-7539: looks the ids up in the workspaces and directory it is given (CodeRabbit 4928619113)", async () => {
    await assertNoAddedRestrictedSurveyReferences([rule("f1", [restrictedId])], [], {
      workspaceIds: ["clworkspace00000000000002"],
    }).catch(() => undefined);
    // No directory given: the first workspace's own one.
    expect(getRestrictedSurveyIds).toHaveBeenCalledWith([restrictedId], {
      workspaceIds: ["clworkspace00000000000002"],
      directoryId: "cldirectory0000000000001",
    });
  });
});

describe("assertNoAddedPrivateSegmentReferences (ENG-7269)", () => {
  const WORKSPACE_ID = "clworkspace00000000000001";
  const DIRECTORY_ID = "cldirectory0000000000001";
  const PRIVATE = "clprivatesegment000000001";
  const SHARED = "clsharedsegment0000000001";
  const segmentReference = (segmentId: string) => ({
    id: `filter-${segmentId}`,
    connector: null,
    resource: { root: { type: "segment", segmentId } },
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("refuses a reference the write adds to a private segment", async () => {
    vi.mocked(hasReachablePrivateSegment).mockResolvedValue(true);

    await expect(
      assertNoAddedPrivateSegmentReferences([segmentReference(PRIVATE)], [], WORKSPACE_ID, DIRECTORY_ID)
    ).rejects.toThrow(new InvalidInputError("A segment filter can't use a survey's own targeting segment"));
    expect(hasReachablePrivateSegment).toHaveBeenCalledWith([PRIVATE], WORKSPACE_ID, DIRECTORY_ID, undefined);
  });

  test("counts a malformed node the database would count as a nesting", async () => {
    vi.mocked(hasReachablePrivateSegment).mockResolvedValue(true);

    await expect(
      assertNoAddedPrivateSegmentReferences(
        [{ type: "segment", segmentId: PRIVATE }],
        [],
        WORKSPACE_ID,
        DIRECTORY_ID
      )
    ).rejects.toThrow(InvalidInputError);
  });

  test("accepts a reference to a shared segment", async () => {
    vi.mocked(hasReachablePrivateSegment).mockResolvedValue(false);

    await expect(
      assertNoAddedPrivateSegmentReferences([segmentReference(SHARED)], [], WORKSPACE_ID, DIRECTORY_ID)
    ).resolves.toBeUndefined();
  });

  test("leaves a reference the stored tree already holds, without a query", async () => {
    const stored = [{ id: "group", connector: null, resource: [segmentReference(PRIVATE)] }];

    await expect(
      assertNoAddedPrivateSegmentReferences([segmentReference(PRIVATE)], stored, WORKSPACE_ID, DIRECTORY_ID)
    ).resolves.toBeUndefined();
    expect(hasReachablePrivateSegment).not.toHaveBeenCalled();
  });

  test("checks only the added references that can be segment ids, in one query", async () => {
    vi.mocked(hasReachablePrivateSegment).mockResolvedValue(false);

    await assertNoAddedPrivateSegmentReferences(
      [segmentReference(PRIVATE), segmentReference(SHARED), segmentReference("not an id")],
      [segmentReference(PRIVATE)],
      WORKSPACE_ID,
      DIRECTORY_ID
    );
    expect(hasReachablePrivateSegment).toHaveBeenCalledTimes(1);
    expect(hasReachablePrivateSegment).toHaveBeenCalledWith([SHARED], WORKSPACE_ID, DIRECTORY_ID, undefined);
  });
});

describe("collectNestedSegmentIds (ENG-7269)", () => {
  test("finds a segment id at any depth, in groups, values and malformed nodes, by the database's rule", () => {
    const tree = [
      { resource: { root: { type: "segment", segmentId: "a" } } },
      { resource: [{ resource: { root: { type: "segment", segmentId: "b" } } }] },
      { resource: { root: { type: "attribute" }, value: { nested: { type: "segment", segmentId: "c" } } } },
      { type: "segment", segmentId: "d" },
      { resource: { root: { type: "segment", segmentId: 5 } } },
    ];

    expect([...collectNestedSegmentIds(tree)].sort()).toEqual(["a", "b", "c", "d"]);
    expect(collectNestedSegmentIds(null).size).toBe(0);
  });
});

describe("isPrivateSegmentOfHiddenSurvey (ENG-7556)", () => {
  const restrictedId = "clrestricted00000000000001";
  const member: TSurveyActorContext = {
    enforced: true,
    isOrganizationAdmin: false,
    kind: "user",
    userId: "u1",
  };
  const admin: TSurveyActorContext = {
    enforced: true,
    isOrganizationAdmin: true,
    kind: "user",
    userId: "u0",
  };
  const segment = (isPrivate: boolean, surveys: string[]) => ({ isPrivate, surveys });

  beforeEach(() => {
    vi.clearAllMocks();
    mockSurveyFindFirst.mockResolvedValue(null);
  });

  test("a private segment attached to a hidden survey is hidden", async () => {
    mockSurveyFindFirst.mockResolvedValue({ id: restrictedId });

    expect(await isPrivateSegmentOfHiddenSurvey(segment(true, [restrictedId]), member)).toBe(true);
    expect(mockSurveyFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: [restrictedId] } }) })
    );
  });

  test("a private segment attached to a visible survey is not", async () => {
    expect(await isPrivateSegmentOfHiddenSurvey(segment(true, [restrictedId]), member)).toBe(false);
  });

  // Fails closed, like getSegments' scoped read: an orphan has no survey to vouch for it.
  test("a private segment attached to no survey is hidden from a member", async () => {
    expect(await isPrivateSegmentOfHiddenSurvey(segment(true, []), member)).toBe(true);
    expect(mockSurveyFindFirst).not.toHaveBeenCalled();
  });

  test("a shared segment, and anything for an organization owner or manager, costs no query", async () => {
    expect(await isPrivateSegmentOfHiddenSurvey(segment(false, [restrictedId]), member)).toBe(false);
    expect(await isPrivateSegmentOfHiddenSurvey(segment(true, [restrictedId]), admin)).toBe(false);
    expect(await isPrivateSegmentOfHiddenSurvey(segment(true, []), admin)).toBe(false);
    expect(mockSurveyFindFirst).not.toHaveBeenCalled();
  });
});

describe("segment filter edit locks (ENG-7746)", () => {
  const nestsSegment = (segmentId: string) =>
    [
      {
        id: "f1",
        connector: null,
        resource: {
          id: "r1",
          root: { type: "segment", segmentId },
          value: segmentId,
          qualifier: { operator: "userIsIn" },
        },
      },
    ] as unknown as TBaseFilters;
  const attributeOnly = [
    {
      id: "f2",
      connector: null,
      resource: {
        id: "r2",
        root: { type: "attribute", contactAttributeKey: "plan" },
        value: "pro",
        qualifier: { operator: "equals" },
      },
    },
  ] as unknown as TBaseFilters;
  const makeTx = () => {
    const calls: string[] = [];
    const record =
      (kind: string) =>
      (strings: TemplateStringsArray, ...values: unknown[]) => {
        calls.push(`${kind}:${strings.join("?")}|${JSON.stringify(values)}`);
        return Promise.resolve([]);
      };
    return {
      calls,
      tx: { $executeRaw: record("exec"), $queryRaw: record("query") } as unknown as Prisma.TransactionClient,
    };
  };

  test("a tree nesting no segment takes no nesting lock", async () => {
    const { calls, tx } = makeTx();
    await lockSegmentNestingInDirectory(tx, "dir1", attributeOnly);
    expect(calls).toEqual([]);
  });

  test("a tree nesting a segment takes the directory's nesting lock", async () => {
    const { calls, tx } = makeTx();
    await lockSegmentNestingInDirectory(tx, "dir1", nestsSegment("s2"));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("pg_advisory_xact_lock");
    expect(calls[0]).toContain("segment-nesting:dir1");
  });

  test("a filter edit takes the nesting lock before any segment row lock", async () => {
    const { calls, tx } = makeTx();
    await lockSegmentForFilterEdit(tx, { segmentId: "s1", scopeId: "dir1", filters: nestsSegment("s2") });
    expect(calls[0]).toContain("pg_advisory_xact_lock");
    expect(calls[1]).toContain("FOR UPDATE");
    expect(calls.at(-1)).toContain("FOR KEY SHARE");
  });

  // ENG-7797: in a v3 edit's order, the segments that nest it are locked after the segment and before the
  // segments it nests, so a survey attached to one of them meanwhile is seen by the write's re-check.
  test("a filter edit locks the segments that nest it between its own row and the segments it nests", async () => {
    const { calls, tx } = makeTx();
    vi.mocked(lockSegmentsNestingSegmentInItsScope).mockImplementation(async () => {
      calls.push("nesting-segments");
      return [];
    });

    await lockSegmentForFilterEdit(tx, { segmentId: "s1", scopeId: "dir1", filters: nestsSegment("s2") });

    expect(lockSegmentsNestingSegmentInItsScope).toHaveBeenCalledWith(tx, "s1");
    expect(calls).toHaveLength(4);
    expect(calls[1]).toContain("FOR UPDATE");
    expect(calls[2]).toBe("nesting-segments");
    expect(calls[3]).toContain("FOR KEY SHARE");
  });
});
