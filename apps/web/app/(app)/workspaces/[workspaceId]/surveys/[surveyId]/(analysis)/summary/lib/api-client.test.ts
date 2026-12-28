import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { isPageHeld } from "@/lib/page-navigation";
import { jsonResponse as json, requestJsonBody, routeFetch } from "@/modules/api/lib/hook-test-utils";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import { generateExampleResponses, listSurveyDisplays, querySurveySummary, resetSurvey } from "./api-client";

const SURVEY_ID = "clsurvey11111111111111111";
const BASE = `/api/internal/surveys/${SURVEY_ID}`;

const init = () => vi.mocked(global.fetch).mock.calls[0][1];
const sentBody = () => requestJsonBody(init());

describe("survey summary API client", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // An LLM generation can run long: no client timeout.
  test("POSTs the example responses with no timeout", async () => {
    const data = { surveyId: SURVEY_ID, createdCount: 20 };
    routeFetch({ [`POST ${BASE}/example-responses`]: [json({ data })] });

    expect(await generateExampleResponses(SURVEY_ID)).toEqual(data);
    expect(init()?.signal).toBeUndefined();
  });

  // Opening the survey editor loads a new page, which would drop the result.
  test("holds the page while it generates example responses", async () => {
    const answer = Promise.withResolvers<Response>();
    vi.mocked(global.fetch).mockReturnValue(answer.promise);
    const request = generateExampleResponses(SURVEY_ID);
    expect(isPageHeld()).toBe(true);

    answer.resolve(json({ data: {} }));
    await request;
    expect(isPageHeld()).toBe(false);
  });

  test("POSTs a reset with no timeout: deleting many responses outlasts the usual one", async () => {
    const counts = { surveyId: SURVEY_ID, deletedResponsesCount: 3, deletedDisplaysCount: 5 };
    routeFetch({ [`POST ${BASE}/resets`]: [json({ data: counts })] });

    expect(await resetSurvey(SURVEY_ID)).toEqual(counts);
    expect(init()?.signal).toBeUndefined();
  });

  test("surfaces the server's reason for a refusal", async () => {
    const detail = "Cannot reset an archived survey.";
    routeFetch({ [`POST ${BASE}/resets`]: [json({ status: 403, detail }, 403)] });

    const failure = resetSurvey(SURVEY_ID);
    await expect(failure).rejects.toBeInstanceOf(V3ApiError);
    await expect(failure).rejects.toMatchObject({ status: 403, detail });
  });

  test("POSTs the summary's filter with no timeout and revives every sample's updatedAt", async () => {
    const UPDATED_AT = "2026-10-02T10:00:00.000Z";
    const sample = {
      id: "clresp1111111111111111111",
      updatedAt: UPDATED_AT,
      value: "Great",
      contact: null,
      contactAttributes: null,
    };
    const rating = { type: TSurveyElementTypeEnum.Rating, element: { id: "q9" }, responseCount: 1 };
    const cards = [
      { type: TSurveyElementTypeEnum.OpenText, element: { id: "q1" }, responseCount: 1, samples: [sample] },
      { type: TSurveyElementTypeEnum.Date, element: { id: "q2" }, responseCount: 1, samples: [sample] },
      { type: TSurveyElementTypeEnum.Address, element: { id: "q3" }, responseCount: 1, samples: [sample] },
      {
        type: TSurveyElementTypeEnum.ContactInfo,
        element: { id: "q4" },
        responseCount: 1,
        samples: [sample],
      },
      { type: "hiddenField", id: "ref", label: "ref", responseCount: 1, samples: [sample] },
      { type: TSurveyElementTypeEnum.FileUpload, element: { id: "q5" }, responseCount: 1, files: [sample] },
      {
        type: TSurveyElementTypeEnum.Signature,
        element: { id: "q6" },
        responseCount: 1,
        signatures: [sample],
      },
      rating,
    ];
    const meta = { displayCount: 1, totalResponses: 1 };
    routeFetch({
      [`POST ${BASE}/summary/queries`]: [json({ data: { meta, dropOff: [], quotas: [], summary: cards } })],
    });

    const summary = await querySurveySummary({
      surveyId: SURVEY_ID,
      filterCriteria: { createdAt: { min: new Date("2026-09-01T00:00:00.000Z") } },
    });

    expect(sentBody()).toEqual({ filterCriteria: { createdAt: { min: "2026-09-01T00:00:00.000Z" } } });
    expect(init()?.signal).toBeUndefined();
    expect(summary.meta).toEqual(meta);
    const revived = { ...sample, updatedAt: new Date(UPDATED_AT) };
    expect(summary.summary).toEqual([
      { ...cards[0], samples: [revived] },
      { ...cards[1], samples: [revived] },
      { ...cards[2], samples: [revived] },
      { ...cards[3], samples: [revived] },
      { ...cards[4], samples: [revived] },
      { ...cards[5], files: [revived] },
      { ...cards[6], signatures: [revived] },
      rating,
    ]);
  });

  test("GETs a page of displays and revives their createdAt", async () => {
    const display = {
      id: "cldisplay1111111111111111",
      createdAt: "2026-10-01T10:00:00.000Z",
      surveyId: SURVEY_ID,
      contact: null,
    };
    routeFetch({ [`GET ${BASE}/displays?limit=15&offset=30`]: [json({ data: [display] })] });

    expect(await listSurveyDisplays({ surveyId: SURVEY_ID, limit: 15, offset: 30 })).toEqual([
      { ...display, createdAt: new Date("2026-10-01T10:00:00.000Z") },
    ]);
  });
});
