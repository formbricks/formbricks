import { mockSurveyFindFirst } from "./__mocks__/helper-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Prisma } from "@formbricks/database/prisma";
import { InvalidInputError } from "@formbricks/types/errors";
import { TBaseFilters } from "@formbricks/types/segment";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import {
  assertNoAddedPrivateSegmentReferences,
  collectNestedSegmentIds,
  isPrivateSegmentOfHiddenSurvey,
  lockSegmentForFilterEdit,
  lockSegmentNestingInDirectory,
} from "@/modules/ee/contacts/segments/lib/helper";
import {
  hasReachablePrivateSegment,
  lockSegmentsNestingSegmentInItsScope,
} from "@/modules/ee/contacts/segments/lib/segments";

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
    vi.mocked(lockSegmentsNestingSegmentInItsScope).mockImplementation(() => {
      calls.push("nesting-segments");
      return Promise.resolve([]);
    });

    await lockSegmentForFilterEdit(tx, { segmentId: "s1", scopeId: "dir1", filters: nestsSegment("s2") });

    expect(lockSegmentsNestingSegmentInItsScope).toHaveBeenCalledWith(tx, "s1");
    expect(calls).toHaveLength(4);
    expect(calls[1]).toContain("FOR UPDATE");
    expect(calls[2]).toBe("nesting-segments");
    expect(calls[3]).toContain("FOR KEY SHARE");
  });
});
