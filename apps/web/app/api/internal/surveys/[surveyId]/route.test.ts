import {
  ACTOR_CONTEXT,
  ORG_ID,
  ROUTES,
  USER_ID,
  mocks,
  problem,
  save,
  send,
  storedSurvey,
} from "./__mocks__/route-setup";
import { mockSurvey } from "@/app/api/(internal)/pipeline/lib/__mocks__/survey-follow-up.mock";
import {
  SAVED_SURVEY_ID as SURVEY_ID,
  SAVED_SURVEY_WORKSPACE_ID as WORKSPACE_ID,
  buildSavedSurvey,
} from "@/modules/survey/editor/lib/__mocks__/saved-survey.mock";
import { beforeEach, describe, expect, test } from "vitest";
import {
  OperationNotAllowedError,
  ResourceNotFoundError,
  TooManyRequestsError,
} from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { buildSurveySavePayload } from "@/modules/survey/editor/lib/survey-save-payload";
import { PUT as PUT_DRAFT } from "./draft/route";

const saveDraft = (body: unknown, options?: Parameters<typeof send>[3]) =>
  send(PUT_DRAFT, ROUTES[1][2], body, options);

const checkedActions = () => mocks.can.mock.calls.map(([, action, resource]) => [action, resource]);

const operationLimits = () =>
  mocks.applyRateLimit.mock.calls
    .filter(([config]) => config.namespace !== rateLimitConfigs.api.internal.namespace)
    .map(([config, identifier]) => [config.namespace, identifier]);

const events = () => mocks.capturePostHogEvent.mock.calls.map(([, event]) => event);

describe("PUT /api/internal/surveys/{surveyId}", () => {
  test("saves the survey for an editor, in the action's order of checks, audited and revalidated", async () => {
    const survey = buildSavedSurvey({ status: "inProgress" });
    const response = await save(survey);

    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data).toMatchObject({ id: SURVEY_ID, name: survey.name, isSecondPublish: false });
    expect(checkedActions()[0]).toEqual(["survey.write", { type: "survey", id: SURVEY_ID }]);
    expect(operationLimits()).toEqual([[rateLimitConfigs.actions.stateMutation.namespace, WORKSPACE_ID]]);
    expect(mocks.updateSurvey).toHaveBeenCalledWith(expect.objectContaining({ id: SURVEY_ID }), {
      actor: { type: "user", id: USER_ID },
      customCssPrincipal: USER_ID,
      targetingActor: ACTOR_CONTEXT,
      keepsSurveyLinkSettings: true,
    });
    expect(mocks.resolveSurveyActorContext).toHaveBeenCalledWith({ type: "user", id: USER_ID }, ORG_ID);
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "survey",
        status: "success",
        organizationId: ORG_ID,
        targetId: SURVEY_ID,
        oldObject: expect.objectContaining({ id: SURVEY_ID, status: "inProgress" }),
        newObject: expect.objectContaining({ id: SURVEY_ID, name: survey.name }),
      })
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/workspaces/${WORKSPACE_ID}/surveys/${SURVEY_ID}`);
  });

  // ENG-2586: the request schema leaves the CTA URL format to `updateSurvey`, which reads the stored
  // survey and keeps a URL it already holds. The scheme gate still refuses here, before any write.
  describe("a CTA button URL", () => {
    const withCta = (buttonUrl: string) => {
      const survey = buildSavedSurvey({ status: "inProgress" });
      return {
        ...survey,
        blocks: [
          ...survey.blocks,
          {
            id: "clctablock0000000000000001",
            name: "CTA",
            elements: [
              {
                id: "cta_link",
                type: "cta",
                headline: { default: "Find out more" },
                required: false,
                buttonExternal: true,
                buttonUrl,
                ctaButtonLabel: { default: "Open" },
              },
            ],
          },
        ],
      };
    };

    test("hands a URL that fails today's format check to updateSurvey, which knows the stored survey", async () => {
      expect((await save(withCta("mailto:support"))).status).toBe(200);
      expect(mocks.updateSurvey).toHaveBeenCalled();
    });

    test("refuses an unsafe scheme before the write", async () => {
      expect((await save(withCta("javascript:alert(1)"))).status).toBe(400);
      expect(mocks.updateSurvey).not.toHaveBeenCalled();
    });
  });

  test("revives every date the survey carries before ZSurvey and the write read it", async () => {
    const survey = buildSavedSurvey({ status: "inProgress" });

    expect((await save(survey)).status).toBe(200);

    const written = mocks.updateSurvey.mock.calls[0][0] as TSurvey;
    expect(written.createdAt).toEqual(survey.createdAt);
    expect(written.publishOn).toEqual(survey.publishOn);
    expect(written.closeOn).toEqual(survey.closeOn);
    expect(written.languages[0].language.createdAt).toEqual(survey.languages[0].language.createdAt);
    expect(written.triggers[0].actionClass.updatedAt).toBeInstanceOf(Date);
    expect(written.segment?.createdAt).toEqual(survey.segment?.createdAt);
    expect(written.followUps[0].createdAt).toEqual(survey.followUps[0].createdAt);
  });

  test("hands the option texts the editor unlocked to the write, apart from the survey (ADR 0069)", async () => {
    const unlockedOptionTexts = [{ elementId: "q1", list: "choices", optionId: "c1", language: "de" }];

    expect((await save({ ...buildSavedSurvey({ status: "inProgress" }), unlockedOptionTexts })).status).toBe(
      200
    );

    const [written, options] = mocks.updateSurvey.mock.calls[0];
    expect(written).not.toHaveProperty("unlockedOptionTexts");
    expect(options).toMatchObject({ unlockedOptionTexts });
  });

  test("refuses an unlock that names a list options cannot be in", async () => {
    const unlockedOptionTexts = [{ elementId: "q1", list: "headline", optionId: "c1", language: "de" }];

    const response = await save({ ...buildSavedSurvey({ status: "inProgress" }), unlockedOptionTexts });

    expect(response.status).toBe(400);
    expect(mocks.updateSurvey).not.toHaveBeenCalled();
  });

  test("refuses a date that is not one, as the action's schema did", async () => {
    const response = await save({ ...JSON.parse(JSON.stringify(buildSavedSurvey())), publishOn: "soon" });

    expect(response.status).toBe(400);
    expect(mocks.updateSurvey).not.toHaveBeenCalled();
  });

  test("validates the survey in full, as the action did", async () => {
    const response = await save({ ...buildSavedSurvey(), blocks: [] });

    expect(response.status).toBe(400);
    expect(mocks.updateSurvey).not.toHaveBeenCalled();
  });

  test("saves editor changes to a survey with legacy questions and no blocks", async () => {
    const survey = storedSurvey({ blocks: [], questions: mockSurvey.questions });
    mocks.getSurvey.mockResolvedValue(survey);

    const response = await save(buildSurveySavePayload({ ...survey, name: "Renamed survey" }));

    expect(response.status).toBe(200);
    expect(mocks.updateSurvey.mock.calls[0][0]).toMatchObject({
      name: "Renamed survey",
      blocks: [],
      questions: survey.questions,
    });
  });

  describe("PostHog", () => {
    test("a draft published sends survey_published and survey_updated", async () => {
      mocks.getSurvey.mockResolvedValue(storedSurvey({ status: "draft" }));

      await save(buildSavedSurvey({ status: "inProgress" }));

      expect(events()).toEqual(["survey_published", "survey_updated"]);
      expect(mocks.capturePostHogEvent).toHaveBeenCalledWith(
        USER_ID,
        "survey_published",
        {
          survey_id: SURVEY_ID,
          survey_type: "link",
          question_count: 1,
          organization_id: ORG_ID,
          workspace_id: WORKSPACE_ID,
          has_targeting: false,
          language_count: 1,
        },
        { organizationId: ORG_ID, workspaceId: WORKSPACE_ID }
      );
    });

    test("a live survey saved sends survey_updated only, and a draft saved sends nothing", async () => {
      await save(buildSavedSurvey({ status: "inProgress" }));
      expect(events()).toEqual(["survey_updated"]);

      mocks.capturePostHogEvent.mockClear();
      mocks.getSurvey.mockResolvedValue(storedSurvey({ status: "draft" }));
      await save(buildSavedSurvey({ status: "draft" }));
      expect(events()).toEqual([]);
    });

    test("sends nothing without a PostHog key", async () => {
      mocks.constants.POSTHOG_KEY = undefined;
      mocks.getSurvey.mockResolvedValue(storedSurvey({ status: "draft" }));

      await save(buildSavedSurvey({ status: "inProgress" }));

      expect(events()).toEqual([]);
    });

    test("sends the edit events for what the save added, against the stored survey", async () => {
      mocks.getSurvey.mockResolvedValue(storedSurvey({ followUps: [] }));

      await save(
        buildSavedSurvey({ status: "inProgress", hiddenFields: { enabled: true, fieldIds: ["ref"] } })
      );

      expect(events()).toEqual(["hidden_field_added", "follow_up_added", "survey_updated"]);
    });
  });

  describe("isSecondPublish", () => {
    beforeEach(() => {
      mocks.constants.IS_FORMBRICKS_SURVEYS_CONFIGURED = true;
      mocks.getSurvey.mockResolvedValue(storedSurvey({ status: "draft" }));
    });

    test("is true when this publish is the user's second, counted over their own surveys", async () => {
      const { data } = await (await save(buildSavedSurvey({ status: "inProgress" }))).json();

      expect(data.isSecondPublish).toBe(true);
      expect(mocks.getSurveyCount).toHaveBeenCalledWith(
        WORKSPACE_ID,
        { status: ["inProgress", "paused", "completed"], createdBy: { userId: USER_ID, value: ["you"] } },
        ACTOR_CONTEXT
      );
    });

    test("is false on any other publish", async () => {
      mocks.getSurveyCount.mockResolvedValue(3);

      const { data } = await (await save(buildSavedSurvey({ status: "inProgress" }))).json();

      expect(data.isSecondPublish).toBe(false);
    });

    test("costs no count when the save is not a publish, or the in-app surveys are not configured", async () => {
      mocks.getSurvey.mockResolvedValue(storedSurvey({ status: "paused" }));
      expect(
        (await (await save(buildSavedSurvey({ status: "inProgress" }))).json()).data.isSecondPublish
      ).toBe(false);

      mocks.constants.IS_FORMBRICKS_SURVEYS_CONFIGURED = false;
      mocks.getSurvey.mockResolvedValue(storedSurvey({ status: "draft" }));
      expect(
        (await (await save(buildSavedSurvey({ status: "inProgress" }))).json()).data.isSecondPublish
      ).toBe(false);

      expect(mocks.getSurveyCount).not.toHaveBeenCalled();
    });
  });
});

describe("PUT /api/internal/surveys/{surveyId}/draft", () => {
  test("saves the draft without full validation, audited, and without revalidating the editor", async () => {
    // A draft may be incomplete: no blocks yet is fine until it is published.
    const response = await saveDraft({ ...buildSavedSurvey(), blocks: [] });

    expect(response.status).toBe(200);
    expect(mocks.updateSurveyDraft).toHaveBeenCalledWith(expect.objectContaining({ id: SURVEY_ID }), {
      actor: { type: "user", id: USER_ID },
      customCssPrincipal: USER_ID,
      targetingActor: ACTOR_CONTEXT,
      keepsSurveyLinkSettings: true,
    });
    expect(mocks.updateSurvey).not.toHaveBeenCalled();
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "survey",
        status: "success",
        targetId: SURVEY_ID,
      })
    );
    // In Next 16 a revalidation re-renders the page the request came from: every 10 s, from the autosave.
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(events()).toEqual([]);
  });

  test("revives the draft's dates, which the write's scheduling compares", async () => {
    const survey = buildSavedSurvey();

    await saveDraft(survey);

    const written = mocks.updateSurveyDraft.mock.calls[0][0] as TSurvey;
    expect(written.closeOn).toEqual(survey.closeOn);
    expect(written.segment?.updatedAt).toEqual(survey.segment?.updatedAt);
  });

  test("refuses a survey that is not a draft", async () => {
    const response = await saveDraft(buildSavedSurvey({ status: "inProgress" }));

    expect(response.status).toBe(400);
    expect(mocks.updateSurveyDraft).not.toHaveBeenCalled();
  });

  test("sends the edit events, but not the publish events", async () => {
    mocks.getSurvey.mockResolvedValue(storedSurvey({ followUps: [] }));

    await saveDraft(buildSavedSurvey());

    expect(events()).toEqual(["follow_up_added"]);
  });
});

describe.each(ROUTES)("%s refusals", (_name, route, url) => {
  const sendSurvey = (body: unknown, options?: Parameters<typeof send>[3]) => send(route, url, body, options);
  const survey = () => buildSavedSurvey({ status: url.endsWith("/draft") ? "draft" : "inProgress" });
  const write = url.endsWith("/draft") ? mocks.updateSurveyDraft : mocks.updateSurvey;

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);

    expect((await sendSurvey(survey())).status).toBe(401);
    expect(write).not.toHaveBeenCalled();
  });

  test("refuses a cross-site request", async () => {
    const response = await sendSurvey(survey(), { headers: { "sec-fetch-site": "cross-site" } });

    expect(response.status).toBe(403);
    expect(write).not.toHaveBeenCalled();
  });

  test("answers a survey the user can't edit and one that does not exist with the same 403", async () => {
    mocks.can.mockResolvedValue(false);
    const denied = await sendSurvey(survey());
    mocks.getOrganizationIdFromSurveyId.mockRejectedValue(new ResourceNotFoundError("Survey", SURVEY_ID));
    mocks.can.mockResolvedValue(true);
    const missing = await sendSurvey(survey());

    expect(denied.status).toBe(403);
    expect(missing.status).toBe(403);
    const { requestId: _a, ...deniedBody } = await problem(denied);
    const { requestId: _b, ...missingBody } = await problem(missing);
    expect(deniedBody).toEqual(missingBody);
    expect(write).not.toHaveBeenCalled();
  });

  test("refuses a body that names another survey than the path, before anything is checked", async () => {
    const response = await sendSurvey({ ...survey(), id: "clother111111111111111111" });

    expect(response.status).toBe(400);
    expect(mocks.can).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  test("answers a spent workspace budget with the limiter's 429", async () => {
    mocks.applyRateLimit.mockImplementation((config: { namespace: string }) => {
      if (config.namespace === rateLimitConfigs.actions.stateMutation.namespace) {
        return Promise.reject(
          new TooManyRequestsError("Maximum number of requests reached. Please try again later.", 30)
        );
      }
      return Promise.resolve();
    });

    const response = await sendSurvey(survey());

    expect(response.status).toBe(429);
    expect((await problem(response)).detail).toBe(
      "Maximum number of requests reached. Please try again later."
    );
    expect(write).not.toHaveBeenCalled();
  });

  test("refuses spam protection the organization doesn't have, with the action's message", async () => {
    mocks.checkSpamProtectionPermission.mockRejectedValue(
      new OperationNotAllowedError("Spam protection is not enabled for this organization")
    );

    const response = await sendSurvey({ ...survey(), recaptcha: { enabled: true, threshold: 0.5 } });

    expect(mocks.checkSpamProtectionPermission).toHaveBeenCalledWith(ORG_ID);
    expect(response.status).toBe(403);
    expect((await problem(response)).detail).toBe("Spam protection is not enabled for this organization");
    expect(write).not.toHaveBeenCalled();
  });

  test("checks spam protection only for a survey that turns it on", async () => {
    await sendSurvey(survey());

    expect(mocks.checkSpamProtectionPermission).not.toHaveBeenCalled();
  });

  test("refuses a new follow-up without the follow-ups entitlement, and keeps an existing one", async () => {
    mocks.getSurveyFollowUpsPermission.mockResolvedValue(false);

    mocks.getSurvey.mockResolvedValue(storedSurvey({ followUps: [] }));
    const added = await sendSurvey(survey());
    expect(added.status).toBe(403);
    expect((await problem(added)).detail).toBe("Survey follow ups are not enabled for this organization");

    mocks.getSurvey.mockResolvedValue(storedSurvey());
    expect((await sendSurvey(survey())).status).toBe(200);
    expect(write).toHaveBeenCalledTimes(1);
  });

  test("answers an organization without billing with the uniform 403", async () => {
    mocks.getOrganizationBilling.mockRejectedValue(new ResourceNotFoundError("Organization", ORG_ID));

    const response = await sendSurvey(survey());

    expect(response.status).toBe(403);
    expect((await problem(response)).detail).toBe("You are not authorized to access this resource");
  });

  test("refuses new external URLs without the entitlement, with the check's message", async () => {
    mocks.checkExternalUrlsPermission.mockRejectedValue(
      new OperationNotAllowedError("External URLs are not enabled for this organization")
    );

    const response = await sendSurvey(survey());

    expect(mocks.checkExternalUrlsPermission).toHaveBeenCalledWith(
      ORG_ID,
      expect.objectContaining({ id: SURVEY_ID }),
      expect.objectContaining({ id: SURVEY_ID })
    );
    expect(response.status).toBe(403);
    expect((await problem(response)).detail).toBe("External URLs are not enabled for this organization");
  });
});
