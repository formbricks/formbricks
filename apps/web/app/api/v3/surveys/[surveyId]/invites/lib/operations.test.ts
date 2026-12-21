import { beforeEach, describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { queueV3AuditLog } from "@/app/api/v3/lib/audit";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { can } from "@/lib/authorization";
import {
  applyRateLimit,
  reserveRateLimitUsage,
  settleRateLimitUsage,
} from "@/modules/core/rate-limit/helpers";
import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";
import {
  deleteSurveyInvite,
  revokeSurveyInvite,
  updateSurveyInvite,
} from "@/modules/survey-invites/lib/changes";
import { listSurveyInvites } from "@/modules/survey-invites/lib/list";
import {
  type TSurveyInviteRecord,
  type TSurveyInviteSurvey,
  createSurveyInvites,
  getSurveyInvite,
  getSurveyInviteSurvey,
} from "@/modules/survey-invites/lib/service";
import {
  createV3SurveyInvites,
  deleteV3SurveyInvite,
  getV3SurveyInvite,
  listV3SurveyInvites,
  revokeV3SurveyInvite,
  updateV3SurveyInvite,
} from "./operations";

/**
 * The operations decide who may act, which refusal each module result becomes, what the response carries
 * (the link only for a writer) and what the audit event records. The survey invites module, the workspace
 * gate, the permission engine and the limiter are mocked at their boundaries; which rows a write leaves is
 * `invites.integration.test.ts`'s subject.
 */

vi.mock("server-only", () => ({}));
// The list fingerprints its filters; `vitestSetup.ts` replaces `createHash` with a stub `.update()` can't run.
vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

vi.mock("@formbricks/logger", () => ({
  logger: { withContext: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }) },
}));
vi.mock("@/app/api/v3/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/api/v3/lib/auth")>()),
  requireV3WorkspaceAccess: vi.fn(),
}));
vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn(),
  applyIPRateLimit: vi.fn(),
  reserveRateLimitUsage: vi.fn(),
  settleRateLimitUsage: vi.fn(),
}));
vi.mock("@/modules/core/rate-limit/in-flight", () => ({
  acquireInFlightSlot: vi.fn(),
  releaseInFlightSlot: vi.fn(),
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: vi.fn() }));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: (action: string, targetType: string) => ({ action, targetType }),
}));
vi.mock("@/modules/survey-invites/lib/service", () => ({
  getSurveyInviteSurvey: vi.fn(),
  getSurveyInvite: vi.fn(),
  createSurveyInvites: vi.fn(),
}));
vi.mock("@/modules/survey-invites/lib/changes", () => ({
  updateSurveyInvite: vi.fn(),
  revokeSurveyInvite: vi.fn(),
  deleteSurveyInvite: vi.fn(),
}));
vi.mock("@/modules/survey-invites/lib/list", () => ({ listSurveyInvites: vi.fn() }));
vi.mock("@/modules/survey-invites/lib/token", () => ({
  buildSurveyInviteLink: (tokenEncrypted: string) => `https://surveys.example.com/i/${tokenEncrypted}`,
}));

const { requireV3WorkspaceAccess } = await import("@/app/api/v3/lib/auth");

const SURVEY_ID = "clsurvey0000000000000000a";
const INVITE_ID = "clinvite00000000000000000";
const WORKSPACE_ID = "clworkspace0000000000000a";

const SURVEY: TSurveyInviteSurvey = {
  id: SURVEY_ID,
  workspaceId: WORKSPACE_ID,
  type: "link",
  archived: false,
  embeddedFields: [],
  elementIds: new Set(),
  surveyLinkId: "clsurveylink000000000000a",
};

const LINK_ID = "cllink0000000000000000000";

const invite = (overrides: Partial<TSurveyInviteRecord> = {}): TSurveyInviteRecord => ({
  id: INVITE_ID,
  surveyId: SURVEY_ID,
  tokenEncrypted: "token-1",
  embeddedData: { plan: "pro" },
  contactId: null,
  externalReference: "crm-1",
  expiresAt: null,
  openedAt: null,
  startedAt: null,
  completedAt: null,
  revokedAt: null,
  status: "created",
  distributionId: LINK_ID,
  source: "api",
  workflowId: null,
  createdAt: new Date("2026-05-01T08:00:00.000Z"),
  updatedAt: new Date("2026-05-01T08:00:00.000Z"),
  ...overrides,
});

const ctx = (auditLog?: TV3AuditLog) => ({
  authentication: { user: { id: "user_1" } } as never,
  requestId: "req_1",
  instance: `/api/v3/surveys/${SURVEY_ID}/invites`,
  auditLog,
});

const newAuditLog = () => ({ action: "created", targetType: "surveyInvite" }) as unknown as TV3AuditLog;

/** Whether the audit entry the operation handed back would be written, as the route wrapper decides it. */
const isAudited = async (auditLog: TV3AuditLog) => {
  vi.mocked(queueAuditEvent).mockClear();
  await queueV3AuditLog(auditLog, "req_1", { error: vi.fn() } as never);
  return vi.mocked(queueAuditEvent).mock.calls.length > 0;
};

/** The permissions the caller holds; every other check is denied. */
let granted: Set<string>;
const grant = (...actions: string[]) => {
  granted = new Set(actions);
};

const json = async (response: Response) => ({ status: response.status, body: await response.json() });

beforeEach(() => {
  vi.clearAllMocks();
  grant("workspace.read", "workspace.write", "survey.response_read", "survey.write");
  vi.mocked(can).mockImplementation((_actor, action) => Promise.resolve(granted.has(action)));
  vi.mocked(requireV3WorkspaceAccess).mockImplementation((_auth, workspaceId, level) =>
    Promise.resolve(
      granted.has(level === "read" ? "workspace.read" : "workspace.write")
        ? { workspaceId, organizationId: "org_1" }
        : Response.json({ status: 403 }, { status: 403 })
    )
  );
  vi.mocked(getSurveyInviteSurvey).mockResolvedValue(SURVEY);
  vi.mocked(applyRateLimit).mockResolvedValue(undefined as never);
  vi.mocked(reserveRateLimitUsage).mockResolvedValue({ reservation: "r1" } as never);
});

describe("who may act on a survey's invites", () => {
  const operations = {
    list: () => listV3SurveyInvites({ surveyId: SURVEY_ID, searchParams: new URLSearchParams(), ...ctx() }),
    get: () => getV3SurveyInvite({ surveyId: SURVEY_ID, inviteId: INVITE_ID, ...ctx() }),
    create: () => createV3SurveyInvites({ surveyId: SURVEY_ID, body: { invites: [{}] } as never, ...ctx() }),
    update: () => updateV3SurveyInvite({ surveyId: SURVEY_ID, inviteId: INVITE_ID, body: {}, ...ctx() }),
    revoke: () => revokeV3SurveyInvite({ surveyId: SURVEY_ID, inviteId: INVITE_ID, ...ctx() }),
    delete: () => deleteV3SurveyInvite({ surveyId: SURVEY_ID, inviteId: INVITE_ID, ...ctx() }),
  };

  test.each(Object.entries(operations))("%s answers 403 for a survey that doesn't exist", async (_, run) => {
    vi.mocked(getSurveyInviteSurvey).mockResolvedValue(null);

    expect((await run()).status).toBe(403);
    expect(requireV3WorkspaceAccess).not.toHaveBeenCalled();
  });

  test.each([
    ["list", operations.list],
    ["get", operations.get],
  ])("%s answers 403 when the caller can't read the survey's responses", async (_, run) => {
    grant("workspace.read", "workspace.write", "survey.write");

    expect((await run()).status).toBe(403);
    expect(listSurveyInvites).not.toHaveBeenCalled();
    expect(getSurveyInvite).not.toHaveBeenCalled();
  });

  test.each([
    ["create", operations.create],
    ["update", operations.update],
    ["revoke", operations.revoke],
    ["delete", operations.delete],
  ])("%s answers 403 to a caller who can read but not write the survey", async (_, run) => {
    grant("workspace.read", "workspace.write", "survey.response_read");

    expect((await run()).status).toBe(403);
    expect(createSurveyInvites).not.toHaveBeenCalled();
    expect(updateSurveyInvite).not.toHaveBeenCalled();
    expect(revokeSurveyInvite).not.toHaveBeenCalled();
    expect(deleteSurveyInvite).not.toHaveBeenCalled();
  });

  test("a write needs write on the workspace, not only on the survey", async () => {
    grant("workspace.read", "survey.response_read", "survey.write");

    expect((await operations.create()).status).toBe(403);
    expect(createSurveyInvites).not.toHaveBeenCalled();
  });

  test.each(Object.entries(operations))("%s answers 500 when a read fails unexpectedly", async (_, run) => {
    vi.mocked(getSurveyInviteSurvey).mockRejectedValue(new Error("connection reset"));

    expect((await run()).status).toBe(500);
  });
});

describe("listV3SurveyInvites", () => {
  const list = (query = "") =>
    listV3SurveyInvites({ surveyId: SURVEY_ID, searchParams: new URLSearchParams(query), ...ctx() });

  beforeEach(() => {
    vi.mocked(listSurveyInvites).mockResolvedValue({ rows: [invite()], totalCount: null });
  });

  test("returns the page with links, uncached, for a caller who can edit the survey", async () => {
    const response = await list();

    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await json(response)).toEqual({
      status: 200,
      body: {
        data: [expect.objectContaining({ id: INVITE_ID, link: "https://surveys.example.com/i/token-1" })],
        meta: { limit: 50, nextCursor: null, totalCount: null },
      },
    });
  });

  test.each([
    ["workspace", ["workspace.read", "survey.response_read", "survey.write"]],
    ["survey", ["workspace.read", "workspace.write", "survey.response_read"]],
  ])("a caller who can't write the %s gets every invite with link: null", async (_, actions) => {
    grant(...actions);

    const { body } = await json(await list());

    expect(body.data).toEqual([
      expect.objectContaining({ id: INVITE_ID, externalReference: "crm-1", link: null }),
    ]);
  });

  test("a full page carries a cursor for the next one, and the total when it was asked for", async () => {
    vi.mocked(listSurveyInvites).mockResolvedValue({
      rows: [invite({ id: "clinvitea0000000000000000" }), invite({ id: "clinviteb0000000000000000" })],
      totalCount: 7,
    });

    const { body } = await json(await list("limit=1&includeTotalCount=true"));

    expect((body.data as { id: string }[]).map((row) => row.id)).toEqual(["clinvitea0000000000000000"]);
    expect(body.meta).toEqual({ limit: 1, nextCursor: expect.any(String), totalCount: 7 });
    expect(listSurveyInvites).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 1, includeTotalCount: true })
    );
  });

  test("sorts oldest first only when asked", async () => {
    await list("sortBy=createdAt");
    await list();

    expect(vi.mocked(listSurveyInvites).mock.calls.map(([args]) => args.direction)).toEqual(["asc", "desc"]);
  });

  test("answers 400 for a malformed query and 422 for one over a limit", async () => {
    const references = Array.from({ length: 101 }, (_, i) => `filter[externalReference][in]=r${i}`).join("&");

    expect(await json(await list("limit=0"))).toMatchObject({
      status: 400,
      body: { invalid_params: [expect.objectContaining({ name: "limit" })] },
    });
    expect(await json(await list(references))).toMatchObject({
      status: 422,
      body: { invalid_params: [expect.objectContaining({ code: "limit_exceeded" })] },
    });
    expect(listSurveyInvites).not.toHaveBeenCalled();
  });

  test("a caller who can't see the survey gets 403 for a malformed query, not the 400 that would confirm it", async () => {
    grant();

    expect((await list("limit=0")).status).toBe(403);
  });
});

describe("getV3SurveyInvite", () => {
  const get = () => getV3SurveyInvite({ surveyId: SURVEY_ID, inviteId: INVITE_ID, ...ctx() });

  test("returns the invite of this survey, uncached", async () => {
    vi.mocked(getSurveyInvite).mockResolvedValue(invite());

    const response = await get();

    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await json(response)).toMatchObject({
      status: 200,
      body: { data: { id: INVITE_ID, status: "created" } },
    });
    expect(getSurveyInvite).toHaveBeenCalledWith(SURVEY_ID, INVITE_ID);
  });

  test("an unknown invite, or one of another survey, answers the same 403 as an unseen survey", async () => {
    vi.mocked(getSurveyInvite).mockResolvedValue(null);

    expect((await get()).status).toBe(403);
  });
});

describe("createV3SurveyInvites", () => {
  const rows = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ externalReference: `crm-${i}` }));
  const create = (count = 1, auditLog?: TV3AuditLog) =>
    createV3SurveyInvites({
      surveyId: SURVEY_ID,
      body: { distributionId: LINK_ID, invites: rows(count), onContactNotFound: "reject" } as never,
      ...ctx(auditLog),
    });

  test("answers 201 with each invite's link and whether it was made, and audits counts, not values", async () => {
    vi.mocked(createSurveyInvites).mockResolvedValue({
      ok: true,
      invites: [
        { invite: invite({ id: "clinvitea0000000000000000" }), created: true },
        { invite: invite({ id: "clinviteb0000000000000000", tokenEncrypted: "token-2" }), created: false },
      ],
    });
    const auditLog = newAuditLog();

    const { status, body } = await json(await create(2, auditLog));

    expect(status).toBe(201);
    expect(vi.mocked(createSurveyInvites).mock.calls[0][0].distributionId).toBe(LINK_ID);
    expect(body.data).toEqual([
      expect.objectContaining({
        id: "clinvitea0000000000000000",
        distributionId: LINK_ID,
        created: true,
        link: expect.stringContaining("/i/"),
      }),
      expect.objectContaining({
        id: "clinviteb0000000000000000",
        created: false,
        link: expect.stringContaining("/i/"),
      }),
    ]);
    expect(auditLog).toMatchObject({
      organizationId: "org_1",
      newObject: { surveyId: SURVEY_ID, distributionId: LINK_ID, requested: 2, created: 1, existing: 1 },
    });
    expect(auditLog).not.toHaveProperty("targetId");
    expect(await isAudited(auditLog)).toBe(true);
  });

  test("answers 200 when every row already existed, and a one-row call names its invite in the audit event", async () => {
    vi.mocked(createSurveyInvites).mockResolvedValue({
      ok: true,
      invites: [{ invite: invite(), created: false }],
    });
    const auditLog = newAuditLog();

    expect((await create(1, auditLog)).status).toBe(200);
    expect(auditLog).toMatchObject({ targetId: INVITE_ID, newObject: { created: 0, existing: 1 } });
  });

  test("a caller who can't write gets no links to read, so the create never reaches the module", async () => {
    grant("workspace.read", "survey.response_read");

    expect((await create()).status).toBe(403);
    expect(applyRateLimit).not.toHaveBeenCalled();
  });

  test("a call over the call budget answers 429, makes nothing and writes no audit event", async () => {
    vi.mocked(applyRateLimit).mockRejectedValue(new TooManyRequestsError("Too many calls", 30));
    const auditLog = newAuditLog();

    const response = await create(1, auditLog);

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("30");
    expect(createSurveyInvites).not.toHaveBeenCalled();
    expect(await isAudited(auditLog)).toBe(false);
  });

  test("a call over the invite budget answers 429, makes nothing and writes no audit event", async () => {
    vi.mocked(reserveRateLimitUsage).mockRejectedValue(new TooManyRequestsError("Too many invites", 12));
    const auditLog = newAuditLog();

    const response = await create(3, auditLog);

    expect(response.status).toBe(429);
    expect(reserveRateLimitUsage).toHaveBeenCalledWith(expect.anything(), "user_1", 3);
    expect(createSurveyInvites).not.toHaveBeenCalled();
    expect(await isAudited(auditLog)).toBe(false);
  });

  test("rows that were checked stay spent, made or refused; rows refused before any check are given back", async () => {
    vi.mocked(createSurveyInvites).mockResolvedValueOnce({
      ok: true,
      invites: [{ invite: invite(), created: true }],
    });
    await create(1);
    vi.mocked(createSurveyInvites).mockResolvedValueOnce({
      ok: false,
      reason: "invalid_rows",
      issues: [{ name: "invites[0].externalReference", reason: "bad" }],
    });
    await create(2);
    vi.mocked(createSurveyInvites).mockResolvedValueOnce({ ok: false, reason: "survey_not_link" });
    await create(3);

    expect(vi.mocked(settleRateLimitUsage).mock.calls.map(([, used]) => used)).toEqual([1, 2, 0]);
  });

  test.each([
    [
      "too many rows",
      { ok: false, reason: "too_many_rows", maxRows: 1000 },
      422,
      { invalid_params: [expect.objectContaining({ name: "invites", code: "limit_exceeded" })] },
    ],
    [
      "an app survey",
      { ok: false, reason: "survey_not_link" },
      422,
      { invalid_params: [expect.objectContaining({ name: "surveyId" })] },
    ],
    ["an archived survey", { ok: false, reason: "survey_archived" }, 409, { code: "survey_archived" }],
    [
      "a distribution that isn't the survey's",
      { ok: false, reason: "distribution_not_found" },
      422,
      { invalid_params: [expect.objectContaining({ name: "distributionId", code: "invalid_reference" })] },
    ],
    [
      "a distribution that isn't a Link",
      { ok: false, reason: "distribution_not_link" },
      422,
      { invalid_params: [expect.objectContaining({ name: "distributionId", code: "invalid_reference" })] },
    ],
    [
      "an archived Link",
      { ok: false, reason: "distribution_archived" },
      409,
      { code: "distribution_archived" },
    ],
    [
      "a contact without the contacts licence",
      { ok: false, reason: "contacts_not_entitled" },
      403,
      { detail: expect.stringContaining("contacts") },
    ],
    [
      "a bad row",
      {
        ok: false,
        reason: "invalid_rows",
        issues: [{ name: "invites[0].embeddedData.plan", reason: "Locked" }],
      },
      422,
      { invalid_params: [{ name: "invites[0].embeddedData.plan", reason: "Locked" }] },
    ],
  ])("refuses %s, and makes nothing", async (_, result, status, body) => {
    vi.mocked(createSurveyInvites).mockResolvedValue(result as never);
    const auditLog = newAuditLog();

    expect(await json(await create(1, auditLog))).toMatchObject({ status, body });
    expect(auditLog).not.toHaveProperty("newObject");
  });

  test("passes the entry point's row limit to the module, 1,000 unless the caller sets one", async () => {
    vi.mocked(createSurveyInvites).mockResolvedValue({
      ok: true,
      invites: [{ invite: invite(), created: true }],
    });

    await create();
    await createV3SurveyInvites({
      surveyId: SURVEY_ID,
      body: { invites: rows(1) } as never,
      maxRows: 100,
      ...ctx(),
    });

    expect(vi.mocked(createSurveyInvites).mock.calls.map(([args]) => [args.maxRows, args.source])).toEqual([
      [1000, "api"],
      [100, "api"],
    ]);
  });
});

describe("updateV3SurveyInvite", () => {
  const update = (auditLog?: TV3AuditLog) =>
    updateV3SurveyInvite({
      surveyId: SURVEY_ID,
      inviteId: INVITE_ID,
      body: { embeddedData: { plan: "team" } },
      ...ctx(auditLog),
    });

  test("returns the changed invite with its link, and audits the field names and expiry, never a value", async () => {
    vi.mocked(updateSurveyInvite).mockResolvedValue({
      ok: true,
      before: invite({ expiresAt: new Date("2026-07-01T00:00:00.000Z") }),
      invite: invite({ embeddedData: { plan: "team" }, expiresAt: null }),
      changedEmbeddedDataFields: ["plan"],
    });
    const auditLog = newAuditLog();

    expect(await json(await update(auditLog))).toMatchObject({
      status: 200,
      body: { data: { embeddedData: { plan: "team" }, link: expect.stringContaining("/i/") } },
    });
    expect(auditLog).toMatchObject({
      targetId: INVITE_ID,
      organizationId: "org_1",
      oldObject: { expiresAt: "2026-07-01T00:00:00.000Z" },
      newObject: { expiresAt: null, embeddedDataFields: ["plan"] },
    });
    expect(JSON.stringify(auditLog)).not.toContain("team");
  });

  test("an unknown invite answers 403", async () => {
    vi.mocked(updateSurveyInvite).mockResolvedValue({ ok: false, reason: "not_found" });

    expect((await update()).status).toBe(403);
  });

  test("a field that can't change in the invite's state answers 409 invalid_invite_state, naming both", async () => {
    vi.mocked(updateSurveyInvite).mockResolvedValue({
      ok: false,
      reason: "invalid_state",
      status: "opened",
      field: "embeddedData",
    });

    expect(await json(await update())).toMatchObject({
      status: 409,
      body: {
        code: "invalid_invite_state",
        detail: expect.stringContaining("This invite is opened."),
        details: { status: "opened", field: "embeddedData" },
      },
    });
  });

  test("a change the survey refuses answers 422 naming the field", async () => {
    vi.mocked(updateSurveyInvite).mockResolvedValue({
      ok: false,
      reason: "invalid_input",
      issues: [{ name: "expiresAt", reason: "The expiry must be later than now." }],
    });

    expect(await json(await update())).toMatchObject({
      status: 422,
      body: { invalid_params: [{ name: "expiresAt", reason: "The expiry must be later than now." }] },
    });
  });
});

describe("revokeV3SurveyInvite", () => {
  const revoke = (auditLog?: TV3AuditLog) =>
    revokeV3SurveyInvite({ surveyId: SURVEY_ID, inviteId: INVITE_ID, ...ctx(auditLog) });
  const revokedAt = new Date("2026-05-05T08:00:00.000Z");

  test("revokes the invite and audits when", async () => {
    vi.mocked(revokeSurveyInvite).mockResolvedValue({
      ok: true,
      revoked: true,
      invite: invite({ revokedAt, status: "revoked" }),
    });
    const auditLog = newAuditLog();

    expect(await json(await revoke(auditLog))).toMatchObject({
      status: 200,
      body: { data: { status: "revoked" } },
    });
    expect(auditLog).toMatchObject({
      targetId: INVITE_ID,
      organizationId: "org_1",
      newObject: { revokedAt: "2026-05-05T08:00:00.000Z" },
    });
    expect(await isAudited(auditLog)).toBe(true);
  });

  test("a repeated revoke answers 200 again and writes no audit event", async () => {
    vi.mocked(revokeSurveyInvite).mockResolvedValue({
      ok: true,
      revoked: false,
      invite: invite({ revokedAt }),
    });
    const auditLog = newAuditLog();

    expect((await revoke(auditLog)).status).toBe(200);
    expect(await isAudited(auditLog)).toBe(false);
  });

  test("a completed invite answers 409, and an unknown one 403", async () => {
    vi.mocked(revokeSurveyInvite).mockResolvedValueOnce({
      ok: false,
      reason: "invalid_state",
      status: "completed",
      field: "revoke",
    });
    vi.mocked(revokeSurveyInvite).mockResolvedValueOnce({ ok: false, reason: "not_found" });

    expect(await json(await revoke())).toMatchObject({
      status: 409,
      body: { detail: "A completed invite can't be revoked. This invite is completed." },
    });
    expect((await revoke()).status).toBe(403);
  });
});

describe("deleteV3SurveyInvite", () => {
  const remove = (auditLog?: TV3AuditLog) =>
    deleteV3SurveyInvite({ surveyId: SURVEY_ID, inviteId: INVITE_ID, ...ctx(auditLog) });

  test("answers 204 and audits which invite of which survey went", async () => {
    vi.mocked(deleteSurveyInvite).mockResolvedValue({ ok: true, invite: invite() });
    const auditLog = newAuditLog();

    const response = await remove(auditLog);

    expect(response.status).toBe(204);
    expect(auditLog).toMatchObject({
      targetId: INVITE_ID,
      organizationId: "org_1",
      oldObject: { id: INVITE_ID, surveyId: SURVEY_ID },
    });
  });

  test("an invite with a response answers 409, and an unknown one 403", async () => {
    vi.mocked(deleteSurveyInvite).mockResolvedValueOnce({
      ok: false,
      reason: "invalid_state",
      status: "started",
      field: "delete",
    });
    vi.mocked(deleteSurveyInvite).mockResolvedValueOnce({ ok: false, reason: "not_found" });

    expect(await json(await remove())).toMatchObject({
      status: 409,
      body: { code: "invalid_invite_state", details: { status: "started", field: "delete" } },
    });
    expect((await remove()).status).toBe(403);
  });
});
