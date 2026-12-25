import {
  ACTION_CLASS_ID,
  API_KEY,
  APP_SURVEY_ID,
  FOREIGN_SURVEY_ID,
  LINK_SURVEY_ID,
  PAUSED_SURVEY_ID,
  PENDING_SURVEY_ID,
  PIN_SURVEY_ID,
  RESTRICTED_SURVEY_ID,
  SESSION,
  SINGLE_USE_SURVEY_ID,
  UNKNOWN_ID,
  WORKSPACE_ID,
  banner,
  base,
  created,
  feedbackButton,
  hoursFromNow,
  invalidParamNames,
  readCreative,
} from "./__mocks__/operations-setup";
import { describe, expect, test, vi } from "vitest";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { readJson } from "@/app/api/v3/lib/test-utils";
import { insertCreativeRecord } from "@/modules/ee/creatives/lib/repository";
import { createV3Creative } from "./operations";

describe("createV3Creative", () => {
  test("creates a draft feedback button with the default styling, opening its app survey as a popup", async () => {
    const response = await createV3Creative({ ...base, body: feedbackButton() });
    const data = await readCreative(response);

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe(`/api/v3/creatives/${data.id}`);
    expect(data).toMatchObject({
      type: "feedbackButton",
      status: "draft",
      displayStatus: "draft",
      displayStatusReason: null,
      publishedAt: null,
      archivedAt: null,
      creator: null,
      defaultLanguage: "en-US",
      languages: [{ code: "en-US", default: true, enabled: true }],
      destination: { type: "survey", surveyId: APP_SURVEY_ID, surveyName: "Site feedback", opensAs: "popup" },
      distribution: { showOn: "pageView", triggers: [], conditions: null, displayPercentage: null },
      styling: { position: { desktop: { edge: "right", offset: 50 }, phone: null } },
      warnings: [],
    });
  });

  test("records the signed-in user as the creator", async () => {
    const response = await createV3Creative({ ...base, authentication: SESSION, body: feedbackButton() });

    expect((await readCreative(response)).creator).toEqual({ name: "Jane Doe" });
  });

  test("publishes straight away when a status is given, stamping publishedAt", async () => {
    const data = await created(feedbackButton({ status: "inProgress" }));

    expect(data.status).toBe("inProgress");
    expect(data.displayStatus).toBe("active");
    expect(data.publishedAt).not.toBeNull();
  });

  test("a link survey opens in a new tab, as does a link", async () => {
    const survey = await created(
      feedbackButton({ destination: { type: "survey", surveyId: LINK_SURVEY_ID } })
    );
    const link = await created(
      feedbackButton({ destination: { type: "link", url: "https://example.com/help" } })
    );

    expect(survey.destination).toMatchObject({ type: "survey", opensAs: "newTab" });
    expect(link.destination).toEqual({ type: "link", url: "https://example.com/help", opensAs: "newTab" });
  });

  test("a published creative before its start is scheduled, and one whose survey is paused is paused with the reason", async () => {
    const scheduled = await created(
      feedbackButton({ status: "inProgress", schedule: { startAt: hoursFromNow(2), endAt: null } })
    );
    const pausedWithSurvey = await created(
      feedbackButton({ status: "inProgress", destination: { type: "survey", surveyId: PAUSED_SURVEY_ID } })
    );

    expect(scheduled.displayStatus).toBe("scheduled");
    expect(pausedWithSurvey).toMatchObject({
      displayStatus: "paused",
      displayStatusReason: "surveyNotActive",
    });
  });

  test.each([
    ["Restricted", RESTRICTED_SURVEY_ID],
    ["with a pending visibility change", PENDING_SURVEY_ID],
    ["single-use", SINGLE_USE_SURVEY_ID],
    ["PIN-protected", PIN_SURVEY_ID],
    ["in another workspace", FOREIGN_SURVEY_ID],
    ["unknown", UNKNOWN_ID],
  ])("refuses a %s survey as the Destination", async (_kind, surveyId) => {
    const response = await createV3Creative({
      ...base,
      body: feedbackButton({ destination: { type: "survey", surveyId } }),
    });
    const body = await readJson(response);

    expect(response.status).toBe(422);
    expect(body.invalid_params).toEqual([
      expect.objectContaining({ name: "destination.surveyId", code: "invalid_reference" }),
    ]);
    expect(insertCreativeRecord).not.toHaveBeenCalled();
  });

  test("publishing needs a Destination, a label and, when showing on an action, an action", async () => {
    const response = await createV3Creative({
      ...base,
      body: feedbackButton({
        status: "inProgress",
        destination: null,
        content: { label: { "en-US": "  " }, icon: null },
        distribution: { showOn: "action", triggers: [], conditions: null, displayPercentage: null },
      }),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual([
      "destination",
      "content.label.en-US",
      "distribution.triggers",
    ]);
  });

  test("a draft may still lack them, and says so in its warnings", async () => {
    const data = await created(
      feedbackButton({
        destination: null,
        distribution: { showOn: "action", triggers: [], conditions: null, displayPercentage: null },
      })
    );

    expect(data.warnings.map(({ code }) => code)).toEqual(["destinationMissing", "actionMissing"]);
  });

  test("texts must hold the default language and only declared ones", async () => {
    const response = await createV3Creative({
      ...base,
      body: feedbackButton({
        defaultLanguage: "de-DE",
        languages: [{ code: "fr-FR", enabled: true }],
        content: { label: { "en-US": "Feedback", "fr-FR": "Avis" }, icon: null },
      }),
    });
    const { invalid_params: invalidParams } = await readJson(response);

    expect(response.status).toBe(422);
    expect(invalidParams).toEqual([
      expect.objectContaining({ name: "content.label", code: "missing_translation" }),
      expect.objectContaining({ name: "content.label.en-US", code: "unsupported_locale" }),
    ]);
  });

  test("declared languages come back with the default first, and a missing translation is fine", async () => {
    const data = await created(
      feedbackButton({
        languages: [
          { code: "de-DE", enabled: false },
          { code: "es-US", enabled: true },
        ],
      })
    );

    expect(data.languages).toEqual([
      { code: "en-US", default: true, enabled: true },
      { code: "de-DE", default: false, enabled: false },
      { code: "es-US", default: false, enabled: true },
    ]);
  });

  test("stores Use browser language by default as sent, and never chosen when omitted", async () => {
    expect((await created(feedbackButton())).autoSelectLanguage).toBeNull();
    expect((await created(feedbackButton({ autoSelectLanguage: true }))).autoSelectLanguage).toBe(true);
  });

  test("a banner without a button is a notice only and can't open anything", async () => {
    const notice = await created(banner({ status: "inProgress" }));
    const response = await createV3Creative({
      ...base,
      body: banner({ destination: { type: "link", url: "https://example.com" } }),
    });

    expect(notice).toMatchObject({ displayStatus: "active", destination: null, warnings: [] });
    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["destination"]);
  });

  test("a banner with a button needs a Destination to publish", async () => {
    const response = await createV3Creative({
      ...base,
      body: banner({
        status: "inProgress",
        content: {
          message: { "en-US": [{ text: "Tell us how we did" }] },
          button: { label: { "en-US": "Continue" } },
          dismissible: true,
          accessibleName: null,
        },
      }),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["destination"]);
  });

  test("triggers must be the workspace's own actions, listed once, and only with showOn action", async () => {
    const unknown = await createV3Creative({
      ...base,
      body: feedbackButton({
        distribution: {
          showOn: "action",
          triggers: [{ actionClassId: ACTION_CLASS_ID }, { actionClassId: UNKNOWN_ID }],
          conditions: null,
          displayPercentage: null,
        },
      }),
    });
    const misplaced = await createV3Creative({
      ...base,
      body: feedbackButton({
        distribution: {
          showOn: "pageView",
          triggers: [{ actionClassId: ACTION_CLASS_ID }, { actionClassId: ACTION_CLASS_ID }],
          conditions: null,
          displayPercentage: null,
        },
      }),
    });

    expect(unknown.status).toBe(422);
    expect(await invalidParamNames(unknown)).toEqual(["distribution.triggers[1].actionClassId"]);
    expect(misplaced.status).toBe(422);
    expect(await invalidParamNames(misplaced)).toEqual([
      "distribution.triggers",
      "distribution.triggers[1].actionClassId",
    ]);
  });

  test("the schedule must end after it starts", async () => {
    const start = hoursFromNow(5);
    const response = await createV3Creative({
      ...base,
      body: feedbackButton({ schedule: { startAt: start, endAt: start } }),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["schedule.endAt"]);
  });

  test("an empty Show when group is stored as no conditions", async () => {
    const data = await created(
      feedbackButton({
        distribution: {
          showOn: "pageView",
          triggers: [],
          conditions: { id: "k3m9q2w7e5r1t8y4u6i0o2p5", connector: "and", conditions: [] },
          displayPercentage: 50,
        },
      })
    );

    expect(data.distribution).toEqual({
      showOn: "pageView",
      triggers: [],
      conditions: null,
      displayPercentage: 50,
      delaySeconds: 0,
    });
  });

  test("needs read/write access to the workspace", async () => {
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(new Response(null, { status: 403 }));

    const response = await createV3Creative({ ...base, body: feedbackButton() });

    expect(response.status).toBe(403);
    expect(requireV3WorkspaceAccess).toHaveBeenCalledWith(
      API_KEY,
      WORKSPACE_ID,
      "readWrite",
      "req_1",
      "/api/v3/creatives"
    );
    expect(insertCreativeRecord).not.toHaveBeenCalled();
  });
});
