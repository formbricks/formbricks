import "@/lib/__mocks__/database";
import { describe, expect, test, vi } from "vitest";
import type { Prisma } from "@formbricks/database/prisma";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import type { TIngestContractSurvey } from "@/lib/response/ingest";
import type { TSurveyInviteGateSurvey } from "./gate";
import type { TSurveyInviteForLink } from "./link";
import {
  SurveyInviteResponseExistsError,
  SurveyInviteWriteRefusedError,
  assertSurveyInviteUpdate,
  claimSurveyInviteForCreate,
  overlaySurveyInviteEmbeddedData,
  withoutSurveyInviteFields,
} from "./response-writes";

vi.mock("@/lib/constants", () => ({ ENCRYPTION_KEY: "a".repeat(64) }));

/**
 * The checks a save through an invite link repeats under the invite's row lock (ADR 0094), and the invite's
 * Embedded Data over what the browser sent (ADR 0095).
 */

const survey: TSurveyInviteGateSurvey = {
  id: "survey0000000000000001",
  workspaceId: "workspace00000000000001",
  type: "link",
  status: "inProgress",
  archivedAt: null,
};

const invite = (overrides: Partial<TSurveyInviteForLink> = {}): TSurveyInviteForLink => ({
  id: "invite0000000000000001",
  surveyId: survey.id,
  workspaceId: survey.workspaceId,
  embeddedData: {},
  contactId: null,
  distributionId: null,
  expiresAt: null,
  openedAt: null,
  startedAt: null,
  completedAt: null,
  revokedAt: null,
  response: null,
  ...overrides,
});

/** A transaction whose lock finds the invite as given, or none. */
const lockedOn = (row: TSurveyInviteForLink | null) =>
  ({
    $queryRaw: vi.fn().mockResolvedValue(row ? [{ id: row.id }] : []),
    surveyInvite: { findUnique: vi.fn().mockResolvedValue(row) },
  }) as unknown as Prisma.TransactionClient;

const refusalOf = async (write: Promise<void>) => {
  const error = await write.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(SurveyInviteWriteRefusedError);
  return (error as SurveyInviteWriteRefusedError).access;
};

describe("claimSurveyInviteForCreate", () => {
  test("lets a create go on for a live invite without a response", async () => {
    await expect(
      claimSurveyInviteForCreate(lockedOn(invite()), { inviteId: invite().id, survey })
    ).resolves.toBeUndefined();
  });

  test("hands over the response another create wrote first, so the route continues it", async () => {
    const error = await claimSurveyInviteForCreate(
      lockedOn(invite({ response: { id: "response1", finished: false } })),
      { inviteId: invite().id, survey }
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SurveyInviteResponseExistsError);
    expect((error as SurveyInviteResponseExistsError).responseId).toBe("response1");
  });

  test("refuses a create once a revoke landed after the route's check", async () => {
    const access = await refusalOf(
      claimSurveyInviteForCreate(lockedOn(invite({ revokedAt: new Date() })), {
        inviteId: invite().id,
        survey,
      })
    );

    expect(access).toEqual({ decision: "invite_closed", status: "revoked" });
  });

  test("refuses a create once the invite is gone", async () => {
    const access = await refusalOf(
      claimSurveyInviteForCreate(lockedOn(null), { inviteId: invite().id, survey })
    );

    expect(access).toEqual({ decision: "invalid" });
  });
});

describe("assertSurveyInviteUpdate", () => {
  const update = (
    row: TSurveyInviteForLink | null,
    over: Partial<Parameters<typeof assertSurveyInviteUpdate>[1]> = {}
  ) =>
    assertSurveyInviteUpdate(lockedOn(row), {
      lockedInviteId: invite().id,
      tokenInviteId: invite().id,
      hasToken: true,
      survey,
      workspaceId: survey.workspaceId,
      ...over,
    });

  test("lets an update with its invite's token go on", async () => {
    await expect(update(invite())).resolves.toBeUndefined();
  });

  test("lets an update go on after the invite expired: only a revoke stops it", async () => {
    await expect(update(invite({ expiresAt: new Date("2020-01-01") }))).resolves.toBeUndefined();
  });

  test("refuses an update of an invite's response without a token", async () => {
    const access = await refusalOf(update(null, { tokenInviteId: null, hasToken: false }));

    expect(access).toEqual({ decision: "forbidden", reason: "token_required" });
  });

  test("refuses an update with another invite's token", async () => {
    const access = await refusalOf(update(invite({ id: "invite0000000000000002" }), { tokenInviteId: "x" }));

    expect(access).toEqual({ decision: "forbidden", reason: "token_required" });
  });

  test("refuses an update once the invite is revoked", async () => {
    const access = await refusalOf(update(invite({ revokedAt: new Date() })));

    expect(access).toEqual({ decision: "invite_closed", status: "revoked" });
  });

  test("refuses an update whose survey is gone, reading the survey from the invite", async () => {
    const access = await refusalOf(update(invite(), { survey: null }));

    expect(access).toEqual({ decision: "survey_unavailable" });
  });
});

describe("withoutSurveyInviteFields", () => {
  test("leaves out the values of the fields the invite holds", () => {
    expect(withoutSurveyInviteFields({ q1: "yes", plan: "free" }, new Set(["plan"]))).toEqual({ q1: "yes" });
  });

  test("leaves a save without data without data", () => {
    expect(withoutSurveyInviteFields(undefined, new Set(["plan"]))).toBeUndefined();
  });
});

describe("overlaySurveyInviteEmbeddedData", () => {
  const ingested = (name: string, dataType: "string" | "number" = "string"): TLinkedEmbeddedField => ({
    field: { key: null, name, source: "ingested", dataType, defaultValue: null, locked: false },
    link: { storageKey: name },
  });
  const ingestSurvey = {
    id: survey.id,
    blocks: [{ id: "block1", elements: [{ id: "q1" }] }],
    embeddedFields: [ingested("plan"), ingested("seats", "number"), ingested("ref")],
  } as unknown as TIngestContractSurvey;

  test("gives every field the invite holds the invite's value, and keeps the browser's for the rest", () => {
    const result = overlaySurveyInviteEmbeddedData(
      ingestSurvey,
      { embeddedData: { plan: "pro", seats: "many" } },
      {
        data: { q1: "yes", plan: "hacked", seats: 1, ref: "newsletter" },
        flags: [
          { key: "plan", reason: "truncated" },
          { key: "ref", reason: "truncated" },
        ],
      }
    );

    expect(result.data).toEqual({ q1: "yes", plan: "pro", seats: "many", ref: "newsletter" });
    expect(result.flags).toEqual([
      { key: "ref", reason: "truncated" },
      { key: "seats", reason: "coercion_failed" },
    ]);
    expect(result.heldKeys).toEqual(new Set(["plan", "seats"]));
  });
});
