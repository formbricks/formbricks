import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import type { TEmbeddedDataType } from "@formbricks/types/embedded-data";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import type { TIngestContractSurvey } from "@/lib/response/ingest";
import {
  type TSurveyInviteForLink,
  findSurveyInviteByToken,
  getSurveyInviteContinuedResponse,
  lockSurveyInvite,
  recordSurveyInviteOpen,
  repairSurveyInviteCompletedAt,
  resolveSurveyInviteEmbeddedData,
} from "./link";
import { recordSurveyInviteLinkLookup } from "./metrics";
import { hashSurveyInviteToken } from "./token";

vi.mock("@/lib/constants", () => ({ ENCRYPTION_KEY: "a".repeat(64) }));
vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("./metrics", () => ({ recordSurveyInviteLinkLookup: vi.fn() }));

const TOKEN = "Q8xT2mVb7LpZ4nRc9KdWfA";

const invite: TSurveyInviteForLink = {
  id: "invite0000000000000001",
  surveyId: "survey0000000000000001",
  workspaceId: "workspace00000000000001",
  embeddedData: { plan: "pro" },
  contactId: null,
  distributionId: null,
  expiresAt: null,
  openedAt: null,
  startedAt: null,
  completedAt: null,
  revokedAt: null,
  response: null,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("findSurveyInviteByToken", () => {
  test.each([
    ["a missing token", undefined],
    ["a value of the wrong shape", "not-a-token"],
  ])("answers null for %s without a read, counted as malformed", async (_label, token) => {
    expect(await findSurveyInviteByToken(token, "invite_page")).toBeNull();

    expect(prisma.surveyInvite.findUnique).not.toHaveBeenCalled();
    expect(recordSurveyInviteLinkLookup).toHaveBeenCalledWith("malformed", "invite_page");
  });

  test("answers null for a token that matches no invite, logging only its hash prefix", async () => {
    prisma.surveyInvite.findUnique.mockResolvedValue(null);

    expect(await findSurveyInviteByToken(TOKEN, "client_response")).toBeNull();

    expect(recordSurveyInviteLinkLookup).toHaveBeenCalledWith("unknown", "client_response");
    const logged = JSON.stringify(vi.mocked(logger.info).mock.calls);
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain(hashSurveyInviteToken(TOKEN));
    expect(logged).toContain(hashSurveyInviteToken(TOKEN).slice(0, 8));
  });

  test("finds the invite by the token's hash, never the token itself", async () => {
    prisma.surveyInvite.findUnique.mockResolvedValue(invite as never);

    expect(await findSurveyInviteByToken(TOKEN, "invite_open")).toEqual(invite);

    expect(prisma.surveyInvite.findUnique.mock.calls[0][0].where).toEqual({
      tokenHash: hashSurveyInviteToken(TOKEN),
    });
    expect(recordSurveyInviteLinkLookup).toHaveBeenCalledWith("found", "invite_open");
  });
});

describe("lockSurveyInvite", () => {
  const transaction = (lockedRows: { id: string }[]) => ({
    $queryRaw: vi.fn().mockResolvedValue(lockedRows),
    surveyInvite: { findUnique: vi.fn().mockResolvedValue(invite) },
  });

  test("answers null when the invite is gone, without reading it", async () => {
    const tx = transaction([]);

    expect(await lockSurveyInvite(tx as unknown as Prisma.TransactionClient, invite.id)).toBeNull();
    expect(tx.surveyInvite.findUnique).not.toHaveBeenCalled();
  });

  test("reads the invite once its row is locked", async () => {
    const tx = transaction([{ id: invite.id }]);

    expect(await lockSurveyInvite(tx as unknown as Prisma.TransactionClient, invite.id)).toEqual(invite);
  });
});

describe("recordSurveyInviteOpen", () => {
  test("answers the Embedded Data the open left on the invite", async () => {
    prisma.$queryRaw.mockResolvedValue([{ embeddedData: { plan: "pro" } }]);

    expect(await recordSurveyInviteOpen(invite.id)).toEqual({ embeddedData: { plan: "pro" } });
  });

  test("answers null when the invite is gone", async () => {
    prisma.$queryRaw.mockResolvedValue([]);

    expect(await recordSurveyInviteOpen(invite.id)).toBeNull();
  });
});

describe("repairSurveyInviteCompletedAt", () => {
  test("writes the invite's progress as finished, so completedAt is filled", async () => {
    await repairSurveyInviteCompletedAt(invite.id);

    const [, ...values] = prisma.$executeRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(values).toEqual([true, invite.id]);
  });
});

const ingested = (
  name: string,
  over: { dataType?: TEmbeddedDataType; locked?: boolean; storageKey?: string } = {}
): TLinkedEmbeddedField => ({
  field: {
    key: null,
    name,
    source: "ingested",
    dataType: over.dataType ?? "string",
    defaultValue: null,
    locked: over.locked ?? false,
  },
  link: { storageKey: over.storageKey ?? name },
});

const survey = (
  embeddedFields: TLinkedEmbeddedField[],
  elementIds: string[] = ["q1"]
): TIngestContractSurvey =>
  ({
    id: "survey0000000000000001",
    blocks: [{ id: "block1", elements: elementIds.map((id) => ({ id })) }],
    embeddedFields,
  }) as unknown as TIngestContractSurvey;

describe("resolveSurveyInviteEmbeddedData", () => {
  test("matches each value to its field by name and stores it under the field's storage key", () => {
    const result = resolveSurveyInviteEmbeddedData(
      survey([ingested("Plan", { storageKey: "plan_key" }), ingested("seats", { dataType: "number" })]),
      { plan: "pro", seats: "12" }
    );

    expect(result.data).toEqual({ plan_key: "pro", seats: 12 });
    expect(result.flags).toEqual([]);
    expect(result.heldKeys).toEqual(new Set(["plan_key", "seats"]));
  });

  test("skips a value whose field was removed from the survey since", () => {
    const result = resolveSurveyInviteEmbeddedData(survey([ingested("plan")]), { plan: "pro", gone: "x" });

    expect(result.data).toEqual({ plan: "pro" });
    expect(result.heldKeys).toEqual(new Set(["plan"]));
  });

  test("holds a field locked since without giving it the invite's value", () => {
    const result = resolveSurveyInviteEmbeddedData(survey([ingested("plan", { locked: true })]), {
      plan: "pro",
    });

    expect(result.data).toEqual({});
    expect(result.heldKeys).toEqual(new Set(["plan"]));
  });

  test("stores a value that no longer fits a changed type as it is, and flags it", () => {
    const result = resolveSurveyInviteEmbeddedData(survey([ingested("seats", { dataType: "number" })]), {
      seats: "many",
    });

    expect(result.data).toEqual({ seats: "many" });
    expect(result.flags).toEqual([{ key: "seats", reason: "coercion_failed" }]);
  });
});

describe("getSurveyInviteContinuedResponse", () => {
  const blocks = survey([], ["q1", "q2"]).blocks;

  test("continues collected choice identities only for current answers, without other response metadata", async () => {
    prisma.response.findUnique.mockResolvedValue({
      id: "r1",
      finished: false,
      data: { q1: ["Same", "Same"], q2: "Legacy", removedQuestion: "old" },
      ttc: {},
      language: "de",
      meta: {
        ipAddress: "192.0.2.1",
        choiceIds: { q1: ["known-choice", "other"], q2: ["wrong", "shape"], removedQuestion: ["other"] },
      },
    } as never);

    expect(await getSurveyInviteContinuedResponse("r1", { blocks })).toEqual({
      id: "r1",
      data: { q1: ["Same", "Same"], q2: "Legacy" },
      ttc: {},
      language: "de",
      choiceIds: { q1: ["known-choice", "other"] },
    });
  });

  test.each([
    ["gone", null],
    ["finished", { id: "r1", finished: true, data: {}, ttc: {}, language: null }],
  ])("answers null when the response is %s", async (_label, row) => {
    prisma.response.findUnique.mockResolvedValue(row as never);

    expect(await getSurveyInviteContinuedResponse("r1", { blocks })).toBeNull();
  });

  test("hands over the answers and time of the survey's current questions only, and the language", async () => {
    prisma.response.findUnique.mockResolvedValue({
      id: "r1",
      finished: false,
      data: { q1: "yes", removedQuestion: "old", plan: "pro" },
      ttc: { q1: 1200, removedQuestion: 300 },
      language: "de",
    } as never);

    expect(await getSurveyInviteContinuedResponse("r1", { blocks })).toEqual({
      id: "r1",
      data: { q1: "yes" },
      ttc: { q1: 1200 },
      language: "de",
    });
  });
});
