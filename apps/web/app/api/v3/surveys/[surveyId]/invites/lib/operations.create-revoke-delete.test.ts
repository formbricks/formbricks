import { INVITE_ID, LINK_ID, SURVEY_ID, ctx, grant, invite, json } from "./__mocks__/operations-setup";
import { describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { queueV3AuditLog } from "@/app/api/v3/lib/audit";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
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
import { createSurveyInvites } from "@/modules/survey-invites/lib/service";
import {
  createV3SurveyInvites,
  deleteV3SurveyInvite,
  revokeV3SurveyInvite,
  updateV3SurveyInvite,
} from "./operations";

const newAuditLog = () => ({ action: "created", targetType: "surveyInvite" }) as unknown as TV3AuditLog;

/** Whether the audit entry the operation handed back would be written, as the route wrapper decides it. */
const isAudited = async (auditLog: TV3AuditLog) => {
  vi.mocked(queueAuditEvent).mockClear();
  await queueV3AuditLog(auditLog, "req_1", { error: vi.fn() } as never);
  return vi.mocked(queueAuditEvent).mock.calls.length > 0;
};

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
