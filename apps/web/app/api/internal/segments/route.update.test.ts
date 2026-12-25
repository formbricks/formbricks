import {
  DIRECTORY_ID,
  EDITED_FILTERS,
  FILTERS,
  FILTER_TX,
  ORG_ID,
  OTHER_WORKSPACE_ID,
  SEGMENT_ID,
  SURVEY_2_ID,
  SURVEY_ID,
  WORKSPACE_ID,
  memberActor,
  mocks,
  serialized,
  storedSegment,
  update,
  visibleWhere,
  writableWhere,
} from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import { DatabaseError, InvalidInputError } from "@formbricks/types/errors";
import {
  SEGMENT_TITLE_TAKEN_ERROR_MESSAGE,
  SegmentSurveysChangedError,
} from "@/modules/ee/contacts/segments/lib/segment-errors";

describe("PATCH /api/internal/segments/{segmentId}", () => {
  test("saves the change and audits it from the segment as it was to the segment as saved", async () => {
    const response = await update({ title: "Renamed", description: null, isPrivate: false });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(serialized({ title: "Renamed" }));
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      {
        title: "Renamed",
        description: null,
        isPrivate: false,
      },
      { connectedSurveyIds: [SURVEY_ID] }
    );
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "segment",
        targetId: SEGMENT_ID,
        organizationId: ORG_ID,
        status: "success",
        oldObject: storedSegment(),
        newObject: storedSegment({ title: "Renamed" }),
      })
    );
  });

  // ENG-7556: a private segment is its survey's targeting; the answer to an edit carries its filters.
  test("answers another survey's private segment with the uniform 403 when that survey is hidden", async () => {
    const privateSegment = storedSegment({ title: SURVEY_2_ID, isPrivate: true });
    mocks.getSegmentInWorkspace.mockResolvedValue(privateSegment);
    mocks.isPrivateSegmentOfHiddenSurvey.mockResolvedValue(true);
    // The hidden survey is not writable either: the hidden check must answer before the write check names it.
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValue(new Set());

    const response = await update({ filters: FILTERS });

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(mocks.isPrivateSegmentOfHiddenSurvey).toHaveBeenCalledWith(privateSegment, memberActor);
    expect(mocks.getExistingWorkspaceSurveyIds).not.toHaveBeenCalled();
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("leaves isPrivate as stored when the body omits it, so saving a shared segment's filters keeps it shared", async () => {
    await update({ filters: EDITED_FILTERS });
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { filters: EDITED_FILTERS },
      // ENG-7269: a filter change lands only while the filters it was checked against are still stored.
      { connectedSurveyIds: [SURVEY_ID], expectedFilters: FILTERS, expectedIsPrivate: false },
      FILTER_TX
    );
    // ENG-7746: under the locks a v3 edit takes, recursion is checked again in the write's transaction.
    expect(mocks.lockSegmentForFilterEdit).toHaveBeenCalledWith(FILTER_TX, {
      segmentId: SEGMENT_ID,
      scopeId: expect.any(String),
      filters: EDITED_FILTERS,
    });
    expect(mocks.checkForRecursiveSegmentFilter).toHaveBeenLastCalledWith(
      EDITED_FILTERS,
      SEGMENT_ID,
      WORKSPACE_ID,
      FILTER_TX
    );
    expect(mocks.lockSegmentForFilterEdit.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.checkForRecursiveSegmentFilter.mock.invocationCallOrder.at(-1)!
    );
  });

  // ENG-1920: surveys are connected by id alone.
  test.each([
    ["a survey from another workspace", new Map([[SURVEY_2_ID, OTHER_WORKSPACE_ID]])],
    ["a survey id that doesn't resolve (no oracle)", new Map()],
  ])("refuses %s with 422", async (_label, workspaceIdBySurveyId) => {
    mocks.getSurveyWorkspaceIdMap.mockResolvedValue(workspaceIdBySurveyId);

    const response = await update({ surveys: [SURVEY_2_ID] });

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe("Survey and segment are not in the same workspace");
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  // ENG-7269: a segment's stored filters are the targeting of every survey it is connected to, so the
  // write needs `survey.write` on the stored ones as well as the ones the body connects.
  test("requires survey.write on the stored and newly connected surveys in one batched lookup", async () => {
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValueOnce(new Set([SURVEY_ID]));

    const refused = await update({ surveys: [SURVEY_ID, SURVEY_2_ID] });

    expect(refused.status).toBe(403);
    expect((await refused.json()).detail).toBe(
      "This segment targets surveys you can't edit, so you can't change it. Copy it to change your own survey's targeting."
    );
    // SURVEY_ID is already connected: only the added SURVEY_2_ID must be in the caller's workspace.
    expect(mocks.getSurveyWorkspaceIdMap).toHaveBeenCalledWith([SURVEY_2_ID]);
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledOnce();
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(
      WORKSPACE_ID,
      [SURVEY_ID, SURVEY_2_ID],
      writableWhere
    );
    expect(mocks.updateSegment).not.toHaveBeenCalled();

    expect((await update({ surveys: [SURVEY_ID, SURVEY_2_ID] })).status).toBe(200);
    expect(mocks.updateSegment).toHaveBeenCalledOnce();
  });

  // Decision 24: a shared segment may already target a survey of another workspace on the directory, and a
  // writer in any workspace of the directory may edit it, so only the caller's own surveys need survey.write.
  test("keeps a connected survey of another workspace, checks only the caller's, and answers only theirs", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ surveys: [SURVEY_ID, SURVEY_2_ID] }));
    mocks.updateSegment.mockResolvedValue(storedSegment({ surveys: [SURVEY_ID, SURVEY_2_ID] }));
    mocks.getSurveyWorkspaceIdMap.mockResolvedValue(
      new Map([
        [SURVEY_ID, WORKSPACE_ID],
        [SURVEY_2_ID, OTHER_WORKSPACE_ID],
      ])
    );
    mocks.getOtherWorkspaceSurveyIds.mockResolvedValue([SURVEY_2_ID]);
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValue(new Set([SURVEY_ID]));

    const response = await update({ surveys: [SURVEY_ID, SURVEY_2_ID] });

    expect(response.status).toBe(200);
    expect(mocks.getOtherWorkspaceSurveyIds).toHaveBeenCalledWith(WORKSPACE_ID, [SURVEY_ID, SURVEY_2_ID]);
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(
      WORKSPACE_ID,
      [SURVEY_ID],
      writableWhere
    );
    // The write stays guarded on every connected survey, the other workspace's included.
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { surveys: [SURVEY_ID, SURVEY_2_ID] },
      { connectedSurveyIds: [SURVEY_ID, SURVEY_2_ID], expectedFilters: FILTERS }
    );
    expect((await response.json()).data.surveys).toEqual([SURVEY_ID]);
  });

  test("leaves out another workspace's surveys a nesting segment reaches (decision 24)", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ filters: [] }));
    mocks.getSurveyIdsTargetedThroughNesting.mockResolvedValue([SURVEY_2_ID]);
    mocks.getOtherWorkspaceSurveyIds.mockResolvedValue([SURVEY_2_ID]);
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValue(new Set([SURVEY_ID]));

    expect((await update({ filters: FILTERS })).status).toBe(200);
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(
      WORKSPACE_ID,
      [SURVEY_ID],
      writableWhere
    );
  });

  test("refuses a change when the caller cannot write a stored connected survey", async () => {
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValueOnce(new Set());

    const response = await update({ title: "Renamed" });

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe(
      "This segment targets surveys you can't edit, so you can't change it. Copy it to change your own survey's targeting."
    );
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(
      WORKSPACE_ID,
      [SURVEY_ID],
      writableWhere
    );
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("requires survey.write on the surveys of segments that nest this one", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ filters: [] }));
    mocks.getSurveyIdsTargetedThroughNesting.mockResolvedValue([SURVEY_2_ID]);
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValueOnce(new Set([SURVEY_ID]));

    const response = await update({ filters: FILTERS });

    expect(response.status).toBe(403);
    expect(mocks.getSurveyIdsTargetedThroughNesting).toHaveBeenCalledWith(SEGMENT_ID);
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(
      WORKSPACE_ID,
      [SURVEY_ID, SURVEY_2_ID],
      writableWhere
    );
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  // ENG-7797: the pre-check reads the nesting surveys before any lock. A survey the caller can't write,
  // attached to a segment nesting this one while the edit waited, must refuse it under the write's locks.
  test("re-checks the surveys of nesting segments in the write's transaction, after its locks", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ filters: [] }));
    // Before the locks no segment nesting this one has a survey; under them SURVEY_2_ID is attached.
    mocks.getSurveyIdsTargetedThroughNesting.mockImplementation((_id: string, client?: unknown) =>
      Promise.resolve(client === FILTER_TX ? [SURVEY_2_ID] : [])
    );
    mocks.getExistingWorkspaceSurveyIds.mockImplementation((_workspaceId: string, surveyIds: string[]) =>
      Promise.resolve(new Set(surveyIds.filter((id) => id === SURVEY_ID)))
    );

    const response = await update({ filters: FILTERS });

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe(
      "This segment targets surveys you can't edit, so you can't change it. Copy it to change your own survey's targeting."
    );
    expect(mocks.getSurveyIdsTargetedThroughNesting).toHaveBeenLastCalledWith(SEGMENT_ID, FILTER_TX);
    expect(mocks.lockSegmentForFilterEdit.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.getSurveyIdsTargetedThroughNesting.mock.invocationCallOrder.at(-1)!
    );
    // The re-check reads through the write's transaction, the connected survey included.
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenLastCalledWith(
      WORKSPACE_ID,
      [SURVEY_ID, SURVEY_2_ID],
      writableWhere,
      FILTER_TX
    );
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("writes a filter change when the re-check under the locks finds every targeted survey writable", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ filters: [] }));
    mocks.getSurveyIdsTargetedThroughNesting.mockResolvedValue([SURVEY_2_ID]);

    expect((await update({ filters: FILTERS })).status).toBe(200);
    expect(mocks.getSurveyIdsTargetedThroughNesting).toHaveBeenLastCalledWith(SEGMENT_ID, FILTER_TX);
    expect(mocks.getOtherWorkspaceSurveyIds).toHaveBeenLastCalledWith(
      WORKSPACE_ID,
      [SURVEY_ID, SURVEY_2_ID],
      FILTER_TX
    );
    expect(mocks.updateSegment).toHaveBeenCalledOnce();
  });

  test.each([
    ["no filters", { title: "Renamed" }],
    // The editor sends the stored filters back with a rename.
    ["the stored filters", { title: "Renamed", filters: FILTERS }],
  ])("skips the nesting lookup for a body with %s (ENG-7269)", async (_label, body) => {
    mocks.getSurveyIdsTargetedThroughNesting.mockResolvedValue([SURVEY_2_ID]);

    expect((await update(body)).status).toBe(200);
    expect(mocks.getSurveyIdsTargetedThroughNesting).not.toHaveBeenCalled();
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(
      WORKSPACE_ID,
      [SURVEY_ID],
      writableWhere
    );
    // Unchanged filters are not written back, so a concurrent filter change isn't undone by a rename.
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { title: "Renamed" },
      { connectedSurveyIds: [SURVEY_ID] }
    );
  });

  test("guards the write on the directly connected surveys only, not the nesting ones", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ filters: [] }));
    mocks.getSurveyIdsTargetedThroughNesting.mockResolvedValue([SURVEY_2_ID]);

    expect((await update({ filters: FILTERS })).status).toBe(200);
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      expect.anything(),
      { connectedSurveyIds: [SURVEY_ID], expectedFilters: [], expectedIsPrivate: false },
      FILTER_TX
    );
  });

  test("checks the edited tree against the stored one for added private references (ENG-7269)", async () => {
    mocks.assertNoAddedPrivateSegmentReferences.mockRejectedValueOnce(
      new InvalidInputError("A segment filter can't use a survey's own targeting segment")
    );

    const response = await update({ filters: EDITED_FILTERS });

    expect(response.status).toBe(422);
    expect(mocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(
      expect.anything(),
      storedSegment().filters,
      WORKSPACE_ID,
      DIRECTORY_ID
    );
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("checks the target surveys before validating the filters", async () => {
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValueOnce(new Set());

    expect((await update({ filters: EDITED_FILTERS })).status).toBe(403);
    expect(mocks.assertAddedSurveyInteractionSurveyIds).not.toHaveBeenCalled();
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("scopes the connected-survey lookup to the workspace where the caller sees every survey", async () => {
    mocks.getUserVisibleSurveyWhere.mockResolvedValue({});
    mocks.resolveSurveyActorContext.mockResolvedValue({ ...memberActor, isOrganizationAdmin: true });

    await update({ surveys: [SURVEY_ID], filters: EDITED_FILTERS });

    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(WORKSPACE_ID, [SURVEY_ID], {});
    expect(mocks.assertAddedSurveyInteractionSurveyIds).toHaveBeenCalled();
    expect(mocks.restoreHiddenSegmentSurveyIds).not.toHaveBeenCalled();
  });

  test("does not look up surveys when the segment has none and the body connects none", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ surveys: [] }));

    expect((await update({ title: "Renamed" })).status).toBe(200);

    expect(mocks.getExistingWorkspaceSurveyIds).not.toHaveBeenCalled();
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { title: "Renamed" },
      { connectedSurveyIds: [] }
    );
  });

  test("answers 409 when a survey was connected after the check", async () => {
    mocks.updateSegment.mockRejectedValue(new SegmentSurveysChangedError());

    const response = await update({ title: "Renamed" });

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe("The segment changed while saving. Reload and try again.");
  });

  test("checks the ids the caller added and keeps the stored ones they can't see", async () => {
    const stored = [{ id: "clfilter0000000000000009", connector: null, resource: FILTERS }];
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ filters: stored }));
    mocks.restoreHiddenSegmentSurveyIds.mockResolvedValue(stored);

    await update({ filters: FILTERS });

    expect(mocks.assertAddedSurveyInteractionSurveyIds).toHaveBeenCalledWith(
      FILTERS,
      stored,
      WORKSPACE_ID,
      visibleWhere
    );
    expect(mocks.restoreHiddenSegmentSurveyIds).toHaveBeenCalledWith(
      FILTERS,
      stored,
      WORKSPACE_ID,
      visibleWhere
    );
    expect(mocks.checkForRecursiveSegmentFilter).toHaveBeenCalledWith(stored, SEGMENT_ID, WORKSPACE_ID);
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { filters: stored },
      { connectedSurveyIds: [SURVEY_ID], expectedFilters: stored, expectedIsPrivate: false },
      FILTER_TX
    );
  });

  test("holds the merged tree to the bounds, so restored ids can't push a filter past them", async () => {
    const surveyIds = Array.from({ length: 101 }, (_, index) => `clsv${String(index).padStart(20, "0")}`);
    mocks.restoreHiddenSegmentSurveyIds.mockResolvedValue([
      {
        id: "clfilter0000000000000001",
        connector: null,
        resource: {
          id: "clresource00000000000001",
          root: { type: "surveyInteraction" },
          qualifier: { operator: "haveCompleted" },
          value: { surveyScope: "specific", surveyIds, within: { amount: 30, unit: "days" } },
        },
      },
    ]);

    const response = await update({ filters: EDITED_FILTERS });

    expect(response.status).toBe(422);
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("answers 409 to a rename onto another segment's title", async () => {
    mocks.updateSegment.mockRejectedValue(new InvalidInputError(SEGMENT_TITLE_TAKEN_ERROR_MESSAGE));

    const response = await update({ title: "Taken" });

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe(
      "A segment with this title already exists in this contact directory."
    );
  });

  test("lets a failed update through as a 500", async () => {
    mocks.updateSegment.mockRejectedValue(new DatabaseError("connection reset"));

    expect((await update({ title: "Renamed" })).status).toBe(500);
  });

  test("answers 422 with the reason for a filter that refers to the segment itself", async () => {
    mocks.checkForRecursiveSegmentFilter.mockRejectedValue(
      new InvalidInputError("Recursive segment filter is not allowed")
    );

    const response = await update({ filters: EDITED_FILTERS });

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe("Recursive segment filter is not allowed");
  });
});
