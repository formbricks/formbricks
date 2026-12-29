import {
  VISIBILITY_CONTEXT,
  authResult,
  authentication,
  instance,
  mockListQuery,
  requestId,
  serializedSurvey,
  sessionAuthentication,
  survey,
  visibilityOverride,
  workspaceId,
} from "./__mocks__/operations-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DatabaseError, ResourceNotFoundError, TooManyRequestsError } from "@formbricks/types/errors";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { problemForbidden } from "@/app/api/v3/lib/response";
import { readJson } from "@/app/api/v3/lib/test-utils";
import { recordSurveyListPredicateMismatch } from "@/lib/authorization/metrics";
import { filterReadableSurveyIds, filterWritableSurveyIds } from "@/lib/authorization/resource-list";
import { getSurveysWithCustomCssAndOwnerName } from "@/lib/survey/service";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { buildVisibleSurveyWhere } from "@/lib/survey/visibility/predicate";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { getSurveyCount, getWorkspaceSurveyCount } from "@/modules/survey/list/lib/survey";
import { getSurveyListPage } from "@/modules/survey/list/lib/survey-page";
import { parseV3SurveysListQuery } from "../parse-v3-surveys-list-query";
import {
  V3SurveyUnsupportedShapeError,
  serializeV3SurveyFullListItem,
  serializeV3SurveyListItem,
} from "../serializers";
import { listV3Surveys } from "./operations";

describe("listV3Surveys", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockListQuery();
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(authResult);
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [survey],
      nextCursor: "cursor_next",
    });
    vi.mocked(getSurveyCount).mockResolvedValue(7);
    vi.mocked(getWorkspaceSurveyCount).mockResolvedValue(9);
    vi.mocked(serializeV3SurveyListItem, { partial: true, deep: true }).mockReturnValue(serializedSurvey);
  });

  test("returns a serialized paginated survey list", async () => {
    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect(vi.mocked(requireV3WorkspaceAccess)).toHaveBeenCalledWith(
      authentication,
      workspaceId,
      "read",
      requestId,
      instance
    );
    expect(vi.mocked(getSurveyListPage)).toHaveBeenCalledWith(workspaceId, {
      limit: 20,
      cursor: null,
      sortBy: undefined,
      filterCriteria: {},
      actorContext: VISIBILITY_CONTEXT.actorContext,
      visibilityFilter: {},
    });
    expect(await readJson(response)).toEqual({
      data: [serializedSurvey],
      meta: { limit: 20, nextCursor: "cursor_next", totalCount: 7, workspaceSurveyCount: 9 },
    });
  });

  test("applies the single-use and PIN filters to the page and its total alike", async () => {
    const filterCriteria = { type: ["app", "link"], singleUse: false, pinProtected: false };
    mockListQuery({ filterCriteria });

    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect(vi.mocked(getSurveyListPage)).toHaveBeenCalledWith(
      workspaceId,
      expect.objectContaining({ filterCriteria })
    );
    expect(vi.mocked(getSurveyCount)).toHaveBeenCalledWith(
      workspaceId,
      filterCriteria,
      VISIBILITY_CONTEXT.actorContext,
      {}
    );
  });

  test("reports an empty workspace when it holds no survey at all", async () => {
    vi.mocked(getWorkspaceSurveyCount).mockResolvedValue(0);

    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });

    expect((await readJson(response)).meta?.workspaceSurveyCount).toBe(0);
  });

  test("skips both counts when they are not requested", async () => {
    mockListQuery({ includeTotalCount: false });

    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect(vi.mocked(getSurveyCount)).not.toHaveBeenCalled();
    expect(vi.mocked(getWorkspaceSurveyCount)).not.toHaveBeenCalled();
    const body = await readJson(response);
    expect(body.meta?.totalCount).toBeNull();
    expect(body.meta?.workspaceSurveyCount).toBeNull();
  });

  test("returns bad request for invalid query parameters", async () => {
    vi.mocked(parseV3SurveysListQuery, { partial: true, deep: true }).mockReturnValue({
      ok: false,
      invalid_params: [{ name: "workspaceId", reason: "Required" }],
    });

    const response = await listV3Surveys({
      searchParams: new URLSearchParams(),
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(400);
    expect((await readJson(response)).invalid_params).toEqual([{ name: "workspaceId", reason: "Required" }]);
  });

  test("returns authorization responses from workspace access", async () => {
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(problemForbidden(requestId, "nope", instance));

    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
    expect(vi.mocked(getSurveyListPage)).not.toHaveBeenCalled();
  });

  test("maps resource and database failures to v3 problem responses", async () => {
    vi.mocked(getSurveyListPage).mockRejectedValueOnce(new ResourceNotFoundError("Workspace", workspaceId));

    const forbidden = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });
    expect(forbidden.status).toBe(403);

    vi.mocked(getSurveyListPage).mockRejectedValueOnce(new DatabaseError("db down"));
    const internal = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });
    expect(internal.status).toBe(500);
  });
});

describe("listV3Surveys view=full (ENG-6861)", () => {
  const enforcedMember = {
    actorContext: { enforced: true, isOrganizationAdmin: false, kind: "user", userId: "user_1" },
    gates: { entitled: true, ready: true },
  };
  const settled = { visibilityProjectedVersion: 1, visibilityVersion: 1 };
  const list = () =>
    listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId, view: "full" }),
      authentication: sessionAuthentication,
      requestId,
      instance,
    });

  beforeEach(() => {
    vi.resetAllMocks();
    mockListQuery({ view: "full" });
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(authResult);
    vi.mocked(getSurveyCount).mockResolvedValue(3);
    vi.mocked(getWorkspaceSurveyCount).mockResolvedValue(3);
    vi.mocked(serializeV3SurveyFullListItem, { partial: true, deep: true }).mockImplementation(
      (row, document) => ({ id: row.id, documentName: document.survey.name })
    );
  });

  afterEach(() => {
    visibilityOverride.context = null;
  });

  test("reads the page's documents in one query and keeps the page order", async () => {
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [{ id: "survey_b" }, { id: "survey_a" }],
      nextCursor: "cursor_next",
    });
    vi.mocked(getSurveysWithCustomCssAndOwnerName, { partial: true, deep: true }).mockResolvedValue([
      { survey: { id: "survey_a", name: "A", questions: [] }, ownerName: null },
      { survey: { id: "survey_b", name: "B", questions: [] }, ownerName: null },
    ]);

    const response = await list();

    expect(response.status).toBe(200);
    expect(getSurveysWithCustomCssAndOwnerName).toHaveBeenCalledTimes(1);
    expect(getSurveysWithCustomCssAndOwnerName).toHaveBeenCalledWith(
      workspaceId,
      ["survey_b", "survey_a"],
      buildVisibleSurveyWhere(VISIBILITY_CONTEXT.actorContext as TSurveyActorContext)
    );
    expect(serializeV3SurveyListItem).not.toHaveBeenCalled();
    expect(await readJson(response)).toEqual({
      data: [
        { id: "survey_b", documentName: "B" },
        { id: "survey_a", documentName: "A" },
      ],
      meta: {
        limit: 20,
        nextCursor: "cursor_next",
        totalCount: 3,
        workspaceSurveyCount: 3,
        unsupportedSurveyIds: [],
      },
    });
  });

  test("reads documents only for the rows the graph confirmed", async () => {
    visibilityOverride.context = enforcedMember;
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [
        { id: "survey_ok", ...settled },
        { id: "survey_leak", ...settled },
      ],
      nextCursor: null,
    });
    vi.mocked(filterReadableSurveyIds).mockResolvedValue(new Set(["survey_ok"]));
    vi.mocked(getSurveysWithCustomCssAndOwnerName, { partial: true, deep: true }).mockResolvedValue([
      { survey: { id: "survey_ok", name: "OK" }, ownerName: null },
    ]);

    const response = await list();

    // The visibility clause is applied again to the document read, so a survey restricted since the
    // page was read is not served whole.
    expect(getSurveysWithCustomCssAndOwnerName).toHaveBeenCalledWith(
      workspaceId,
      ["survey_ok"],
      buildVisibleSurveyWhere(enforcedMember.actorContext as TSurveyActorContext)
    );
    expect((await readJson(response)).data).toEqual([{ id: "survey_ok", documentName: "OK" }]);
  });

  test("drops a survey deleted between the page and the document read", async () => {
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [{ id: "survey_kept" }, { id: "survey_gone" }],
      nextCursor: null,
    });
    vi.mocked(getSurveysWithCustomCssAndOwnerName, { partial: true, deep: true }).mockResolvedValue([
      { survey: { id: "survey_kept", name: "Kept" }, ownerName: null },
    ]);

    const body = await readJson(await list());

    expect(body.data).toEqual([{ id: "survey_kept", documentName: "Kept" }]);
    expect(body.meta?.unsupportedSurveyIds).toEqual([]);
  });

  test("reports a legacy question-based survey in meta instead of failing the page", async () => {
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [{ id: "survey_legacy" }, { id: "survey_blocks" }],
      nextCursor: "cursor_next",
    });
    vi.mocked(getSurveysWithCustomCssAndOwnerName, { partial: true, deep: true }).mockResolvedValue([
      { survey: { id: "survey_legacy", name: "Legacy" }, ownerName: null },
      { survey: { id: "survey_blocks", name: "Blocks" }, ownerName: null },
    ]);
    vi.mocked(serializeV3SurveyFullListItem, { partial: true, deep: true }).mockImplementation(
      (row, document) => {
        if (row.id === "survey_legacy") throw new V3SurveyUnsupportedShapeError("legacy");
        return { id: row.id, documentName: document.survey.name };
      }
    );

    const response = await list();

    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.data).toEqual([{ id: "survey_blocks", documentName: "Blocks" }]);
    expect(body.meta).toMatchObject({ nextCursor: "cursor_next", unsupportedSurveyIds: ["survey_legacy"] });
  });

  test("does not swallow other serialization failures", async () => {
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [{ id: "survey_1" }],
      nextCursor: null,
    });
    vi.mocked(getSurveysWithCustomCssAndOwnerName, { partial: true, deep: true }).mockResolvedValue([
      { survey: { id: "survey_1", name: "One" }, ownerName: null },
    ]);
    vi.mocked(serializeV3SurveyFullListItem).mockImplementation(() => {
      throw new Error("boom");
    });

    expect((await list()).status).toBe(500);
  });

  test("an empty page answers an empty full page", async () => {
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [],
      nextCursor: null,
    });
    vi.mocked(getSurveysWithCustomCssAndOwnerName).mockResolvedValue([]);

    const body = await readJson(await list());

    expect(body.data).toEqual([]);
    expect(body.meta?.unsupportedSurveyIds).toEqual([]);
  });

  test("draws a full page from its own rate limit as well", async () => {
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [],
      nextCursor: null,
    });
    vi.mocked(getSurveysWithCustomCssAndOwnerName).mockResolvedValue([]);

    expect((await list()).status).toBe(200);
    expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3SurveysFullList, "user_1");

    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Slow down", 30));
    const limited = await list();

    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("30");
    expect(getSurveyListPage).toHaveBeenCalledTimes(1);
  });

  test("the summary view reads no documents and adds nothing to meta", async () => {
    mockListQuery({ view: "summary" });
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [{ id: "survey_1" }],
      nextCursor: null,
    });
    vi.mocked(serializeV3SurveyListItem).mockImplementation(
      (row) => ({ id: row.id }) as ReturnType<typeof serializeV3SurveyListItem>
    );

    const body = await readJson(await list());

    expect(getSurveysWithCustomCssAndOwnerName).not.toHaveBeenCalled();
    expect(applyRateLimit).not.toHaveBeenCalledWith(
      rateLimitConfigs.api.v3SurveysFullList,
      expect.anything()
    );
    expect(body.meta).not.toHaveProperty("unsupportedSurveyIds");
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

  test("says what the caller can do with each survey shared with them, and asks for no other", async () => {
    visibilityOverride.context = enforcedMember;
    const settled = { visibility: "restricted", visibilityProjectedVersion: 1, visibilityVersion: 1 };
    vi.mocked(getSurveyListPage).mockResolvedValue({
      surveys: [
        { id: "shared_read", ownerId: "user_2", ...settled },
        { id: "shared_write", ownerId: "user_2", ...settled },
        { id: "own", ownerId: "user_1", ...settled },
        { id: "workspace", ownerId: "user_2", ...settled, visibility: "workspace" },
      ],
      nextCursor: null,
    } as never);
    vi.mocked(filterReadableSurveyIds).mockImplementation((_actor, ids) => Promise.resolve(new Set(ids)));
    vi.mocked(filterWritableSurveyIds).mockResolvedValue(new Set(["shared_write"]));
    vi.mocked(serializeV3SurveyListItem).mockImplementation(
      ({ id, collaboratorPermission }) =>
        ({ id, collaboratorPermission }) as ReturnType<typeof serializeV3SurveyListItem>
    );

    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication: sessionAuthentication,
      requestId,
      instance,
    });

    expect(filterWritableSurveyIds).toHaveBeenCalledWith({ type: "user", id: "user_1" }, [
      "shared_read",
      "shared_write",
    ]);
    expect((await readJson(response)).data).toEqual([
      { id: "shared_read", collaboratorPermission: "read" },
      { id: "shared_write", collaboratorPermission: "write" },
      { id: "own" },
      { id: "workspace" },
    ]);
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
