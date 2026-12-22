import {
  RESOURCE_VISIBILITY,
  authResult,
  authentication,
  instance,
  requestId,
  serializedUpdatedSurvey,
  survey,
  updatedSurvey,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { readJson } from "@/app/api/v3/lib/test-utils";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { getAuthorizedV3Survey } from "../authorization";
import { patchV3Survey } from "../patch-entry";
import {
  V3SurveyBrandKitChangedError,
  V3SurveyStaleError,
  V3SurveyStoredDocumentError,
} from "../patch-write-outcomes";
import { V3SurveyReferenceValidationError } from "../reference-validation";
import { serializeV3SurveyResource } from "../serializers";
import { V3SurveyTargetingChangedError, V3SurveyTargetingRateLimitedError } from "../targeting";
import { editV3SurveyBlocksResponse } from "./operations";

describe("editV3SurveyBlocksResponse", () => {
  const blockA = { id: "blk_a", name: "A", elements: [] };
  const blockB = { id: "blk_b", name: "B", elements: [] };
  const serializedWithBlocks = { id: "survey_1", name: "Customer Survey", blocks: [blockA, blockB] };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(patchV3Survey, { partial: true, deep: true }).mockResolvedValue(updatedSurvey);
    vi.mocked(serializeV3SurveyResource, { partial: true, deep: true }).mockImplementation((input) =>
      input.name === "Updated Survey" ? serializedUpdatedSurvey : serializedWithBlocks
    );
  });

  const call = (body: unknown, auditLog?: TV3AuditLog): Promise<Response> =>
    editV3SurveyBlocksResponse({
      surveyId: "survey_1",
      body,
      authentication,
      requestId,
      instance,
      auditLog,
    });

  test("authorizes the survey at readWrite before any op is applied", async () => {
    // The level is set once in the shared pipeline; this pins it from the block endpoint's side so a
    // per-operation refactor that lowered it to `read` would fail here, not only on the PATCH test.
    await call({ ops: [{ op: "remove", id: "blk_b" }] });

    expect(vi.mocked(getAuthorizedV3Survey)).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: "survey_1", access: "readWrite" })
    );
  });

  test("splices the ops into the stored blocks and writes the whole array once", async () => {
    const auditLog = {} as TV3AuditLog;
    const replacement = { id: "blk_a", name: "A renamed", elements: [] };

    const response = await call({ ops: [{ op: "update", id: "blk_a", block: replacement }] }, auditLog);

    expect(response.status).toBe(200);
    // No caller precondition, so the pipeline supplies its own — the survey as this request read it. A
    // concurrent writer then costs a 409 instead of a silently dropped block.
    expect(vi.mocked(patchV3Survey)).toHaveBeenCalledWith(
      survey,
      { blocks: [replacement, blockB] },
      {
        requestId,
        organizationId: "org_1",
        precondition: { expectedUpdatedAt: survey.updatedAt },
        reportedVisibility: expect.anything(),
        // ENG-3282: the caller's visible-survey clause, for targeting references.
        visibleSurveyWhere: expect.any(Object),
        targetingActor: expect.any(Object),
        // ENG-3641: the write report the custom CSS warnings come back through.
        report: {},
        // The custom CSS budget's principal: this fixture's authentication names no user or key.
        customCssPrincipal: "api_key_1",
        actor: { type: "apiKey", id: "api_key_1" },
      }
    );
    expect(auditLog).toMatchObject({
      organizationId: "org_1",
      targetId: "survey_1",
      oldObject: serializedWithBlocks,
      newObject: serializedUpdatedSurvey,
    });
  });

  test("hands the option texts it unlocked to the patch (ADR 0069)", async () => {
    const unlockedOptionTexts = [{ elementId: "q1", list: "choices", optionId: "c1", language: "en" }];

    const response = await call({ ops: [{ op: "remove", id: "blk_b" }], unlockedOptionTexts });

    expect(response.status).toBe(200);
    expect(vi.mocked(patchV3Survey).mock.calls[0][1]).toMatchObject({ unlockedOptionTexts });
  });

  test("remaps a CTA buttonUrl rejection into the op that produced the block", async () => {
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyReferenceValidationError([
        {
          name: "blocks.0.elements.0.buttonUrl",
          reason: "tel: link must include a valid phone number",
        },
      ])
    );
    const replacement = {
      id: "blk_a",
      name: "A",
      elements: [
        {
          id: "cta1",
          type: "cta",
          headline: { "en-US": "Call" },
          required: false,
          buttonExternal: true,
          buttonUrl: "tel:call-us",
          ctaButtonLabel: { "en-US": "Call" },
        },
      ],
    };

    const response = await call({ ops: [{ op: "update", id: "blk_a", block: replacement }] });

    expect(response.status).toBe(422);
    expect(await readJson(response)).toMatchObject({
      invalid_params: [
        {
          name: "ops.0.block.elements.0.buttonUrl",
          reason: "tel: link must include a valid phone number",
        },
      ],
    });
  });

  test("generates an id for an inserted block that omits one, like create does", async () => {
    // Every block id a caller has seen is server-generated, so omitting it on insert is the natural
    // assumption — and create already mints one. Requiring it here was an inconsistency.
    await call({ ops: [{ op: "insert", block: { name: "No id" }, position: { type: "end" } }] });

    const [, input] = vi.mocked(patchV3Survey).mock.calls[0];
    const blocks = (input as { blocks: { id: string; name?: string }[] }).blocks;
    const inserted = blocks[blocks.length - 1];

    expect(inserted.name).toBe("No id");
    expect(inserted.id).toMatch(/^[0-9a-z]+$/);
    expect(inserted.id.length).toBeGreaterThan(8);
  });

  test("generates every id an inserted block leaves out, down to its conditions (ENG-7264)", async () => {
    await call({
      ops: [
        {
          op: "insert",
          position: { type: "end" },
          block: {
            name: "No ids",
            elements: [
              {
                type: "multipleChoiceSingle",
                headline: { "en-US": "Pick" },
                required: true,
                choices: [{ label: { "en-US": "Yes" } }],
              },
            ],
            logic: [
              {
                conditions: { connector: "and", conditions: [] },
                actions: [{ objective: "markLowQuality" }],
              },
            ],
          },
        },
      ],
    });

    const [, input] = vi.mocked(patchV3Survey).mock.calls[0];
    const inserted = (input as { blocks: unknown[] }).blocks.at(-1);
    expect(inserted).toMatchObject({
      elements: [{ id: expect.stringMatching(/^[0-9a-z]+$/), choices: [{ id: expect.any(String) }] }],
      logic: [
        {
          id: expect.any(String),
          conditions: { id: expect.any(String) },
          actions: [{ id: expect.any(String) }],
        },
      ],
    });
  });

  test("keeps an explicit id so a later op can anchor after the new block", async () => {
    await call({
      ops: [
        { op: "insert", block: { id: "blk_explicit", name: "A" }, position: { type: "start" } },
        { op: "insert", block: { name: "B" }, position: { type: "after", blockId: "blk_explicit" } },
      ],
    });

    const [, input] = vi.mocked(patchV3Survey).mock.calls[0];
    const ids = (input as { blocks: { id: string }[] }).blocks.map((b) => b.id);
    expect(ids[0]).toBe("blk_explicit");
    expect(ids[1]).not.toBe("blk_explicit");
  });

  test("forwards expectedUpdatedAt as a write precondition", async () => {
    // Matches the fixture's updatedAt: the precondition is now evaluated before the method, so a
    // mismatching one never reaches patchV3Survey (that case is the 409 test below).
    await call({
      ops: [{ op: "remove", id: "blk_b" }],
      expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
    });

    expect(vi.mocked(patchV3Survey)).toHaveBeenCalledWith(
      survey,
      { blocks: [blockA] },
      {
        requestId,
        organizationId: "org_1",
        precondition: { expectedUpdatedAt: new Date("2026-01-01T00:00:00.000Z") },
        reportedVisibility: expect.anything(),
        // ENG-3282: the caller's visible-survey clause, for targeting references.
        visibleSurveyWhere: expect.any(Object),
        targetingActor: expect.any(Object),
        // ENG-3641: the write report the custom CSS warnings come back through.
        report: {},
        // The custom CSS budget's principal: this fixture's authentication names no user or key.
        customCssPrincipal: "api_key_1",
        actor: { type: "apiKey", id: "api_key_1" },
      }
    );
  });

  test("refuses an oversized ops array with one issue, before touching the survey", async () => {
    // Zod would report one issue per element; a 2 MB body of junk must not come back as a 2 MB 400.
    const response = await call({ ops: Array.from({ length: 5000 }, () => 0) });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.invalid_params).toEqual([expect.objectContaining({ name: "ops" })]);
    expect(vi.mocked(getAuthorizedV3Survey)).not.toHaveBeenCalled();
  });

  test("remaps a stored-survey problem onto the block's stored index after a remove", async () => {
    // Removing blk_a leaves blk_b at post-op index 0; the caller's GET shows it at blocks.1.
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyStoredDocumentError([{ name: "blocks.0.elements.0.headline", reason: "bad" }])
    );

    const response = await call({ ops: [{ op: "remove", id: "blk_a" }] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("stored_survey_invalid");
    expect(body.invalid_params).toEqual([expect.objectContaining({ name: "blocks.1.elements.0.headline" })]);
  });

  test("returns 400 for a malformed envelope without touching the survey", async () => {
    const response = await call({ ops: [] });

    expect(response.status).toBe(400);
    expect(vi.mocked(getAuthorizedV3Survey)).not.toHaveBeenCalled();
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("returns 422 for an op that cannot apply, and does not write", async () => {
    const response = await call({ ops: [{ op: "remove", id: "blk_zz" }] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.invalid_params).toEqual([
      expect.objectContaining({ name: "ops.0.id", code: "dangling_reference" }),
    ]);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("answers a stale precondition with 409 even when the op could not have applied", async () => {
    // The commonest reason an op fails to resolve is that the survey moved on — which is exactly what
    // the caller's `expectedUpdatedAt` is asking about. RFC 9110 evaluates the precondition before
    // the method, so the honest answer is 409 re-read-and-retry, not a 422 blaming the request.
    const response = await call({
      ops: [{ op: "remove", id: "blk_zz" }],
      expectedUpdatedAt: "2020-01-01T00:00:00.000Z",
    });

    expect(response.status).toBe(409);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("refuses to edit by id when the stored survey repeats a block id", async () => {
    // `findIndex` would act on whichever copy comes first — a guess. Refused as a stored-survey
    // problem before anything is applied, with both positions named.
    vi.mocked(serializeV3SurveyResource, { partial: true, deep: true }).mockReturnValue({
      ...serializedWithBlocks,
      blocks: [blockA, { ...blockB, id: "blk_a" }],
    });

    const response = await call({ ops: [{ op: "remove", id: "blk_a" }] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("stored_survey_invalid");
    expect(body.invalid_params).toEqual([
      expect.objectContaining({
        name: "blocks.1.id",
        code: "duplicate_identifier",
        identifier: "blk_a",
        firstUsedAt: "blocks.0.id",
      }),
    ]);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("reports a legacy question-based survey as a state error, not a 400", async () => {
    // Without the guard the serializer throws and this answers 400, blaming the caller for a
    // property of the stored survey — and contradicting the documented 422.
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: { ...survey, questions: [{ id: "legacy" }] },
      authResult,
      response: null,
    });

    const response = await call({ ops: [{ op: "remove", id: "blk_a" }] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("stored_survey_invalid");
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("passes an authorization response straight through", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: null,
      authResult: null,
      response: new Response(null, { status: 403 }),
    });

    const response = await call({ ops: [{ op: "remove", id: "blk_a" }] });

    expect(response.status).toBe(403);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("refuses an archived survey", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: { ...survey, archivedAt: new Date() },
      authResult,
      response: null,
    });

    const response = await call({ ops: [{ op: "remove", id: "blk_a" }] });

    expect(response.status).toBe(422);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("remaps a downstream blocks.<i> path onto the op that produced it", async () => {
    // Otherwise the caller gets "blocks.1.elements.0.headline" for an array it never sent.
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyReferenceValidationError([
        { name: "blocks.1.elements.0.headline", reason: "bad", code: "missing_translation" },
        { name: "blocks.0.logic.0", reason: "untouched block keeps its path" },
      ])
    );

    const response = await call({
      ops: [{ op: "insert", block: { id: "blk_new" }, position: { type: "after", blockId: "blk_a" } }],
    });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.invalid_params).toEqual([
      expect.objectContaining({ name: "ops.0.block.elements.0.headline" }),
      expect.objectContaining({ name: "blocks.0.logic.0" }),
    ]);
  });

  test("maps a race the compare-and-set catches to 409 with both timestamps", async () => {
    // The pre-flight passes (precondition matches the fixture), then the UPDATE's own `where` finds the
    // row moved on. That is the genuine race the CAS exists for, and it must surface the live value.
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyStaleError(
        new Date("2026-01-01T00:00:00.000Z"),
        new Date("2026-04-21T11:30:00.000Z"),
        "write"
      )
    );

    const response = await call({
      ops: [{ op: "remove", id: "blk_b" }],
      expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
    });

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("conflict");
    expect(body.details).toEqual({
      expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
      currentUpdatedAt: "2026-04-21T11:30:00.000Z",
    });
  });

  test("maps a targeting change made since the read to 409 (ENG-7269)", async () => {
    vi.mocked(patchV3Survey).mockRejectedValue(new V3SurveyTargetingChangedError());

    const response = await call({ ops: [{ op: "remove", id: "blk_b" }] });

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe(
      "The survey's targeting changed since it was read. Re-read the survey and retry."
    );
  });

  test("maps a spent segment budget to 429 with the limiter's message and Retry-After (ENG-7746)", async () => {
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyTargetingRateLimitedError(
        new TooManyRequestsError("Maximum number of requests reached. Please try again in 30 seconds.", 30)
      )
    );

    const response = await call({ ops: [{ op: "remove", id: "blk_b" }] });

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("30");
    expect((await response.json()).detail).toBe(
      "Maximum number of requests reached. Please try again in 30 seconds."
    );
  });

  test("maps a brand kit change made since the read to 409 (ENG-7670)", async () => {
    vi.mocked(patchV3Survey).mockRejectedValue(new V3SurveyBrandKitChangedError());

    const response = await call({ ops: [{ op: "remove", id: "blk_b" }] });

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe(
      "The survey's brand kit changed since it was read. Re-read the survey and retry."
    );
  });
});
