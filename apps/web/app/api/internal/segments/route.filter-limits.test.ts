import {
  BASE,
  COPY_ID,
  DIRECTORY_ID,
  EDITED_FILTERS,
  FILTERS,
  HIDDEN_FILTERS_MESSAGE,
  IN_WORKSPACE,
  ORG_ID,
  OTHER_WORKSPACE_ID,
  SEGMENT_ID,
  SURVEY_2_ID,
  SURVEY_ID,
  WORKSPACE_ID,
  attach,
  checkedActions,
  copy,
  create,
  createBody,
  memberActor,
  mocks,
  remove,
  segmentProps,
  serialized,
  storedSegment,
  update,
  visibleWhere,
} from "./__mocks__/route-setup";
import { NextRequest } from "next/server";
import { describe, expect, test } from "vitest";
import { InvalidInputError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { MAX_SEGMENT_SURVEYS } from "@formbricks/types/segment";
import {
  SegmentRuleRefusedError,
  SegmentSurveysChangedError,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import { GET } from "./[segmentId]/route";
import {
  SEGMENT_FILTER_NUMBER_MAX,
  SEGMENT_RELATIVE_DATE_AMOUNT_MAX,
  SEGMENT_TITLE_MAX_LENGTH,
} from "./schemas";

describe("PATCH /api/internal/segments/{segmentId}", () => {
  // ENG-6870: an edit only answers for the surveys it adds.
  test("checks only what an edit adds, nested segments included", async () => {
    mocks.assertAddedSegmentSurveyFiltersVisible.mockRejectedValue(
      new InvalidInputError(HIDDEN_FILTERS_MESSAGE)
    );

    const response = await update({ filters: EDITED_FILTERS });

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe(HIDDEN_FILTERS_MESSAGE);
    expect(mocks.assertAddedSegmentSurveyFiltersVisible).toHaveBeenCalledWith(
      EDITED_FILTERS,
      FILTERS,
      WORKSPACE_ID,
      memberActor,
      SEGMENT_ID
    );
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  // ENG-6870: connecting a survey to an existing segment targets it with the stored tree.
  test("checks the whole stored tree when it connects a new survey, and not for one already connected", async () => {
    mocks.assertSegmentSurveyFiltersVisible.mockRejectedValueOnce(
      new InvalidInputError(HIDDEN_FILTERS_MESSAGE)
    );

    expect((await update({ surveys: [SURVEY_ID, SURVEY_2_ID] })).status).toBe(422);
    expect(mocks.assertSegmentSurveyFiltersVisible).toHaveBeenCalledWith(
      FILTERS,
      WORKSPACE_ID,
      memberActor,
      SEGMENT_ID
    );
    expect(mocks.updateSegment).not.toHaveBeenCalled();

    mocks.assertSegmentSurveyFiltersVisible.mockClear();
    expect((await update({ surveys: [SURVEY_ID] })).status).toBe(200);
    expect(mocks.assertSegmentSurveyFiltersVisible).not.toHaveBeenCalled();
    // Re-sending a stored survey still ties the write to the filters read: the survey may have been
    // disconnected, and the filters changed, since.
    expect(mocks.updateSegment).toHaveBeenLastCalledWith(
      SEGMENT_ID,
      { surveys: [SURVEY_ID] },
      { connectedSurveyIds: [SURVEY_ID], expectedFilters: FILTERS }
    );
  });

  test("ties a write that connects a survey to the stored filters it checked (ENG-7269)", async () => {
    expect((await update({ surveys: [SURVEY_ID, SURVEY_2_ID] })).status).toBe(200);
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { surveys: [SURVEY_ID, SURVEY_2_ID] },
      { connectedSurveyIds: [SURVEY_ID, SURVEY_2_ID], expectedFilters: FILTERS }
    );
  });

  test.each([
    ["no filters", { filters: [] }],
    ["more surveys than a segment may have", { surveys: Array(MAX_SEGMENT_SURVEYS + 1).fill(SURVEY_ID) }],
    ["a survey that isn't an id", { surveys: ["survey-1"] }],
    ["a title past the cap", { title: "a".repeat(SEGMENT_TITLE_MAX_LENGTH + 1) }],
    ["a title with a NUL character", { title: "Re\u0000named" }],
    ["a description with a NUL character", { description: "a\u0000b" }],
    ["an unknown key", { title: "Renamed", workspaceId: WORKSPACE_ID }],
  ])("answers 400 for %s", async (_label, body) => {
    expect((await update(body)).status).toBe(400);
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });
});

describe("segment filter input limits", () => {
  const text = (length: number) => "a".repeat(length);
  /** One leaf, nested a level down so the walk's recursion is what reaches it. */
  const nested = (resource: Record<string, unknown>) => [
    {
      id: "clgroup00000000000000001",
      connector: null,
      resource: [{ id: "clfilter0000000000000002", connector: null, resource }],
    },
  ];
  const leaf = (overrides: Record<string, unknown>) => nested({ ...FILTERS[0].resource, ...overrides });
  const LEAF_PATH = "filters.0.resource.0.resource";

  const writes = [
    ["create", 201, (filters: unknown) => create(createBody({ filters }))],
    ["update", 200, (filters: unknown) => update({ filters })],
  ] as const;

  const invalidParams = async (response: Response) =>
    ((await response.json()) as { invalid_params?: { name: string }[] }).invalid_params?.map(
      ({ name }) => name
    );

  describe.each(writes)("%s", (_label, ok, write) => {
    test.each([
      ["value", 5000, 5001, (n: number) => leaf({ value: text(n) })],
      [
        "value.1",
        5000,
        5001,
        (n: number) => leaf({ qualifier: { operator: "isBetween" }, value: ["2026-01-01", text(n)] }),
      ],
      [
        "root.contactAttributeKey",
        255,
        256,
        (n: number) => leaf({ root: { type: "attribute", contactAttributeKey: text(n) } }),
      ],
      [
        "root.personIdentifier",
        255,
        256,
        (n: number) => leaf({ root: { type: "person", personIdentifier: text(n) } }),
      ],
      ["root.deviceType", 255, 256, (n: number) => leaf({ root: { type: "device", deviceType: text(n) } })],
      [
        "value",
        SEGMENT_FILTER_NUMBER_MAX,
        SEGMENT_FILTER_NUMBER_MAX * 10,
        (n: number) => leaf({ qualifier: { operator: "greaterThan" }, value: n }),
      ],
      [
        "value",
        -SEGMENT_FILTER_NUMBER_MAX,
        -SEGMENT_FILTER_NUMBER_MAX * 10,
        (n: number) => leaf({ qualifier: { operator: "lessThan" }, value: n }),
      ],
      [
        "value.amount",
        SEGMENT_RELATIVE_DATE_AMOUNT_MAX,
        SEGMENT_RELATIVE_DATE_AMOUNT_MAX + 1,
        (n: number) => leaf({ qualifier: { operator: "isOlderThan" }, value: { amount: n, unit: "days" } }),
      ],
      [
        "value.amount",
        1,
        1.5,
        (n: number) => leaf({ qualifier: { operator: "isNewerThan" }, value: { amount: n, unit: "days" } }),
      ],
    ])("takes %s at %d and answers 400 naming it at %d", async (field, accepted, refused, build) => {
      expect((await write(build(accepted))).status).toBe(ok);

      const response = await write(build(refused));
      expect(response.status).toBe(400);
      expect(await invalidParams(response)).toEqual([`${LEAF_PATH}.${field}`]);
    });

    test("answers 400 naming a segment filter whose segment isn't an id", async () => {
      const response = await write(
        leaf({
          root: { type: "segment", segmentId: "not an id" },
          qualifier: { operator: "userIsIn" },
          value: "x",
        })
      );
      expect(response.status).toBe(400);
      expect(await invalidParams(response)).toEqual([`${LEAF_PATH}.root.segmentId`]);
    });
  });
});

describe("GET /api/internal/segments/{segmentId} (ENG-7539)", () => {
  const read = (query = IN_WORKSPACE) =>
    GET(new NextRequest(`${BASE}/segments/${SEGMENT_ID}${query}`), segmentProps());

  test("blocks editing when a connected survey is hidden, without naming it", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ surveys: [SURVEY_ID, SURVEY_2_ID] }));
    // SURVEY_2_ID is a Restricted survey of the caller's workspace they may not see.
    mocks.getVisibleFilterSurveyIds.mockResolvedValue(new Set([SURVEY_ID]));
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValue(new Set([SURVEY_ID]));

    const response = await read();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(
      serialized({ surveys: [SURVEY_ID], canEdit: false, canCopy: true })
    );
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(
      WORKSPACE_ID,
      [SURVEY_ID, SURVEY_2_ID],
      expect.objectContaining({ OR: expect.arrayContaining([{ ownerId: memberActor.userId }]) })
    );
    expect(mocks.getVisibleFilterSurveyIds).toHaveBeenCalledWith([SURVEY_ID, SURVEY_2_ID], {
      workspaceIds: [WORKSPACE_ID],
      directoryId: null,
      visibleSurveyWhere: visibleWhere,
    });
  });

  test("marks a visible Restricted survey rule as unavailable for a new copy", async () => {
    mocks.assertNoAddedRestrictedSurveyReferences.mockRejectedValue(
      new SegmentRuleRefusedError("Restricted surveys can't be used in segments.")
    );

    const response = await read();

    expect((await response.json()).data).toMatchObject({ canEdit: true, canCopy: false });
  });

  test("keeps a workspace reader read-only even when every connected survey is visible", async () => {
    mocks.can.mockImplementation((_actor, action) => Promise.resolve(action === "workspace.read"));

    const response = await read();

    expect((await response.json()).data).toEqual(serialized({ canEdit: false, canCopy: false }));
  });

  test("allows a writer when the only omitted survey belongs to a linked workspace", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ surveys: [SURVEY_ID, SURVEY_2_ID] }));
    mocks.getVisibleFilterSurveyIds.mockResolvedValue(new Set([SURVEY_ID]));
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValue(new Set([SURVEY_ID]));
    mocks.getOtherWorkspaceSurveyIds.mockResolvedValue([SURVEY_2_ID]);

    const response = await read();

    expect((await response.json()).data).toEqual(
      serialized({ surveys: [SURVEY_ID], canEdit: true, canCopy: true })
    );
  });

  test("answers the segment as the edit modal opens it, read now and redacted for the caller", async () => {
    const lockedRule = [{ ...FILTERS[0], resource: { ...FILTERS[0].resource, value: "locked" } }];
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ title: "Renamed since the page loaded" }));
    mocks.redactSegmentsForViewer.mockImplementation((segments: Record<string, unknown>[]) =>
      Promise.resolve(segments.map((segment) => ({ ...segment, filters: lockedRule })))
    );

    const response = await read();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(
      serialized({
        title: "Renamed since the page loaded",
        filters: lockedRule,
        canEdit: true,
        canCopy: true,
      })
    );
    expect(mocks.getSegmentInWorkspace).toHaveBeenCalledWith(SEGMENT_ID, WORKSPACE_ID);
    expect(mocks.redactSegmentsForViewer).toHaveBeenCalledWith(expect.any(Array), {
      workspaceId: WORKSPACE_ID,
      visibleSurveyWhere: visibleWhere,
    });
    expect(checkedActions()).toContainEqual(["workspace.read", { type: "workspace", id: WORKSPACE_ID }]);
  });

  test("answers the uniform 403 for a private segment of a survey the caller can't see (ENG-7556)", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ isPrivate: true }));
    mocks.isPrivateSegmentOfHiddenSurvey.mockResolvedValue(true);

    const response = await read();

    expect(response.status).toBe(403);
    expect(mocks.redactSegmentsForViewer).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for a segment the workspace can't use", async () => {
    mocks.getSegmentInWorkspace.mockRejectedValue(new ResourceNotFoundError("segment", SEGMENT_ID));

    expect((await read()).status).toBe(403);
  });

  test("answers 400 without the workspace it is read from", async () => {
    expect((await read("")).status).toBe(400);
  });
});

describe("DELETE /api/internal/segments/{segmentId}", () => {
  test("deletes the segment and audits it with the segment as it was", async () => {
    const response = await remove();

    expect(response.status).toBe(204);
    expect(mocks.deleteSegment).toHaveBeenCalledWith(SEGMENT_ID);
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "deleted",
        targetType: "segment",
        targetId: SEGMENT_ID,
        organizationId: ORG_ID,
        status: "success",
        oldObject: storedSegment(),
      })
    );
  });

  test("answers 409 with the reason for a segment a survey still uses", async () => {
    mocks.deleteSegment.mockRejectedValue(
      new OperationNotAllowedError("Cannot delete a segment that is associated with a survey")
    );

    const response = await remove();

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe("Cannot delete a segment that is associated with a survey");
  });
});

describe("POST /api/internal/segments/{segmentId}/copies", () => {
  test("refuses copying a tree that nests a private segment with 422 (ENG-7269)", async () => {
    mocks.assertNoAddedPrivateSegmentReferences.mockRejectedValueOnce(
      new InvalidInputError("A segment filter can't use a survey's own targeting segment")
    );

    const response = await copy();

    expect(response.status).toBe(422);
    expect(mocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(
      storedSegment().filters,
      [],
      WORKSPACE_ID,
      DIRECTORY_ID
    );
    expect(mocks.cloneSegment).not.toHaveBeenCalled();
  });

  test("copies the segment onto the survey, audited on the segment copied with the copy", async () => {
    const response = await copy();

    expect(response.status).toBe(201);
    expect((await response.json()).data).toEqual(
      serialized({ id: COPY_ID, title: "Copy of Power users (1)" })
    );
    expect(mocks.cloneSegment).toHaveBeenCalledWith(SEGMENT_ID, SURVEY_ID, WORKSPACE_ID);
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "created",
        targetType: "segment",
        targetId: SEGMENT_ID,
        organizationId: ORG_ID,
        status: "success",
        newObject: storedSegment({ id: COPY_ID, title: "Copy of Power users (1)" }),
      })
    );
  });

  test("answers 400 for an unknown key", async () => {
    expect((await copy({ surveyId: SURVEY_ID, title: "x" })).status).toBe(400);
  });
});

describe("PUT /api/internal/surveys/{surveyId}/segment", () => {
  test("attaches the segment and answers it, audited as an update of the survey", async () => {
    const survey = { id: SURVEY_ID, segment: storedSegment() };
    mocks.loadNewSegmentInSurvey.mockResolvedValue(survey);

    const response = await attach();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ surveyId: SURVEY_ID, segment: serialized() });
    expect(mocks.loadNewSegmentInSurvey).toHaveBeenCalledWith(SURVEY_ID, SEGMENT_ID, memberActor);
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "survey",
        targetId: SURVEY_ID,
        organizationId: ORG_ID,
        status: "success",
        newObject: survey,
      })
    );
  });

  test("answers the uniform 403 for a segment that is gone", async () => {
    mocks.getSegmentInWorkspace.mockRejectedValue(new ResourceNotFoundError("segment", SEGMENT_ID));
    expect((await attach()).status).toBe(403);
    expect(mocks.loadNewSegmentInSurvey).not.toHaveBeenCalled();
  });

  test("answers 400 for a segment that isn't an id", async () => {
    expect((await attach({ segmentId: "segment-1" })).status).toBe(400);
  });
  // ENG-7798: the write re-checks the filters under its locks; a refusal there answers as the pre-check does.
  test("answers 422 when the filters, re-checked under the write's locks, read a survey the caller can't see", async () => {
    mocks.loadNewSegmentInSurvey.mockRejectedValue(
      new InvalidInputError("Segment filters reference a survey you don't have access to")
    );
    expect((await attach()).status).toBe(422);
  });

  test("answers 409 when the segment kept changing under the attach", async () => {
    mocks.loadNewSegmentInSurvey.mockRejectedValue(new SegmentSurveysChangedError());
    const response = await attach();
    expect(response.status).toBe(409);
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ status: "failure" }));
  });
});

describe("attaching or copying a segment onto a survey", () => {
  test.each([
    ["PUT /surveys/{id}/segment", () => attach()],
    ["POST /segments/{id}/copies", () => copy()],
  ])(
    "%s answers a segment the survey's workspace can't use with the uniform 403, after authorizing the survey",
    async (_label, call) => {
      mocks.getSegmentInWorkspace.mockRejectedValue(new ResourceNotFoundError("segment", SEGMENT_ID));

      const response = await call();

      expect(response.status).toBe(403);
      expect((await response.json()).detail).toBe("You are not authorized to access this resource");
      expect(mocks.can).toHaveBeenCalled();
      expect(mocks.getSegmentInWorkspace).toHaveBeenCalledWith(SEGMENT_ID, WORKSPACE_ID);
    }
  );

  test("checks a shared segment made in another workspace against the survey's workspace", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ workspaceId: OTHER_WORKSPACE_ID }));

    expect((await attach()).status).toBe(200);
    expect(mocks.assertSegmentSurveyFiltersVisible).toHaveBeenCalledWith(
      FILTERS,
      WORKSPACE_ID,
      memberActor,
      SEGMENT_ID,
      undefined
    );
  });

  // ENG-6870: the survey's responses would show who the segment's filters match.
  test.each([
    ["PUT /surveys/{id}/segment", () => attach()],
    ["POST /segments/{id}/copies", () => copy()],
  ])("%s refuses a segment whose filters read a survey hidden from the caller", async (_label, call) => {
    mocks.assertSegmentSurveyFiltersVisible.mockRejectedValue(new InvalidInputError(HIDDEN_FILTERS_MESSAGE));

    const response = await call();

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe(HIDDEN_FILTERS_MESSAGE);
    expect(mocks.assertSegmentSurveyFiltersVisible).toHaveBeenCalledWith(
      FILTERS,
      WORKSPACE_ID,
      memberActor,
      SEGMENT_ID,
      undefined
    );
    expect(mocks.loadNewSegmentInSurvey).not.toHaveBeenCalled();
    expect(mocks.cloneSegment).not.toHaveBeenCalled();
  });

  // ENG-7556: a private segment is its survey's targeting; attaching or copying it hands its filters over.
  test.each([
    ["PUT /surveys/{id}/segment", () => attach()],
    ["POST /segments/{id}/copies", () => copy()],
  ])(
    "%s answers another survey's private segment with the uniform 403 when that survey is hidden",
    async (_label, call) => {
      const privateSegment = storedSegment({ title: SURVEY_2_ID, isPrivate: true });
      mocks.getSegmentInWorkspace.mockResolvedValue(privateSegment);
      mocks.isPrivateSegmentOfHiddenSurvey.mockResolvedValue(true);

      const response = await call();

      expect(response.status).toBe(403);
      expect((await response.json()).detail).toBe("You are not authorized to access this resource");
      expect(mocks.isPrivateSegmentOfHiddenSurvey).toHaveBeenCalledWith(
        privateSegment,
        memberActor,
        undefined
      );
      expect(mocks.loadNewSegmentInSurvey).not.toHaveBeenCalled();
      expect(mocks.cloneSegment).not.toHaveBeenCalled();
    }
  );
});
