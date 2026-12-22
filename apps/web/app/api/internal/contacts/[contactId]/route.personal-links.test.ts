import {
  CONTACT_ID,
  ORG_ID,
  SURVEY_ID,
  USER_ID,
  WORKSPACE_ID,
  checkedActions,
  createLink,
  mocks,
} from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { CONTACT_SURVEY_WORKSPACE_MISMATCH_ERROR_CODE } from "@/modules/ee/contacts/lib/personal-link-errors";

const OTHER_WORKSPACE_ID = "clwork2222222222222222222";

describe("POST /api/internal/contacts/{contactId}/personal-links", () => {
  test("mints the link, captures it in PostHog and audits it on the contact with the survey", async () => {
    const response = await createLink({ surveyId: SURVEY_ID, expirationDays: 7 });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ surveyUrl: "https://f.test/c/token" });
    expect(checkedActions()).toEqual([
      ["workspace.write", { type: "workspace", id: WORKSPACE_ID }],
      ["survey.write", { type: "survey", id: SURVEY_ID }],
    ]);
    expect(mocks.getContactSurveyLink).toHaveBeenCalledWith(CONTACT_ID, SURVEY_ID, 7);
    expect(mocks.capturePostHogEvent).toHaveBeenCalledWith(
      USER_ID,
      "personal_link_created",
      { organization_id: ORG_ID, workspace_id: WORKSPACE_ID, survey_id: SURVEY_ID },
      { organizationId: ORG_ID, workspaceId: WORKSPACE_ID }
    );
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "created",
        targetType: "contact",
        targetId: CONTACT_ID,
        organizationId: ORG_ID,
        status: "success",
        newObject: { surveyId: SURVEY_ID },
      })
    );
  });

  test("makes a link that doesn't expire when no expiry is sent", async () => {
    await createLink();
    expect(mocks.getContactSurveyLink).toHaveBeenCalledWith(CONTACT_ID, SURVEY_ID, undefined);
  });

  // ENG-3282: a personal link writes responses into the survey.
  test("mints no link for a survey the caller can't write", async () => {
    mocks.can.mockImplementation((_actor, _action, resource: { type: string }) =>
      Promise.resolve(resource.type !== "survey")
    );

    const response = await createLink();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(mocks.getContactSurveyLink).not.toHaveBeenCalled();
    expect(mocks.capturePostHogEvent).not.toHaveBeenCalled();
  });

  test("authorizes on the survey's workspace and finds the contact in its directory", async () => {
    mocks.getWorkspaceIdFromSurveyId.mockResolvedValue(OTHER_WORKSPACE_ID);

    expect((await createLink()).status).toBe(200);
    expect(checkedActions()[0]).toEqual(["workspace.write", { type: "workspace", id: OTHER_WORKSPACE_ID }]);
    expect(mocks.getContactInWorkspace).toHaveBeenCalledWith(CONTACT_ID, OTHER_WORKSPACE_ID);
  });

  test("answers 422 with the code the dialog translates for a contact outside the survey's directory", async () => {
    mocks.getContactInWorkspace.mockResolvedValue(null);

    const response = await createLink();

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe(CONTACT_SURVEY_WORKSPACE_MISMATCH_ERROR_CODE);
    expect(checkedActions()).toEqual([["workspace.write", { type: "workspace", id: WORKSPACE_ID }]]);
    expect(mocks.getContactSurveyLink).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for a survey that doesn't exist", async () => {
    mocks.getWorkspaceIdFromSurveyId.mockRejectedValue(new ResourceNotFoundError("survey", SURVEY_ID));
    expect((await createLink()).status).toBe(403);
    expect(mocks.getContactSurveyLink).not.toHaveBeenCalled();
  });

  test.each([
    ["not_found", undefined, 403, "You are not authorized to access this resource"],
    [
      "bad_request",
      [{ field: "surveyId", issue: "Survey is not a link survey" }],
      422,
      "Survey is not a link survey",
    ],
    ["bad_request", undefined, 422, "Invalid request"],
    ["internal_server_error", undefined, 422, "Failed to generate personal survey link"],
  ])("answers a %s link failure with %s", async (type, details, status, detail) => {
    mocks.getContactSurveyLink.mockResolvedValue({ ok: false, error: { type, details } });

    const response = await createLink();

    expect(response.status).toBe(status);
    expect((await response.json()).detail).toBe(detail);
    expect(mocks.capturePostHogEvent).not.toHaveBeenCalled();
  });

  test.each([
    ["no survey", {}],
    ["a survey that isn't an id", { surveyId: "survey-1" }],
    ["a fractional number of days", { surveyId: SURVEY_ID, expirationDays: 1.5 }],
    ["zero days", { surveyId: SURVEY_ID, expirationDays: 0 }],
    ["more than a century", { surveyId: SURVEY_ID, expirationDays: 36_501 }],
    ["an unknown key", { surveyId: SURVEY_ID, contactId: CONTACT_ID }],
  ])("answers 400 for %s", async (_label, body) => {
    expect((await createLink(body)).status).toBe(400);
    expect(mocks.getContactSurveyLink).not.toHaveBeenCalled();
  });
});
