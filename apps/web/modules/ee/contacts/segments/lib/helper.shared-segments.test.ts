import { mockSurveyFindFirst, mockSurveyFindMany } from "./__mocks__/helper-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Prisma } from "@formbricks/database/prisma";
import { InvalidInputError } from "@formbricks/types/errors";
import { TBaseFilters } from "@formbricks/types/segment";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import {
  assertAddedSurveyInteractionSurveyIds,
  assertNoAddedPrivateSegmentReferences,
  assertNoAddedRestrictedSurveyReferences,
  collectNestedSegmentIds,
  isPrivateSegmentOfHiddenSurvey,
  lockSegmentForFilterEdit,
  lockSegmentNestingInDirectory,
  restoreHiddenSegmentSurveyIds,
} from "@/modules/ee/contacts/segments/lib/helper";
import {
  RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE,
  SegmentRuleRefusedError,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import {
  getRestrictedSurveyIds,
  getVisibleFilterSurveyIds,
  hasReachablePrivateSegment,
  lockSegmentsNestingSegmentInItsScope,
} from "@/modules/ee/contacts/segments/lib/segments";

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
