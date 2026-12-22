import {
  BASE,
  DIRECTORY_ID,
  FILTERS,
  FILTER_TX,
  IN_WORKSPACE,
  ORG_ID,
  SEGMENT_ID,
  SURVEY_2_ID,
  SURVEY_ID,
  WORKSPACE_ID,
  attach,
  checkedActions,
  copy,
  create,
  createBody,
  mocks,
  operationLimits,
  reset,
  segmentProps,
  serialized,
  storedSegment,
  update,
  visibleWhere,
} from "./__mocks__/route-setup";
import { NextRequest } from "next/server";
import { describe, expect, test } from "vitest";
import { MAX_SEGMENT_SURVEYS } from "@formbricks/types/segment";
import { GET as getAttributeValues } from "@/app/api/internal/contact-attribute-keys/[contactAttributeKeyId]/values/route";
import { GET as listFilterSurveys } from "@/app/api/internal/workspaces/[workspaceId]/segment-filter-surveys/route";
import {
  RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE,
  SegmentRuleRefusedError,
  lockedSegmentRuleChangedMessage,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import { GET } from "./[segmentId]/route";

const KEY_ID = "clkey11111111111111111111";
const attributeValues = (query = IN_WORKSPACE) =>
  getAttributeValues(new NextRequest(`${BASE}/contact-attribute-keys/${KEY_ID}/values${query}`), {
    params: Promise.resolve({ contactAttributeKeyId: KEY_ID }),
  });
const filterSurveys = (query = "") =>
  listFilterSurveys(new NextRequest(`${BASE}/workspaces/${WORKSPACE_ID}/segment-filter-surveys${query}`), {
    params: Promise.resolve({ workspaceId: WORKSPACE_ID }),
  });

describe("POST /api/internal/surveys/{surveyId}/segment/resets", () => {
  test("resets the survey to its private segment, audited as an update of that segment", async () => {
    const response = await reset();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      surveyId: SURVEY_ID,
      segment: serialized({ title: SURVEY_ID, isPrivate: true, filters: [] }),
    });
    expect(mocks.resetSegmentInSurvey).toHaveBeenCalledWith(SURVEY_ID);
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "segment",
        targetId: SEGMENT_ID,
        organizationId: ORG_ID,
        status: "success",
      })
    );
  });
});

describe("the segment editor's reads", () => {
  test("GET attribute values asks read access to the editor's workspace and the licence, without a write budget", async () => {
    const response = await attributeValues();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(["free", "pro"]);
    expect(checkedActions()).toEqual([["workspace.read", { type: "workspace", id: WORKSPACE_ID }]]);
    expect(operationLimits()).toEqual([]);
    expect(mocks.getIsContactsEnabled).toHaveBeenCalledWith(ORG_ID);
    expect(mocks.getDistinctAttributeValues).toHaveBeenCalledWith(KEY_ID, DIRECTORY_ID);
  });

  test("GET segment-filter-surveys lists the surveys the caller can see", async () => {
    const response = await filterSurveys();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      surveys: [{ id: SURVEY_ID, name: "Onboarding", status: "inProgress", restricted: false }],
      otherWorkspaceSurveyIds: [],
    });
    expect(checkedActions()).toEqual([["workspace.read", { type: "workspace", id: WORKSPACE_ID }]]);
    expect(mocks.getSurveyRefsForWorkspace).toHaveBeenCalledWith(WORKSPACE_ID, visibleWhere);
    expect(mocks.getOtherWorkspaceSurveyIds).toHaveBeenCalledWith(WORKSPACE_ID, []);
  });

  test("GET segment-filter-surveys answers which named ids are surveys of another workspace", async () => {
    mocks.getOtherWorkspaceSurveyIds.mockResolvedValue([SURVEY_2_ID]);

    const response = await filterSurveys(`?surveyIds=${SURVEY_ID},${SURVEY_2_ID}`);

    expect((await response.json()).data.otherWorkspaceSurveyIds).toEqual([SURVEY_2_ID]);
    expect(mocks.getOtherWorkspaceSurveyIds).toHaveBeenCalledWith(WORKSPACE_ID, [SURVEY_ID, SURVEY_2_ID]);
  });

  test.each([
    ["an id that isn't one", "?surveyIds=survey-1"],
    [
      "more ids than a filter holds",
      `?surveyIds=${Array.from({ length: MAX_SEGMENT_SURVEYS + 1 }, () => SURVEY_ID).join(",")}`,
    ],
  ])("GET segment-filter-surveys answers 400 for %s", async (_label, query) => {
    expect((await filterSurveys(query)).status).toBe(400);
    expect(mocks.getOtherWorkspaceSurveyIds).not.toHaveBeenCalled();
  });

  test.each([
    ["attribute values", attributeValues, mocks.getDistinctAttributeValues],
    ["segment-filter-surveys", filterSurveys, mocks.getSurveyRefsForWorkspace],
  ])(
    "GET %s answers the uniform 403 to a caller who can't read the workspace",
    async (_label, call, read) => {
      mocks.can.mockResolvedValue(false);

      expect((await call()).status).toBe(403);
      expect(mocks.getIsContactsEnabled).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    }
  );

  test("GET attribute values refuses without advanced targeting", async () => {
    mocks.getIsContactsEnabled.mockResolvedValue(false);

    const response = await attributeValues();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("Advanced targeting is not allowed for this organization");
  });

  test("GET attribute values refuses a workspace with no contact directory, with the reason", async () => {
    mocks.getWorkspaceContactDirectory.mockResolvedValue(null);

    const response = await attributeValues();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("A contact directory needs to be set up for this workspace.");
    expect(mocks.getDistinctAttributeValues).not.toHaveBeenCalled();
  });

  test("GET attribute values answers 400 without the workspace the editor is open in", async () => {
    expect((await attributeValues("")).status).toBe(400);
    expect(mocks.getDistinctAttributeValues).not.toHaveBeenCalled();
  });
});

describe("Restricted surveys in segment filters (ENG-7539)", () => {
  const surveyRule = (surveyIds: string[], hidden: Record<string, number> = {}) => [
    {
      id: "clfilter0000000000000009",
      connector: null,
      resource: {
        id: "clresource00000000000009",
        root: { type: "surveyInteraction" },
        qualifier: { operator: "haveCompleted" },
        value: { surveyScope: "specific", surveyIds, within: { amount: 30, unit: "days" }, ...hidden },
      },
    },
  ];

  test("GET marks a visible Restricted survey rule as unavailable for a new copy", async () => {
    const filters = surveyRule([SURVEY_2_ID]);
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ filters }));
    mocks.assertNoAddedRestrictedSurveyReferences.mockRejectedValue(
      new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE)
    );

    const response = await GET(
      new NextRequest(`${BASE}/segments/${SEGMENT_ID}${IN_WORKSPACE}`),
      segmentProps()
    );

    expect((await response.json()).data).toMatchObject({ canEdit: true, canCopy: false });
    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(filters, [], {
      workspaceIds: [WORKSPACE_ID],
      directoryId: DIRECTORY_ID,
    });
  });

  test("PATCH answers 400 with the reason when the filters add a Restricted survey", async () => {
    mocks.assertNoAddedRestrictedSurveyReferences.mockRejectedValue(
      new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE)
    );

    const response = await update({ filters: surveyRule([SURVEY_2_ID]) });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.detail).toBe(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE);
    expect(body.invalid_params).toEqual([{ name: "filters", reason: RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE }]);
    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(
      surveyRule([SURVEY_2_ID]),
      FILTERS,
      { ownSurveyIds: [], workspaceIds: [WORKSPACE_ID], directoryId: DIRECTORY_ID }
    );
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("PATCH checks the filters as restored, after the edit's own checks (CodeRabbit 4928619113)", async () => {
    const restored = surveyRule([SURVEY_ID, SURVEY_2_ID]);
    mocks.restoreHiddenSegmentSurveyIds.mockResolvedValue(restored);

    await update({ filters: surveyRule([SURVEY_2_ID]) });

    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(
      restored,
      FILTERS,
      expect.anything()
    );
    expect(mocks.restoreHiddenSegmentSurveyIds.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.assertNoAddedRestrictedSurveyReferences.mock.invocationCallOrder[0]
    );
  });

  test("PATCH on a survey's private segment lets it name its own survey", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ isPrivate: true, title: SURVEY_ID }));

    await update({ filters: surveyRule([SURVEY_ID]) });

    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(
      surveyRule([SURVEY_ID]),
      FILTERS,
      { ownSurveyIds: [SURVEY_ID], workspaceIds: [WORKSPACE_ID], directoryId: DIRECTORY_ID }
    );
  });

  test("PATCH that turns a survey's private segment shared drops its own-survey exemption (CodeRabbit 4928619025)", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ isPrivate: true, title: SURVEY_ID }));

    await update({ filters: surveyRule([SURVEY_ID]), isPrivate: false });

    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(
      surveyRule([SURVEY_ID]),
      FILTERS,
      expect.objectContaining({ ownSurveyIds: [] })
    );
  });

  test("PATCH that turns a private segment shared checks its whole stored tree, filters unchanged", async () => {
    const stored = surveyRule([SURVEY_ID]);
    mocks.getSegmentInWorkspace.mockResolvedValue(
      storedSegment({ isPrivate: true, title: SURVEY_ID, filters: stored })
    );
    mocks.assertNoAddedRestrictedSurveyReferences.mockRejectedValue(
      new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE)
    );

    // "Save as new segment" sends the filters back as read, with a title and `isPrivate: false`.
    const response = await update({ title: "Saved", isPrivate: false, filters: stored });

    expect(response.status).toBe(400);
    expect((await response.json()).detail).toBe(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE);
    // Every reference of a shared segment is new: the stored tree, against none, with no own survey.
    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(stored, [], {
      workspaceIds: [WORKSPACE_ID],
      directoryId: DIRECTORY_ID,
    });
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("PATCH that turns a private segment shared is written only while its checked filters are stored", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ isPrivate: true, title: SURVEY_ID }));

    expect((await update({ title: "Saved", isPrivate: false })).status).toBe(200);

    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(FILTERS, [], {
      workspaceIds: [WORKSPACE_ID],
      directoryId: DIRECTORY_ID,
    });
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { title: "Saved", isPrivate: false },
      expect.objectContaining({ expectedFilters: FILTERS })
    );
  });

  test("PATCH changing a private segment's filters lands only while it is still private", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ isPrivate: true, title: SURVEY_ID }));

    expect((await update({ filters: surveyRule([SURVEY_ID]) })).status).toBe(200);

    // Its Restricted check exempted its own survey because it is private: a concurrent "Save as new
    // segment" that shares it must make this write miss (409), not store the reference on a shared segment.
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      expect.anything(),
      expect.objectContaining({ expectedFilters: FILTERS, expectedIsPrivate: true }),
      FILTER_TX
    );
  });

  test("PATCH that leaves the filters alone isn't guarded on privacy", async () => {
    await update({ title: "Renamed" });

    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { title: "Renamed" },
      expect.not.objectContaining({ expectedIsPrivate: expect.anything() })
    );
  });

  test("PATCH that keeps a segment private doesn't check its whole tree", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ isPrivate: true, title: SURVEY_ID }));

    await update({ title: SURVEY_ID, isPrivate: true });

    expect(mocks.assertNoAddedRestrictedSurveyReferences).not.toHaveBeenCalled();
  });

  test("PATCH that leaves the filters alone doesn't run the Restricted check", async () => {
    await update({ title: "Renamed" });

    expect(mocks.assertNoAddedRestrictedSurveyReferences).not.toHaveBeenCalled();
  });

  test("PATCH answers 400 when a locked rule's operator, scope or time window changed", async () => {
    const message = lockedSegmentRuleChangedMessage(["clfilter0000000000000009"]);
    mocks.restoreHiddenSegmentSurveyIds.mockRejectedValue(new SegmentRuleRefusedError(message));

    const response = await update({ filters: surveyRule([], { hiddenSurveyCount: 1 }) });

    expect(response.status).toBe(400);
    expect((await response.json()).detail).toBe(message);
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("POST answers 400 when the filters name a Restricted survey", async () => {
    mocks.assertNoAddedRestrictedSurveyReferences.mockRejectedValue(
      new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE)
    );

    const response = await create(createBody({ filters: surveyRule([SURVEY_2_ID]) }));

    expect(response.status).toBe(400);
    expect((await response.json()).detail).toBe(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE);
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("POST of a shared segment naming a survey id exempts no survey", async () => {
    await create(createBody({ surveyId: SURVEY_ID, filters: surveyRule([SURVEY_ID]) }));

    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(surveyRule([SURVEY_ID]), [], {
      ownSurveyIds: [],
      workspaceIds: [WORKSPACE_ID],
      directoryId: DIRECTORY_ID,
    });
  });

  test("POST of a survey's private segment lets it name its own survey", async () => {
    const response = await create(
      createBody({ isPrivate: true, surveyId: SURVEY_ID, title: SURVEY_ID, filters: surveyRule([SURVEY_ID]) })
    );

    expect(response.status).toBe(201);
    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(surveyRule([SURVEY_ID]), [], {
      ownSurveyIds: [SURVEY_ID],
      workspaceIds: [WORKSPACE_ID],
      directoryId: DIRECTORY_ID,
    });
  });

  test("POST upserting a survey's stored private segment restores the surveys the caller can't see (B7)", async () => {
    const stored = surveyRule([SURVEY_ID, SURVEY_2_ID]);
    mocks.getPrivateSegmentFilters.mockResolvedValue(stored);
    mocks.restoreHiddenSegmentSurveyIds.mockResolvedValue(stored);
    const sent = surveyRule([SURVEY_ID]);

    const response = await create(
      createBody({ isPrivate: true, surveyId: SURVEY_ID, title: SURVEY_ID, filters: sent })
    );

    expect(response.status).toBe(201);
    expect(mocks.restoreHiddenSegmentSurveyIds).toHaveBeenCalledWith(
      sent,
      stored,
      WORKSPACE_ID,
      visibleWhere
    );
    expect(mocks.createSegment).toHaveBeenCalledWith(
      expect.objectContaining({ filters: stored }),
      expect.objectContaining({ expectedFilters: stored })
    );
  });

  test("POST upserting a survey's stored private segment refuses a changed locked rule as PATCH does (B7)", async () => {
    mocks.getPrivateSegmentFilters.mockResolvedValue(surveyRule([SURVEY_2_ID]));
    const message = lockedSegmentRuleChangedMessage(["clfilter0000000000000009"]);
    mocks.restoreHiddenSegmentSurveyIds.mockRejectedValue(new SegmentRuleRefusedError(message));

    const response = await create(
      createBody({ isPrivate: true, surveyId: SURVEY_ID, title: SURVEY_ID, filters: surveyRule([SURVEY_ID]) })
    );

    expect(response.status).toBe(400);
    expect((await response.json()).detail).toBe(message);
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("POST of a new private segment has no stored rule to restore", async () => {
    await create(
      createBody({ isPrivate: true, surveyId: SURVEY_ID, title: SURVEY_ID, filters: surveyRule([SURVEY_ID]) })
    );

    expect(mocks.restoreHiddenSegmentSurveyIds).not.toHaveBeenCalled();
  });

  test("a copy may name no Restricted survey", async () => {
    const stored = surveyRule([SURVEY_2_ID]);
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ filters: stored }));
    mocks.assertNoAddedRestrictedSurveyReferences.mockRejectedValue(
      new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE)
    );

    const response = await copy();

    expect(response.status).toBe(400);
    // Every reference of the copy is new: the source's whole tree is checked against none stored.
    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(stored, [], {
      workspaceIds: [WORKSPACE_ID],
      directoryId: DIRECTORY_ID,
    });
    expect(mocks.cloneSegment).not.toHaveBeenCalled();
  });

  test.each([
    ["POST /segments", () => create(createBody()), 201, false],
    ["PATCH /segments/{id}", () => update({ title: "Renamed" }), 200, false],
    ["POST /segments/{id}/copies", () => copy(), 201, false],
    ["PUT /surveys/{id}/segment", () => attach(), 200, true],
    ["POST /surveys/{id}/segment/resets", () => reset(), 200, true],
  ])(
    "%s answers the segment with the surveys the caller can't see redacted",
    async (_label, call, status, onSurvey) => {
      const redactedFilters = surveyRule([], { hiddenSurveyCount: 1 });
      mocks.redactSegmentsForViewer.mockImplementation((segments: Record<string, unknown>[]) =>
        Promise.resolve(segments.map((segment) => ({ ...segment, filters: redactedFilters })))
      );

      const response = await call();

      expect(response.status).toBe(status);
      const { data } = await response.json();
      expect(onSurvey ? data.segment.filters : data.filters).toEqual(redactedFilters);
      expect(mocks.redactSegmentsForViewer).toHaveBeenCalledWith(expect.any(Array), {
        workspaceId: WORKSPACE_ID,
        visibleSurveyWhere: visibleWhere,
      });
    }
  );

  test("the survey picker flags Restricted surveys", async () => {
    mocks.getSurveyRefsForWorkspace.mockResolvedValue([
      { id: SURVEY_ID, name: "Onboarding", status: "inProgress", visibility: "workspace" },
      { id: SURVEY_2_ID, name: "Payroll", status: "inProgress", visibility: "restricted" },
    ]);

    const response = await filterSurveys();

    expect((await response.json()).data.surveys).toEqual([
      { id: SURVEY_ID, name: "Onboarding", status: "inProgress", restricted: false },
      { id: SURVEY_2_ID, name: "Payroll", status: "inProgress", restricted: true },
    ]);
  });
});
