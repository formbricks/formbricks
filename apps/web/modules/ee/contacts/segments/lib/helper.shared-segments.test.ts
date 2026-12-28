import { mockSurveyFindMany } from "./__mocks__/helper-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { InvalidInputError } from "@formbricks/types/errors";
import { TBaseFilters } from "@formbricks/types/segment";
import {
  assertAddedSurveyInteractionSurveyIds,
  assertNoAddedRestrictedSurveyReferences,
  restoreHiddenSegmentSurveyIds,
} from "@/modules/ee/contacts/segments/lib/helper";
import {
  RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE,
  SegmentRuleRefusedError,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import {
  getRestrictedSurveyIds,
  getVisibleFilterSurveyIds,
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
    vi.mocked(getRestrictedSurveyIds).mockImplementation((ids) =>
      Promise.resolve(ids.filter((id) => id === restrictedId || id === ownSurveyId))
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
