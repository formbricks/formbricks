import {
  DIRECTORY_ID,
  FILTERS,
  HIDDEN_FILTERS_MESSAGE,
  ORG_ID,
  OTHER_WORKSPACE_ID,
  SEGMENT_ID,
  SURVEY_ID,
  USER_ID,
  WORKSPACE_ID,
  attach,
  checkedActions,
  copy,
  create,
  createBody,
  memberActor,
  mocks,
  operationLimits,
  remove,
  reset,
  serialized,
  storedSegment,
  update,
  visibleWhere,
} from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import {
  DatabaseError,
  InvalidInputError,
  ResourceNotFoundError,
  TooManyRequestsError,
} from "@formbricks/types/errors";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import {
  SEGMENT_TITLE_TAKEN_ERROR_MESSAGE,
  SegmentSurveysChangedError,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import { SEGMENT_DESCRIPTION_MAX_LENGTH, SEGMENT_TITLE_MAX_LENGTH } from "./schemas";

/** Workspace checks pass; the survey-level one answers `surveyAllowed`. */
const actAs = (surveyAllowed: boolean) =>
  mocks.can.mockImplementation((_actor, _action, resource: { type: string }) =>
    Promise.resolve(resource.type !== "survey" || surveyAllowed)
  );

describe("the segment write gate, shared by every write", () => {
  test.each([
    ["POST /segments", () => create(createBody())],
    ["PATCH /segments/{id}", () => update({ title: "Renamed" })],
    ["DELETE /segments/{id}", () => remove()],
    ["POST /segments/{id}/copies", () => copy()],
    ["PUT /surveys/{id}/segment", () => attach()],
    ["POST /surveys/{id}/segment/resets", () => reset()],
  ])("%s authorizes the workspace, then charges its budget, then asks the licence", async (_label, call) => {
    await call();
    expect(checkedActions()[0]).toEqual(["workspace.write", { type: "workspace", id: WORKSPACE_ID }]);
    expect(operationLimits()).toEqual([[rateLimitConfigs.actions.stateMutation.namespace, WORKSPACE_ID]]);
    expect(mocks.getOrganization).toHaveBeenCalledWith(ORG_ID);
    expect(mocks.getIsContactsEnabled).toHaveBeenCalledWith(ORG_ID);
  });

  test("answers the uniform 403 to a caller who can't write the workspace, before the budget and licence", async () => {
    mocks.can.mockResolvedValue(false);

    const response = await create(createBody());

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(operationLimits()).toEqual([]);
    expect(mocks.getIsContactsEnabled).not.toHaveBeenCalled();
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("refuses without advanced targeting, with the reason", async () => {
    mocks.getIsContactsEnabled.mockResolvedValue(false);

    const response = await update({ title: "Renamed" });

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("Advanced targeting is not allowed for this organization");
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for an organization that is gone", async () => {
    mocks.getOrganization.mockResolvedValue(null);

    const response = await remove();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(mocks.deleteSegment).not.toHaveBeenCalled();
  });

  test.each([
    ["PATCH", () => update({ title: "Renamed" })],
    ["DELETE", () => remove()],
  ])(
    "%s answers the uniform 403 for a segment the workspace can't use, after authorizing it",
    async (_label, call) => {
      // Another directory's segment, another workspace's private one, or none at all.
      mocks.getSegmentInWorkspace.mockRejectedValue(new ResourceNotFoundError("segment", SEGMENT_ID));

      const response = await call();

      expect(response.status).toBe(403);
      expect((await response.json()).detail).toBe("You are not authorized to access this resource");
      expect(checkedActions()).toEqual([["workspace.write", { type: "workspace", id: WORKSPACE_ID }]]);
      expect(mocks.getSegmentInWorkspace).toHaveBeenCalledWith(SEGMENT_ID, WORKSPACE_ID);
      expect(mocks.updateSegment).not.toHaveBeenCalled();
      expect(mocks.deleteSegment).not.toHaveBeenCalled();
    }
  );

  test.each([
    ["PATCH", () => update({ title: "Renamed" }, "")],
    ["DELETE", () => remove("")],
  ])("%s answers 400 without the workspace the page acts from", async (_label, call) => {
    expect((await call()).status).toBe(400);
    expect(mocks.can).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for a workspace that doesn't exist", async () => {
    mocks.getOrganizationIdFromWorkspaceId.mockRejectedValue(
      new ResourceNotFoundError("workspace", WORKSPACE_ID)
    );

    expect((await update({ title: "Renamed" })).status).toBe(403);
    expect(mocks.can).not.toHaveBeenCalled();
  });

  test("answers 429 when the workspace's write budget is spent", async () => {
    mocks.applyRateLimit.mockImplementation((config: { namespace: string }) => {
      if (config.namespace === rateLimitConfigs.actions.stateMutation.namespace) {
        return Promise.reject(
          new TooManyRequestsError("Maximum number of requests reached. Please try again later.", 60)
        );
      }
      return Promise.resolve();
    });

    expect((await create(createBody())).status).toBe(429);
    expect(mocks.getIsContactsEnabled).not.toHaveBeenCalled();
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("refuses a cross-site request (CSRF)", async () => {
    expect((await create(createBody(), { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect((await create(createBody())).status).toBe(401);
  });

  // ENG-3282: every survey a mutation targets needs its own write permission.
  test.each([
    ["PUT /surveys/{id}/segment", () => attach(), mocks.loadNewSegmentInSurvey],
    ["POST /segments/{id}/copies", () => copy(), mocks.cloneSegment],
    ["POST /surveys/{id}/segment/resets", () => reset(), mocks.resetSegmentInSurvey],
    ["POST /segments for a survey", () => create(createBody({ surveyId: SURVEY_ID })), mocks.createSegment],
  ] as const)("%s needs survey.write on the survey it targets", async (_label, call, mutation) => {
    actAs(false);
    const refused = await call();
    expect(refused.status).toBe(403);
    expect(checkedActions()).toContainEqual(["survey.write", { type: "survey", id: SURVEY_ID }]);
    expect(mutation).not.toHaveBeenCalled();

    actAs(true);
    expect((await call()).ok).toBe(true);
    expect(mutation).toHaveBeenCalledOnce();
  });
});

describe("POST /api/internal/segments", () => {
  test("refuses a tree that adds a nested private segment with 422 (ENG-7269)", async () => {
    mocks.assertNoAddedPrivateSegmentReferences.mockRejectedValueOnce(
      new InvalidInputError("A segment filter can't use a survey's own targeting segment")
    );

    const response = await create(createBody());

    expect(response.status).toBe(422);
    expect(mocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(
      FILTERS,
      [],
      WORKSPACE_ID,
      DIRECTORY_ID
    );
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  // ENG-7756: a private create upserts the survey's private segment, so the tree it already stores is the
  // baseline: resending it must not read as adding its references.
  test("checks a private create against the stored tree it upserts", async () => {
    const stored = [{ id: "stored", connector: null, resource: FILTERS[0].resource }];
    mocks.getPrivateSegmentFilters.mockResolvedValueOnce(stored);

    const response = await create(createBody({ isPrivate: true, title: SURVEY_ID, surveyId: SURVEY_ID }));

    expect(response.status).toBe(201);
    expect(mocks.getPrivateSegmentFilters).toHaveBeenCalledWith(WORKSPACE_ID, DIRECTORY_ID, SURVEY_ID);
    expect(mocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(
      FILTERS,
      stored,
      WORKSPACE_ID,
      DIRECTORY_ID
    );
    // And the write lands only while that tree is still stored.
    expect(mocks.createSegment).toHaveBeenCalledWith(
      { ...createBody({ isPrivate: true, title: SURVEY_ID, surveyId: SURVEY_ID }) },
      { expectedDirectoryId: DIRECTORY_ID, expectedFilters: stored }
    );
  });

  test("answers a conflict when the stored tree changed since the check", async () => {
    mocks.createSegment.mockRejectedValueOnce(new SegmentSurveysChangedError());

    const response = await create(createBody({ isPrivate: true, title: SURVEY_ID, surveyId: SURVEY_ID }));

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe("The segment changed while saving. Reload and try again.");
  });

  // The baseline is only sound while the create is pinned to its directory. A workspace with none may be
  // moved into one before the write, so its tree is checked as new against the guard's wider case instead.
  test("checks a private create with no directory as new, whatever the stored tree holds", async () => {
    mocks.getWorkspaceContactDirectory.mockResolvedValue(null);
    mocks.getPrivateSegmentFilters.mockResolvedValue([{ id: "stored" }]);

    const response = await create(createBody({ isPrivate: true, title: SURVEY_ID, surveyId: SURVEY_ID }));

    expect(response.status).toBe(201);
    expect(mocks.getPrivateSegmentFilters).not.toHaveBeenCalled();
    expect(mocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(FILTERS, [], WORKSPACE_ID, null);
    expect(mocks.createSegment).toHaveBeenCalledWith(
      { ...createBody({ isPrivate: true, title: SURVEY_ID, surveyId: SURVEY_ID }) },
      { expectedDirectoryId: null }
    );
  });

  test("creates the segment, audits it and captures it in PostHog", async () => {
    const response = await create(createBody({ surveyId: SURVEY_ID }));

    expect(response.status).toBe(201);
    // The connected surveys' names never reach the browser.
    expect((await response.json()).data).toEqual(serialized());
    expect(mocks.createSegment).toHaveBeenCalledWith(
      { ...createBody(), surveyId: SURVEY_ID },
      { expectedDirectoryId: DIRECTORY_ID }
    );
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "created",
        targetType: "segment",
        targetId: SEGMENT_ID,
        organizationId: ORG_ID,
        status: "success",
        newObject: storedSegment(),
      })
    );
    expect(mocks.capturePostHogEvent).toHaveBeenCalledWith(
      USER_ID,
      "segment_created",
      { organization_id: ORG_ID, workspace_id: WORKSPACE_ID, is_private: false },
      { organizationId: ORG_ID, workspaceId: WORKSPACE_ID }
    );
  });

  test("makes a segment private unless told otherwise, titled with its survey's id", async () => {
    const { isPrivate: _isPrivate, ...body } = createBody({ title: SURVEY_ID, surveyId: SURVEY_ID });
    expect((await create(body)).status).toBe(201);
    expect(mocks.createSegment).toHaveBeenCalledWith(
      { ...body, isPrivate: true },
      // No row this survey may rewrite, so nothing to condition the write on.
      { expectedDirectoryId: DIRECTORY_ID }
    );
  });

  test("conditions the write on an existing private segment's empty tree", async () => {
    mocks.getPrivateSegmentFilters.mockResolvedValueOnce([]);

    const { isPrivate: _isPrivate, ...body } = createBody({ title: SURVEY_ID, surveyId: SURVEY_ID });
    expect((await create(body)).status).toBe(201);
    expect(mocks.createSegment).toHaveBeenCalledWith(
      { ...body, isPrivate: true },
      { expectedDirectoryId: DIRECTORY_ID, expectedFilters: [] }
    );
  });

  test("connects no survey to a shared segment made without one", async () => {
    await create(createBody());
    expect(mocks.createSegment).toHaveBeenCalledWith(
      { ...createBody(), surveyId: "" },
      { expectedDirectoryId: DIRECTORY_ID }
    );
  });

  test("refuses a survey from another workspace with 422, once the caller may write to both", async () => {
    mocks.getWorkspaceIdFromSurveyId.mockResolvedValue(OTHER_WORKSPACE_ID);

    const response = await create(createBody({ surveyId: SURVEY_ID }));

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe("Survey and segment are not in the same workspace");
    expect(mocks.can).toHaveBeenCalled();
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("answers 409 when the workspace already has a segment with that title", async () => {
    mocks.createSegment.mockRejectedValue(new InvalidInputError(SEGMENT_TITLE_TAKEN_ERROR_MESSAGE));

    const response = await create(createBody());

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe(
      "A segment with this title already exists in this contact directory."
    );
  });

  test("refuses a private segment that isn't titled with its survey's id as a 400, writing nothing", async () => {
    for (const body of [
      createBody({ isPrivate: true }),
      createBody({ isPrivate: true, surveyId: SURVEY_ID }),
      (({ isPrivate: _isPrivate, ...rest }) => rest)(createBody()),
    ]) {
      const response = await create(body);

      expect(response.status).toBe(400);
      expect((await response.json()).invalid_params).toEqual([expect.objectContaining({ name: "title" })]);
    }
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("lets any other database failure through as a 500", async () => {
    mocks.createSegment.mockRejectedValue(new DatabaseError("connection reset"));

    expect((await create(createBody())).status).toBe(500);
  });

  test("answers the uniform 403, not the workspace comparison, to a caller who can't write to the survey", async () => {
    mocks.getWorkspaceIdFromSurveyId.mockResolvedValue(OTHER_WORKSPACE_ID);
    mocks.can.mockImplementation((_actor: unknown, action: string) =>
      Promise.resolve(action !== "survey.write")
    );

    const response = await create(createBody({ surveyId: SURVEY_ID }));

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("checks interaction filters against the caller's visibility, and the surveys nested segments read", async () => {
    await create(createBody());

    expect(mocks.assertNewSegmentSurveyInteractionSurveyIds).toHaveBeenCalledWith(
      FILTERS,
      WORKSPACE_ID,
      visibleWhere
    );
    expect(mocks.resolveSurveyActorContext).toHaveBeenCalledWith({ type: "user", id: USER_ID }, ORG_ID);
    expect(mocks.assertSegmentSurveyFiltersVisible).toHaveBeenCalledWith(FILTERS, WORKSPACE_ID, memberActor);
  });

  // ENG-6870: a caller may only save filters they could evaluate themselves.
  test("answers 422 with the reason for filters that read a survey hidden from the caller", async () => {
    mocks.assertSegmentSurveyFiltersVisible.mockRejectedValue(new InvalidInputError(HIDDEN_FILTERS_MESSAGE));

    const response = await create(createBody());

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe(HIDDEN_FILTERS_MESSAGE);
    expect(mocks.createSegment).not.toHaveBeenCalled();
    expect(mocks.capturePostHogEvent).not.toHaveBeenCalled();
  });

  test.each([
    ["no filters", createBody({ filters: [] })],
    ["filters that aren't a filter tree", createBody({ filters: [{ id: "x" }] })],
    ["a title past the cap", createBody({ title: "a".repeat(SEGMENT_TITLE_MAX_LENGTH + 1) })],
    ["a title with a NUL character", createBody({ title: "seg\u0000ment" })],
    ["a description with a NUL character", createBody({ description: "a\u0000b" })],
    [
      "a description past the cap",
      createBody({ description: "a".repeat(SEGMENT_DESCRIPTION_MAX_LENGTH + 1) }),
    ],
    ["a workspace that isn't an id", createBody({ workspaceId: "workspace-1" })],
    ["an empty survey id", createBody({ surveyId: "" })],
    ["an unknown key", { ...createBody(), id: SEGMENT_ID }],
  ])("answers 400 for %s", async (_label, body) => {
    expect((await create(body)).status).toBe(400);
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });
});
