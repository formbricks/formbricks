import {
  RESOURCE_VISIBILITY,
  authResult,
  authentication,
  instance,
  mockListQuery,
  requestId,
  serializedUpdatedSurvey,
  sessionAuthentication,
  survey,
  updatedSurvey,
  visibilityOverride,
  workspaceId,
} from "./__mocks__/operations-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { readJson } from "@/app/api/v3/lib/test-utils";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { recordSurveyListPredicateMismatch } from "@/lib/authorization/metrics";
import { filterReadableSurveyIds } from "@/lib/authorization/resource-list";
import { getSurveyCount, getWorkspaceSurveyCount } from "@/modules/survey/list/lib/survey";
import { getSurveyListPage } from "@/modules/survey/list/lib/survey-page";
import { getAuthorizedV3Survey } from "../authorization";
import { patchV3Survey } from "../patch-entry";
import { V3SurveyReferenceValidationError } from "../reference-validation";
import { serializeV3SurveyListItem, serializeV3SurveyResource } from "../serializers";
import { listV3Surveys, setV3SurveyBlockOrderResponse } from "./operations";

describe("setV3SurveyBlockOrderResponse", () => {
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
    setV3SurveyBlockOrderResponse({
      surveyId: "survey_1",
      body,
      authentication,
      requestId,
      instance,
      auditLog,
    });

  test("authorizes the survey at readWrite before the order is applied", async () => {
    await call({ order: ["blk_b", "blk_a"] });

    expect(vi.mocked(getAuthorizedV3Survey)).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: "survey_1", access: "readWrite" })
    );
  });

  test("applies a permutation", async () => {
    const response = await call({ order: ["blk_b", "blk_a"] });

    expect(response.status).toBe(200);
    expect(vi.mocked(patchV3Survey)).toHaveBeenCalledWith(
      survey,
      { blocks: [blockB, blockA] },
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
  });

  test("remaps a downstream blocks.<i> path onto the block's stored index", async () => {
    // Validation ran on the reordered array, where blk_a sits at index 1; GET shows it at blocks.0.
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyReferenceValidationError([{ name: "blocks.1.logic.0", reason: "bad" }])
    );

    const response = await call({ order: ["blk_b", "blk_a"] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.invalid_params).toEqual([expect.objectContaining({ name: "blocks.0.logic.0" })]);
  });

  test("numbers a block named in the reason by its stored position, like the path", async () => {
    // ENG-7013: validation ran on [blk_b, blk_a]; blk_a at post-reorder index 1 is stored block 0.
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyReferenceValidationError([
        {
          name: "blocks.1.logic",
          reason: "Conditional Logic: Cyclic logic detected in block 2 (A).",
        },
      ])
    );

    const response = await call({ order: ["blk_b", "blk_a"] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.invalid_params).toEqual([
      expect.objectContaining({
        name: "blocks.0.logic",
        reason: "Conditional Logic: Cyclic logic detected in block 1 (A).",
      }),
    ]);
  });

  test("refuses an oversized order with one issue, before touching the survey", async () => {
    const response = await call({ order: Array.from({ length: 5000 }, () => 0) });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.invalid_params).toEqual([expect.objectContaining({ name: "order" })]);
    expect(vi.mocked(getAuthorizedV3Survey)).not.toHaveBeenCalled();
  });

  test("skips the write when the order already matches, so updatedAt does not move", async () => {
    // A no-op write would bump updatedAt and invalidate every other caller's precondition, which
    // would make this endpoint's advertised idempotence false.
    const auditLog = {} as TV3AuditLog;

    const response = await call({ order: ["blk_a", "blk_b"] }, auditLog);

    expect(response.status).toBe(200);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
    expect(auditLog).toMatchObject({ oldObject: serializedWithBlocks, newObject: serializedWithBlocks });
  });

  test("refuses to reorder when the stored survey repeats a block id, instead of dropping one", async () => {
    // `reorderSurveyBlocks` keys by id, so a duplicate collapses and a permutation of the unique ids
    // passes — one block shorter, and validation never sees it because the result IS unique. Silent
    // loss of a block is the failure these endpoints exist to prevent.
    vi.mocked(serializeV3SurveyResource, { partial: true, deep: true }).mockReturnValue({
      ...serializedWithBlocks,
      blocks: [blockA, { ...blockB, id: "blk_a" }, { id: "blk_c", name: "C", elements: [] }],
    });

    const response = await call({ order: ["blk_c", "blk_a"] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("stored_survey_invalid");
    expect(body.invalid_params[0]).toMatchObject({ name: "blocks.1.id", code: "duplicate_identifier" });
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("rejects a stale precondition even when the order would not change anything", async () => {
    // RFC 9110 evaluates the precondition before the method. Short-circuiting the no-op write first
    // would answer a caller whose view is out of date with 200, which reads as confirmation that
    // nothing moved — the precise false reassurance the precondition exists to prevent.
    const response = await call({
      order: ["blk_a", "blk_b"],
      expectedUpdatedAt: "2020-01-01T00:00:00.000Z",
    });

    expect(response.status).toBe(409);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("rejects an order that is not a permutation", async () => {
    const response = await call({ order: ["blk_a"] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.invalid_params).toEqual([
      expect.objectContaining({ name: "order", code: "missing_required_field", missingId: "blk_b" }),
    ]);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("returns 400 when the body is malformed", async () => {
    const response = await call({ order: "not-an-array" });

    expect(response.status).toBe(400);
    expect(vi.mocked(getAuthorizedV3Survey)).not.toHaveBeenCalled();
  });
});

describe("listV3Surveys visibility (ENG-3282)", () => {
  const enforcedMember = {
    actorContext: { enforced: true, isOrganizationAdmin: false, kind: "user", userId: "user_1" },
    gates: { entitled: true, ready: true },
  };

  beforeEach(() => {
    vi.resetAllMocks();
    mockListQuery();
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(authResult);
    vi.mocked(getSurveyCount).mockResolvedValue(2);
    vi.mocked(getWorkspaceSurveyCount).mockResolvedValue(2);
    vi.mocked(serializeV3SurveyListItem).mockImplementation(
      (row) => ({ id: row.id }) as ReturnType<typeof serializeV3SurveyListItem>
    );
  });

  afterEach(() => {
    visibilityOverride.context = null;
  });

  test("scopes the page and both counts with the caller's context", async () => {
    visibilityOverride.context = enforcedMember;
    mockListQuery({ visibilityFilter: { visibility: ["restricted"] } });
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [],
      nextCursor: null,
    });
    vi.mocked(filterReadableSurveyIds).mockResolvedValue(new Set());

    await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication: sessionAuthentication,
      requestId,
      instance,
    });

    expect(getSurveyListPage).toHaveBeenCalledWith(
      workspaceId,
      expect.objectContaining({
        actorContext: enforcedMember.actorContext,
        visibilityFilter: { visibility: ["restricted"] },
      })
    );
    expect(getSurveyCount).toHaveBeenCalledWith(workspaceId, {}, enforcedMember.actorContext, {
      visibility: ["restricted"],
    });
    expect(getWorkspaceSurveyCount).toHaveBeenCalledWith(workspaceId, enforcedMember.actorContext);
  });

  test("drops and counts a row the graph denies even though the SQL predicate admitted it", async () => {
    visibilityOverride.context = enforcedMember;
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [{ id: "survey_ok" }, { id: "survey_leak" }],
      nextCursor: null,
    });
    vi.mocked(filterReadableSurveyIds).mockResolvedValue(new Set(["survey_ok"]));

    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication: sessionAuthentication,
      requestId,
      instance,
    });

    expect(filterReadableSurveyIds).toHaveBeenCalledWith({ type: "user", id: "user_1" }, [
      "survey_ok",
      "survey_leak",
    ]);
    expect(recordSurveyListPredicateMismatch).toHaveBeenCalledWith(1);
    expect((await readJson(response)).data).toEqual([{ id: "survey_ok" }]);
  });

  test("confirms only settled rows against the graph: a pending one is decided from PostgreSQL", async () => {
    visibilityOverride.context = enforcedMember;
    const settled = { visibilityProjectedVersion: 1, visibilityVersion: 1 };
    vi.mocked(getSurveyListPage).mockResolvedValue({
      surveys: [
        { id: "survey_ok", ...settled },
        // Just created: its initial projection, so the graph holds nothing for it yet.
        { id: "survey_fresh", visibilityProjectedVersion: -1, visibilityVersion: 0 },
        { id: "survey_leak", ...settled },
      ],
      nextCursor: null,
    } as never);
    vi.mocked(filterReadableSurveyIds).mockResolvedValue(new Set(["survey_ok"]));

    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication: sessionAuthentication,
      requestId,
      instance,
    });

    expect(filterReadableSurveyIds).toHaveBeenCalledWith({ type: "user", id: "user_1" }, [
      "survey_ok",
      "survey_leak",
    ]);
    expect(recordSurveyListPredicateMismatch).toHaveBeenCalledWith(1);
    expect((await readJson(response)).data).toEqual([{ id: "survey_ok" }, { id: "survey_fresh" }]);
  });

  test("skips the bulk check entirely while visibility is not enforced", async () => {
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [{ id: "survey_ok" }],
      nextCursor: null,
    });

    await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });

    expect(filterReadableSurveyIds).not.toHaveBeenCalled();
  });

  test("refuses the owner filter for an API key with 400", async () => {
    mockListQuery({ visibilityFilter: { owner: ["me"] } });

    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(400);
    expect((await readJson(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "filter[owner][in]" }),
    ]);
    expect(getSurveyListPage).not.toHaveBeenCalled();
  });
});
