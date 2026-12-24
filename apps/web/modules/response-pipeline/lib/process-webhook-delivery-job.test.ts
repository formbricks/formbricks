import { data } from "./__mocks__/process-webhook-delivery-job-setup";
import { describe, expect, test, vi } from "vitest";
import type { TWebhookDeliveryJobData } from "@formbricks/jobs";
import { resolveStorageUrlsInObject } from "@/modules/storage/utils";
import { buildWebhookDeliveryBody } from "./process-webhook-delivery-job";

describe("buildWebhookDeliveryBody", () => {
  test("produces byte-for-byte the pre-fan-out body shape", () => {
    // The legacy pipeline body, written out independently so a drift in either key order or field set
    // fails here rather than at a receiver's signature check.
    const legacyBody = JSON.stringify({
      webhookId: "webhook_123",
      event: "responseFinished",
      data: {
        ...data.response,
        data: { resolved: { answer: "sensitive answer" } },
        survey: {
          title: "Onboarding NPS",
          type: "link",
          status: "inProgress",
          createdAt: new Date("2026-04-01T00:00:00.000Z"),
          updatedAt: new Date("2026-04-07T00:00:00.000Z"),
        },
      },
    });

    // `outcome` (ENG-6780) and `inviteId` (ADR 0079) are the additions: the fixture predates both, so the
    // body carries each as null. Everything else is untouched.
    expect(JSON.parse(buildWebhookDeliveryBody(data))).toEqual({
      ...JSON.parse(legacyBody),
      data: { ...JSON.parse(legacyBody).data, outcome: null, inviteId: null },
    });
  });

  // Always present inside the response object, next to `data`: a receiver must be able to read it
  // without first checking the key exists, and a job queued before the column existed has no key.
  test("carries the outcome as null when the snapshot has none", () => {
    const body = JSON.parse(buildWebhookDeliveryBody(data));

    expect(Object.keys(body.data)).toContain("outcome");
    expect(body.data.outcome).toBeNull();
  });

  test.each([null, "lowQuality"] as const)("carries the stored outcome %s", (outcome) => {
    const body = JSON.parse(buildWebhookDeliveryBody({ ...data, response: { ...data.response, outcome } }));

    expect(body.data.outcome).toBe(outcome);
  });
});

describe("buildWebhookDeliveryBody dataByQuestionCode", () => {
  const withData = (
    responseData: Record<string, unknown>,
    questionCodes: Record<string, string> | undefined
  ): TWebhookDeliveryJobData => ({
    ...data,
    response: { ...data.response, data: responseData as TWebhookDeliveryJobData["response"]["data"] },
    survey: { ...data.survey, questionCodes },
  });

  // Resolve like the real helper does for a file answer, so the map is proven to read the resolved data.
  const build = (input: TWebhookDeliveryJobData) => {
    vi.mocked(resolveStorageUrlsInObject).mockImplementationOnce((value) => {
      const copy = JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
      if (typeof copy.file === "string") copy.file = `https://cdn.example.com/${copy.file}`;
      return copy;
    });
    return JSON.parse(buildWebhookDeliveryBody(input)) as {
      data: { data: Record<string, unknown>; dataByQuestionCode: Record<string, unknown> };
    };
  };

  // A new response column would otherwise appear in every receiver's payload without anyone choosing it.
  test("pins the literal key list of body.data", () => {
    const body = build(withData({ el1: "a" }, { el1: "age" }));

    expect(Object.keys(body.data).sort()).toEqual(
      [
        "contact",
        "contactAttributes",
        "createdAt",
        "data",
        "dataByQuestionCode",
        "displayId",
        "endingId",
        "finished",
        "id",
        // Added on purpose (ADR 0079): the survey invite the response came from, null without one.
        "inviteId",
        "language",
        "meta",
        "outcome",
        "singleUseId",
        "survey",
        "surveyId",
        "tags",
        "updatedAt",
        "variables",
      ].sort()
    );
  });

  test("keeps data keyed by Question ID and mirrors the same values under the question code", () => {
    const body = build(
      withData({ el1: "34", el2: ["a", "b"], el3: { x: 1 } }, { el1: "age", el2: "tags", el3: "grid" })
    );

    expect(body.data.data).toEqual({ el1: "34", el2: ["a", "b"], el3: { x: 1 } });
    expect(body.data.dataByQuestionCode).toEqual({ age: "34", tags: ["a", "b"], grid: { x: 1 } });
  });

  test("lists every coded question, null when nothing is stored", () => {
    const body = build(withData({ el1: "34" }, { el1: "age", el2: "skipped" }));

    expect(body.data.dataByQuestionCode).toEqual({ age: "34", skipped: null });
  });

  test("leaves out an answer whose question has no code, and hidden fields", () => {
    const body = build(withData({ el1: "34", nocode: "x", utm_source: "mail" }, { el1: "age" }));

    expect(body.data.dataByQuestionCode).toEqual({ age: "34" });
    expect(body.data.data.utm_source).toBe("mail");
  });

  test("a code equal to a hidden field name does not touch the hidden field in data", () => {
    const body = build(withData({ el1: "34", utm_source: "mail" }, { el1: "utm_source" }));

    expect(body.data.data).toEqual({ el1: "34", utm_source: "mail" });
    expect(body.data.dataByQuestionCode).toEqual({ utm_source: "34" });
  });

  test("resolves file URLs the same way as data", () => {
    const body = build(withData({ file: "a.png" }, { file: "upload" }));

    expect(body.data.data.file).toBe("https://cdn.example.com/a.png");
    expect(body.data.dataByQuestionCode.upload).toBe("https://cdn.example.com/a.png");
  });

  test.each(["constructor", "toString", "hasOwnProperty"])("accepts the code %s", (code) => {
    const body = build(withData({ el1: "34" }, { el1: code }));

    expect(Object.hasOwn(body.data.dataByQuestionCode, code)).toBe(true);
    expect(body.data.dataByQuestionCode[code]).toBe("34");
  });

  test("a job queued before question codes existed carries no dataByQuestionCode", () => {
    const body = build(withData({ el1: "34" }, undefined));

    expect("dataByQuestionCode" in body.data).toBe(false);
    expect(body.data.data).toEqual({ el1: "34" });
  });

  test("a survey with no coded question gets an empty object", () => {
    expect(build(withData({ el1: "34" }, {})).data.dataByQuestionCode).toEqual({});
  });
});
