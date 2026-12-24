import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { deleteSurveyInvite, revokeSurveyInvite, updateSurveyInvite } from "./changes";
import type { TSurveyInviteRecord, TSurveyInviteSurvey } from "./service";

vi.mock("@/lib/constants", async (importOriginal: () => Promise<typeof import("@/lib/constants")>) => ({
  ...(await importOriginal()),
  ENCRYPTION_KEY: "a".repeat(64),
}));

/**
 * Changing, revoking and deleting an invite (spec 5.2): what each allows in the invite's state (ADR 0092).
 * Which rows the writes leave and the row lock itself are proven against PostgreSQL; here, the decisions.
 */

const NOW = new Date("2026-12-04T12:00:00.000Z");
const PAST = new Date("2026-12-01T00:00:00.000Z");
const FUTURE = new Date("2026-12-31T00:00:00.000Z");

const field = (name: string, locked = false): TLinkedEmbeddedField => ({
  field: { key: null, name, source: "ingested", dataType: "string", defaultValue: null, locked },
  link: { storageKey: name },
});

const survey: TSurveyInviteSurvey = {
  id: "survey0000000000000001",
  workspaceId: "workspace00000000000001",
  type: "link",
  archived: false,
  embeddedFields: [field("plan"), field("region"), field("tier", true)],
  elementIds: new Set(["q1"]),
  surveyLinkId: "surveyLink0000000000001",
};

/** The status the `survey_invite_status` trigger stores for these timestamps (ADR 0115). */
const storedStatus = (invite: Partial<TSurveyInviteRecord>): TSurveyInviteRecord["status"] => {
  if (invite.completedAt) return "completed";
  if (invite.revokedAt) return "revoked";
  if (invite.startedAt) return "started";
  return invite.openedAt ? "opened" : "created";
};

const record = (overrides: Partial<TSurveyInviteRecord> = {}): TSurveyInviteRecord => ({
  id: "invite0000000000000001",
  surveyId: survey.id,
  tokenEncrypted: "encrypted",
  embeddedData: { plan: "free", region: "eu" },
  contactId: null,
  externalReference: null,
  expiresAt: null,
  openedAt: null,
  startedAt: null,
  completedAt: null,
  revokedAt: null,
  status: storedStatus(overrides),
  distributionId: "surveyLink0000000000001",
  source: "api",
  workflowId: null,
  createdAt: PAST,
  updatedAt: PAST,
  ...overrides,
});

const notFoundError = () =>
  new Prisma.PrismaClientKnownRequestError("No record was found for a delete.", {
    code: PrismaErrorType.RecordNotFound,
    clientVersion: "test",
  });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("updateSurveyInvite", () => {
  /** A transaction whose lock finds the invite as given (or none), and whose write echoes what it set. */
  const transactionOn = (before: TSurveyInviteRecord | null) => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue(before ? [{ id: before.id }] : []),
      surveyInvite: {
        findUniqueOrThrow: vi.fn().mockResolvedValue(before),
        update: vi.fn(({ data }: { data: Partial<TSurveyInviteRecord> }) =>
          Promise.resolve({ ...before, ...data })
        ),
      },
    };
    prisma.$transaction.mockImplementation(((run: (client: typeof tx) => unknown) => run(tx)) as never);
    return tx;
  };

  const update = (patch: Parameters<typeof updateSurveyInvite>[0]["patch"]) =>
    updateSurveyInvite({ survey, inviteId: "invite0000000000000001", patch, now: NOW });

  test("answers not_found for an invite of another survey or none, and writes nothing", async () => {
    const tx = transactionOn(null);

    expect(await update({ expiresAt: FUTURE })).toEqual({ ok: false, reason: "not_found" });
    expect(tx.surveyInvite.update).not.toHaveBeenCalled();
  });

  test("merges Embedded Data over what is stored and names the fields it changed", async () => {
    const tx = transactionOn(record());

    const result = await update({ embeddedData: { plan: "pro", region: null } });

    expect(result).toMatchObject({
      ok: true,
      invite: { embeddedData: { plan: "pro" } },
      before: { embeddedData: { plan: "free", region: "eu" } },
      changedEmbeddedDataFields: ["plan", "region"],
    });
    expect(tx.surveyInvite.update.mock.calls[0][0].data).toEqual({ embeddedData: { plan: "pro" } });
  });

  test("changes Embedded Data on an expired invite that was never opened", async () => {
    transactionOn(record({ expiresAt: PAST }));

    expect(await update({ embeddedData: { plan: "pro" } })).toMatchObject({ ok: true });
  });

  test.each([
    ["opened", { openedAt: PAST }],
    ["started", { openedAt: PAST, startedAt: PAST }],
    ["completed", { openedAt: PAST, startedAt: PAST, completedAt: PAST }],
    ["revoked", { revokedAt: PAST }],
  ])("refuses an Embedded Data change once the invite is %s", async (status, timestamps) => {
    const tx = transactionOn(record(timestamps));

    expect(await update({ embeddedData: { plan: "pro" } })).toEqual({
      ok: false,
      reason: "invalid_state",
      status,
      field: "embeddedData",
    });
    expect(tx.surveyInvite.update).not.toHaveBeenCalled();
  });

  test("moves the expiry of an opened or started invite", async () => {
    const tx = transactionOn(record({ openedAt: PAST, startedAt: PAST }));

    expect(await update({ expiresAt: FUTURE.toISOString() })).toMatchObject({
      ok: true,
      invite: { expiresAt: FUTURE },
      changedEmbeddedDataFields: [],
    });
    expect(tx.surveyInvite.update.mock.calls[0][0].data).toEqual({ expiresAt: FUTURE });
  });

  test("clears the expiry when it is sent as null", async () => {
    const tx = transactionOn(record({ expiresAt: FUTURE }));

    expect(await update({ expiresAt: null })).toMatchObject({ ok: true, invite: { expiresAt: null } });
    expect(tx.surveyInvite.update.mock.calls[0][0].data).toEqual({ expiresAt: null });
  });

  test.each([
    ["completed", { completedAt: PAST }],
    ["revoked", { revokedAt: PAST }],
  ])("refuses an expiry change once the invite is %s", async (status, timestamps) => {
    transactionOn(record(timestamps));

    expect(await update({ expiresAt: FUTURE })).toEqual({
      ok: false,
      reason: "invalid_state",
      status,
      field: "expiresAt",
    });
  });

  test("refuses a past expiry and a locked field together, writing neither", async () => {
    const tx = transactionOn(record());

    const result = await update({ embeddedData: { tier: "gold" }, expiresAt: PAST });

    expect(result).toEqual({
      ok: false,
      reason: "invalid_input",
      issues: [
        expect.objectContaining({ name: "embeddedData.tier", code: "unsupported_field" }),
        { name: "expiresAt", reason: "The expiry must be later than now." },
      ],
    });
    expect(tx.surveyInvite.update).not.toHaveBeenCalled();
  });
});

describe("revokeSurveyInvite", () => {
  const revoke = () =>
    revokeSurveyInvite({ surveyId: survey.id, inviteId: "invite0000000000000001", now: NOW });

  test("revokes a live invite and says it did", async () => {
    prisma.surveyInvite.updateMany.mockResolvedValue({ count: 1 });
    prisma.surveyInvite.findFirst.mockResolvedValue(record({ revokedAt: NOW }) as never);

    expect(await revoke()).toEqual({ ok: true, invite: record({ revokedAt: NOW }), revoked: true });
  });

  test("changes nothing on a repeat, and says so", async () => {
    prisma.surveyInvite.updateMany.mockResolvedValue({ count: 0 });
    prisma.surveyInvite.findFirst.mockResolvedValue(record({ revokedAt: PAST }) as never);

    expect(await revoke()).toEqual({ ok: true, invite: record({ revokedAt: PAST }), revoked: false });
  });

  test("refuses a completed invite", async () => {
    prisma.surveyInvite.updateMany.mockResolvedValue({ count: 0 });
    prisma.surveyInvite.findFirst.mockResolvedValue(record({ startedAt: PAST, completedAt: PAST }) as never);

    expect(await revoke()).toEqual({
      ok: false,
      reason: "invalid_state",
      status: "completed",
      field: "revoke",
    });
  });

  test("answers not_found for an invite of another survey or none", async () => {
    prisma.surveyInvite.updateMany.mockResolvedValue({ count: 0 });
    prisma.surveyInvite.findFirst.mockResolvedValue(null);

    expect(await revoke()).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("deleteSurveyInvite", () => {
  const remove = () =>
    deleteSurveyInvite({ surveyId: survey.id, inviteId: "invite0000000000000001", now: NOW });

  test("answers the deleted invite, without reading it again", async () => {
    prisma.surveyInvite.delete.mockResolvedValue(record() as never);

    expect(await remove()).toEqual({ ok: true, invite: record() });
    expect(prisma.surveyInvite.findFirst).not.toHaveBeenCalled();
  });

  test("refuses an invite whose state keeps it, naming that state", async () => {
    prisma.surveyInvite.delete.mockRejectedValue(notFoundError());
    prisma.surveyInvite.findFirst.mockResolvedValue(record({ openedAt: PAST, startedAt: PAST }) as never);

    expect(await remove()).toEqual({
      ok: false,
      reason: "invalid_state",
      status: "started",
      field: "delete",
    });
  });

  test("answers not_found when there was nothing to delete", async () => {
    prisma.surveyInvite.delete.mockRejectedValue(notFoundError());
    prisma.surveyInvite.findFirst.mockResolvedValue(null);

    expect(await remove()).toEqual({ ok: false, reason: "not_found" });
  });

  test("lets any other database error through", async () => {
    const failure = new Error("connection lost");
    prisma.surveyInvite.delete.mockRejectedValue(failure);

    await expect(remove()).rejects.toBe(failure);
  });
});
