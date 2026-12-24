import {
  mockBatchDelete,
  mockDelete,
  mockDispatch,
  mockGetWorkspaceId,
  mockListRefs,
  mockRefuse,
  mockRequireAccess,
  mockSetOutcome,
  params,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { applyV3OperationRateLimit } from "@/app/api/v3/lib/operation-rate-limit";
import { problemForbidden, problemTooManyRequests } from "@/app/api/v3/lib/response";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { batchDeleteV3Responses, batchSetV3ResponsesOutcome, deleteV3Response } from "./operations";

const wire = async (res: Response) => ({
  status: res.status,
  headers: Object.fromEntries([...res.headers.entries()].sort(([a], [b]) => a.localeCompare(b))),
  body: res.status === 204 ? null : await res.json(),
});

const DELETED_ROW = {
  id: "clrsaaaaaaaaaaaaaaaaaaaa",
  finished: true,
  surveyId: "svy_1",
  data: { q1: "answer" },
} as never;

describe("deleteV3Response", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAccess.mockResolvedValue({ workspaceId: "ws_1", organizationId: "org_1" });
    mockDelete.mockResolvedValue(DELETED_ROW);
  });

  test("deletes and answers 204 with no body", async () => {
    mockGetWorkspaceId.mockResolvedValue("ws_1");

    const response = await deleteV3Response(params);

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(mockDelete).toHaveBeenCalledWith(params.responseId, { workspaceId: "ws_1" });
  });

  test("requires `manage`, not `readWrite`", async () => {
    mockGetWorkspaceId.mockResolvedValue("ws_1");

    await deleteV3Response(params);

    expect(mockRequireAccess).toHaveBeenCalledWith(
      params.authentication,
      "ws_1",
      "manage",
      params.requestId,
      params.instance
    );
  });

  /**
   * The anti-enumeration property, and the reason it is asserted as body equality rather than matching
   * status codes: two 403s differing by one word in `detail` still tell a caller which ids exist.
   *
   * Three routes have to converge on the identical body — a response that does not exist, one in another
   * workspace (the authorization refusal), and one deleted between the scope lookup and the delete
   * (P2025, which the service turns into `ResourceNotFoundError`).
   */
  test("a missing, a forbidden and a raced response are byte-identical", async () => {
    mockGetWorkspaceId.mockResolvedValue(null);
    const missing = await wire(await deleteV3Response(params));

    mockGetWorkspaceId.mockResolvedValue("ws_1");
    mockRequireAccess.mockResolvedValue(problemForbidden(params.requestId, undefined, params.instance));
    const forbidden = await wire(await deleteV3Response(params));

    mockRequireAccess.mockResolvedValue({ workspaceId: "ws_1", organizationId: "org_1" });
    mockDelete.mockRejectedValue(new ResourceNotFoundError("Response", null));
    const raced = await wire(await deleteV3Response(params));

    expect(missing.status).toBe(403);
    expect(missing).toStrictEqual(forbidden);
    expect(raced).toStrictEqual(forbidden);
  });

  /**
   * `instance` is the request URI, so it echoes the id the caller already sent — that is RFC 9457 and no
   * disclosure. What must not happen is the id appearing in `detail`, where it would differ between a
   * missing and a forbidden response and become the oracle the 403 exists to prevent.
   */
  test("never names the response outside the request URI it was given", async () => {
    mockGetWorkspaceId.mockResolvedValue(null);

    const body = await (await deleteV3Response(params)).json();

    expect(body.detail).not.toContain(params.responseId);
    expect(body.title).not.toContain(params.responseId);
    expect(body.instance).toBe(params.instance);
  });

  test("returns a problem response rather than throwing, since MCP calls this without a wrapper", async () => {
    mockGetWorkspaceId.mockResolvedValue("ws_1");
    mockDelete.mockRejectedValue(new Error("something unexpected"));

    const response = await deleteV3Response(params);

    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("something unexpected");
  });

  test("records the target on the audit log", async () => {
    mockGetWorkspaceId.mockResolvedValue("ws_1");
    const auditLog = {} as never;

    await deleteV3Response({ ...params, auditLog });

    expect(auditLog).toMatchObject({ targetId: params.responseId, organizationId: "org_1" });
  });

  /**
   * The row is gone after this, so the audit event is the only remaining record of what was destroyed —
   * and the audit store is not where respondent answers belong (ENG-2873). So `oldObject` says which
   * response, whose, and how much it held, never what it held: the field names of `data` are recorded,
   * the values are not.
   */
  test("records the deleted response's identity and shape as oldObject, never its answers", async () => {
    mockGetWorkspaceId.mockResolvedValue("ws_1");
    const auditLog = {} as { oldObject?: Record<string, unknown> };

    await deleteV3Response({ ...params, auditLog: auditLog as never });

    expect(auditLog.oldObject).toMatchObject({
      id: "clrsaaaaaaaaaaaaaaaaaaaa",
      surveyId: "svy_1",
      finished: true,
      answerFieldNames: ["q1"],
      answerCount: 1,
      variableFieldNames: [],
      variableCount: 0,
    });
    expect(auditLog.oldObject).not.toHaveProperty("data");
    // The fixture's one answer is the string "answer"; the key names carry the same word, so match the
    // quoted value rather than the bare word.
    expect(JSON.stringify(auditLog.oldObject)).not.toContain('"answer"');
  });

  test("records no oldObject when the delete never happened", async () => {
    mockGetWorkspaceId.mockResolvedValue(null);
    const auditLog = {} as never;

    await deleteV3Response({ ...params, auditLog });

    expect(auditLog).not.toHaveProperty("oldObject");
  });
});

describe("batchDeleteV3Responses", () => {
  const batchParams = {
    workspaceId: "clsww11111111111111111111",
    ids: ["clrsaaaaaaaaaaaaaaaaaaaa", "clrsbbbbbbbbbbbbbbbbbbbb"],
    authentication: { apiKeyId: "key_1", workspacePermissions: [] } as never,
    requestId: "req_1",
    instance: "/api/v3/responses/batch-delete",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAccess.mockResolvedValue({ organizationId: "org_1", workspaceId: batchParams.workspaceId });
    mockBatchDelete.mockResolvedValue({ deleted: 2, deletedIds: batchParams.ids });
  });

  /**
   * `manage`, not `write` — the same permission the single delete takes, and the reason a read-write
   * key cannot erase a hundred responses in one call.
   */
  test("requires manage on the supplied workspace", async () => {
    await batchDeleteV3Responses(batchParams);

    expect(mockRequireAccess).toHaveBeenCalledWith(
      batchParams.authentication,
      batchParams.workspaceId,
      "manage",
      batchParams.requestId,
      batchParams.instance
    );
  });

  /**
   * The scope is authorized and then handed to the service unchanged. If these two could differ, a
   * caller could pass a workspace it holds and ids it does not — which is the cross-tenant delete the
   * single-response path avoids by deriving the scope instead.
   */
  test("filters by exactly the workspace it authorized against", async () => {
    await batchDeleteV3Responses(batchParams);

    expect(mockBatchDelete).toHaveBeenCalledWith(batchParams.ids, {
      visibleSurveyWhere: {},
      workspaceId: batchParams.workspaceId,
    });
  });

  test("refuses without touching the data when access is denied", async () => {
    mockRequireAccess.mockResolvedValue(problemForbidden("req_1", undefined, batchParams.instance));

    const response = await batchDeleteV3Responses(batchParams);

    expect(response.status).toBe(403);
    expect(mockBatchDelete).not.toHaveBeenCalled();
  });

  test("returns the count the service reported", async () => {
    const { status, body } = await wire(await batchDeleteV3Responses(batchParams));

    expect(status).toBe(200);
    expect(body).toStrictEqual({ data: { deleted: 2 } });
  });

  /**
   * A shortfall is the documented outcome of scope-filtering, not a failure: ids already gone or
   * belonging to another workspace are simply not counted. Zero is a 200 like any other.
   */
  test("reports a shortfall as success, including zero", async () => {
    mockBatchDelete.mockResolvedValue({ deleted: 0, deletedIds: [] });

    const { status, body } = await wire(await batchDeleteV3Responses(batchParams));

    expect(status).toBe(200);
    expect(body).toStrictEqual({ data: { deleted: 0 } });
  });

  test("records the ids it destroyed on the audit log, with both counts", async () => {
    const auditLog = {} as never;

    await batchDeleteV3Responses({ ...batchParams, auditLog });

    expect(auditLog).toMatchObject({
      organizationId: "org_1",
      oldObject: {
        workspaceId: batchParams.workspaceId,
        requested: 2,
        deleted: 2,
        responseIds: batchParams.ids,
      },
    });
  });

  test("returns a problem response rather than throwing, since MCP calls this without a wrapper", async () => {
    mockBatchDelete.mockRejectedValue(new Error("something unexpected"));

    const response = await batchDeleteV3Responses(batchParams);

    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("something unexpected");
  });
});

describe("batchSetV3ResponsesOutcome", () => {
  const SURVEY_A = "clsvaaaaaaaaaaaaaaaaaaaa";
  const SURVEY_B = "clsvbbbbbbbbbbbbbbbbbbbb";
  const IDS = ["clrsaaaaaaaaaaaaaaaaaaaa", "clrsbbbbbbbbbbbbbbbbbbbb", "clrscccccccccccccccccccc"];
  const batchParams = {
    workspaceId: "clsww11111111111111111111",
    ids: IDS,
    outcome: "lowQuality" as const,
    authentication: { apiKeyId: "key_1", workspacePermissions: [] } as never,
    requestId: "req_1",
    instance: "/api/v3/responses/batch-outcome",
  };
  const refs = [
    { id: IDS[0], surveyId: SURVEY_A },
    { id: IDS[1], surveyId: SURVEY_A },
    { id: IDS[2], surveyId: SURVEY_B },
  ];
  const changes = refs.map((ref) => ({ ...ref, previous: null }));
  const rows = refs.map((ref) => ({ id: ref.id, surveyId: ref.surveyId }));

  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAccess.mockResolvedValue({ organizationId: "org_1", workspaceId: batchParams.workspaceId });
    mockRefuse.mockResolvedValue(null);
    mockListRefs.mockResolvedValue(refs);
    mockSetOutcome.mockResolvedValue({ matched: 3, changes, rows });
    mockDispatch.mockResolvedValue(undefined);
  });

  /**
   * The state-mutation budget, not the shared v3 default: one call fans out to a hundred pipeline
   * events. Charged by the operation, so the `set_responses_outcome` MCP tool spends from it as well.
   */
  test("charges the v3 state-mutation budget", async () => {
    await batchSetV3ResponsesOutcome(batchParams);

    expect(applyV3OperationRateLimit).toHaveBeenCalledWith({
      config: rateLimitConfigs.api.v3StateMutation,
      authentication: batchParams.authentication,
      requestId: batchParams.requestId,
      instance: batchParams.instance,
    });
  });

  test("answers 429 and writes nothing when the budget is spent", async () => {
    vi.mocked(applyV3OperationRateLimit).mockResolvedValueOnce(
      problemTooManyRequests("req_1", "Rate limit exceeded", 30, batchParams.instance)
    );

    const response = await batchSetV3ResponsesOutcome(batchParams);

    expect(response.status).toBe(429);
    expect(mockRequireAccess).not.toHaveBeenCalled();
    expect(mockSetOutcome).not.toHaveBeenCalled();
  });

  /** `readWrite`, like the single PATCH — not the `manage` a batch delete needs. */
  test("requires readWrite on the supplied workspace", async () => {
    await batchSetV3ResponsesOutcome(batchParams);

    expect(mockRequireAccess).toHaveBeenCalledWith(
      batchParams.authentication,
      batchParams.workspaceId,
      "readWrite",
      batchParams.requestId,
      batchParams.instance
    );
  });

  test("refuses without reading or writing when workspace access is denied", async () => {
    mockRequireAccess.mockResolvedValue(problemForbidden("req_1", undefined, batchParams.instance));

    const response = await batchSetV3ResponsesOutcome(batchParams);

    expect(response.status).toBe(403);
    expect(mockListRefs).not.toHaveBeenCalled();
    expect(mockSetOutcome).not.toHaveBeenCalled();
  });

  /**
   * `response.write` is what a read-only seat lacks. Responses follow their survey, so one check per
   * distinct survey covers every response in it — a hundred responses of one survey cost one check.
   */
  test("checks response.write once per distinct survey", async () => {
    await batchSetV3ResponsesOutcome(batchParams);

    expect(mockRefuse).toHaveBeenCalledTimes(2);
    expect(mockRefuse).toHaveBeenCalledWith(
      batchParams.authentication,
      "response.write",
      { type: "response", id: IDS[0] },
      "req_1",
      batchParams.instance
    );
    expect(mockRefuse).toHaveBeenCalledWith(
      batchParams.authentication,
      "response.write",
      { type: "response", id: IDS[2] },
      "req_1",
      batchParams.instance
    );
  });

  test("one survey the caller may not write refuses the whole batch and changes nothing", async () => {
    mockRefuse.mockResolvedValueOnce(null).mockResolvedValueOnce(problemForbidden("req_1"));

    const response = await batchSetV3ResponsesOutcome(batchParams);

    expect(response.status).toBe(403);
    expect(mockSetOutcome).not.toHaveBeenCalled();
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  test("filters by exactly the workspace it authorized against", async () => {
    await batchSetV3ResponsesOutcome(batchParams);

    expect(mockSetOutcome).toHaveBeenCalledWith(IDS, "lowQuality", {
      visibleSurveyWhere: {},
      workspaceId: batchParams.workspaceId,
    });
  });

  test("reports the responses in scope as updated", async () => {
    const { status, body } = await wire(await batchSetV3ResponsesOutcome(batchParams));

    expect(status).toBe(200);
    expect(body).toStrictEqual({ data: { updated: 3 } });
  });

  test("ids that match nothing are a 200 with zero, and nothing is authorized or written", async () => {
    mockListRefs.mockResolvedValue([]);
    mockSetOutcome.mockResolvedValue({ matched: 0, changes: [], rows: [] });

    const { status, body } = await wire(await batchSetV3ResponsesOutcome(batchParams));

    expect(status).toBe(200);
    expect(body).toStrictEqual({ data: { updated: 0 } });
    expect(mockRefuse).not.toHaveBeenCalled();
  });

  test.each(["lowQuality", null] as const)(
    "sends responseUpdated for each changed response (%s)",
    async (outcome) => {
      await batchSetV3ResponsesOutcome({ ...batchParams, outcome });

      expect(mockDispatch).toHaveBeenCalledTimes(3);
      expect(mockDispatch).toHaveBeenCalledWith({
        event: "responseUpdated",
        workspaceId: batchParams.workspaceId,
        surveyId: SURVEY_B,
        response: rows[2],
        alsoFinished: false,
      });
    }
  );

  test("a response that already carried the outcome sends nothing", async () => {
    mockSetOutcome.mockResolvedValue({ matched: 3, changes: [], rows: [] });

    await batchSetV3ResponsesOutcome(batchParams);

    expect(mockDispatch).not.toHaveBeenCalled();
  });

  test("audits old and new outcome, by id", async () => {
    const auditLog = {} as never;
    mockSetOutcome.mockResolvedValue({
      matched: 3,
      changes: [{ ...changes[0], previous: "lowQuality" }, changes[1], changes[2]],
      rows,
    });

    await batchSetV3ResponsesOutcome({ ...batchParams, outcome: null, auditLog });

    expect(auditLog).toMatchObject({
      organizationId: "org_1",
      oldObject: {
        workspaceId: batchParams.workspaceId,
        requested: 3,
        responses: [
          { id: IDS[0], outcome: "lowQuality" },
          { id: IDS[1], outcome: null },
          { id: IDS[2], outcome: null },
        ],
      },
      newObject: { outcome: null, updated: 3, responseIds: IDS },
    });
  });

  test("returns a problem response rather than throwing, since MCP calls this without a wrapper", async () => {
    mockSetOutcome.mockRejectedValue(new Error("something unexpected"));

    const response = await batchSetV3ResponsesOutcome(batchParams);

    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("something unexpected");
  });
});
