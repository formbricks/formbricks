import { mockSurveyFindFirst } from "./__mocks__/helper-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TBaseFilters } from "@formbricks/types/segment";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { collaboratorSurveyWhere } from "@/lib/survey/visibility/predicate";
import {
  SEGMENT_FILTERS_READ_HIDDEN_SURVEY_MESSAGE,
  assertAddedSegmentSurveyFiltersVisible,
  assertSegmentSurveyFiltersVisible,
  getAddedSegmentSurveyIds,
  getSurveyIdsReadBySegments,
  restoreHiddenSegmentSurveyIds,
  segmentFiltersReadHiddenSurvey,
} from "@/modules/ee/contacts/segments/lib/helper";
import { SegmentRuleRefusedError } from "@/modules/ee/contacts/segments/lib/segment-errors";
import {
  getOtherWorkspaceSurveyIds,
  getSegment,
  getSegmentInWorkspace,
  getVisibleFilterSurveyIds,
} from "@/modules/ee/contacts/segments/lib/segments";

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
      { NOT: collaboratorSurveyWhere("u1") },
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
    vi.mocked(getSegmentInWorkspace).mockImplementation((id: string) =>
      Promise.resolve(
        id === outer
          ? segment(outer, tree({ id: "g", connector: null, resource: tree(nestedSegment(inner)) }))
          : segment(inner, tree(interaction("specific", [restrictedId])))
      )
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
    vi.mocked(getSegmentInWorkspace).mockImplementation((id: string, ws: string) => {
      expect(ws).toBe(workspaceId);
      if (id === missing || id === foreign) return Promise.reject(new ResourceNotFoundError("segment", id));
      return Promise.reject(new Error(`unexpected lookup of ${id}`));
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
    vi.mocked(getSegmentInWorkspace).mockImplementation((id: string) =>
      Promise.resolve(segment(id, tree(interaction("specific", [restrictedId]))))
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
