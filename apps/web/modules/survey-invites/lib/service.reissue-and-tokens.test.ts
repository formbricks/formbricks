import { LATER, NOW, input, insertEchoing, record, tx } from "./__mocks__/service-setup";
import { prisma } from "@/lib/__mocks__/database";
import { describe, expect, test } from "vitest";
import { hashSha256 } from "@/lib/crypto";
import {
  createSurveyInvites,
  getSurveyInvite,
  getSurveyInviteByExternalReference,
  getSurveyInviteTokens,
  planSurveyInvites,
} from "./service";
import { issueSurveyInviteToken, readSurveyInviteToken } from "./token";

const insertedRows = () =>
  tx.surveyInvite.createManyAndReturn.mock.calls[0][0].data as {
    tokenHash: string;
    tokenEncrypted: string;
    workspaceId: string;
    source: string;
    workflowId: string | null;
    contactId: string | null;
    embeddedData: unknown;
    expiresAt: Date | null;
    externalReference: string | null;
    distributionId: string;
  }[];

describe("planSurveyInvites: a reference that already has an invite", () => {
  test("the row takes the existing invite's values, its own ignored unchecked, so a retry still gets it", async () => {
    const existing = record({
      id: "inviteOld",
      externalReference: "order-1",
      embeddedData: { plan: "basic" },
      contactId: "contactOld",
      expiresAt: LATER,
    });
    prisma.surveyInvite.findMany.mockResolvedValue([existing] as never);

    const result = await planSurveyInvites(
      input([
        {
          externalReference: "order-1",
          embeddedData: { removedField: "x" },
          contact: { email: "gone@example.com" },
          expiresAt: NOW,
        },
      ])
    );

    expect(result).toEqual({
      ok: true,
      distributionId: "link1",
      rows: [
        {
          index: 0,
          externalReference: "order-1",
          embeddedData: { plan: "basic" },
          contactId: "contactOld",
          expiresAt: LATER,
          existing,
        },
      ],
    });
  });

  test("existing invites are looked up on this survey only", async () => {
    await planSurveyInvites(input([{ externalReference: "order-1" }, {}]));

    expect(prisma.surveyInvite.findMany.mock.calls[0][0]?.where).toEqual({
      surveyId: "survey1",
      externalReference: { in: ["order-1"] },
    });
  });

  test("a call without references looks nothing up", async () => {
    await planSurveyInvites(input([{}, {}]));

    expect(prisma.surveyInvite.findMany).not.toHaveBeenCalled();
  });
});

describe("createSurveyInvites", () => {
  test("a refused call writes nothing", async () => {
    const result = await createSurveyInvites(input([{ expiresAt: NOW }]));

    expect(result).toMatchObject({ ok: false, reason: "invalid_rows" });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("new rows are inserted together and returned as created, in the call's order", async () => {
    const result = await createSurveyInvites(
      input([{ externalReference: "order-1" }, { externalReference: "order-2" }], {
        source: "workflow",
        workflowId: "workflow1",
      })
    );

    expect(tx.surveyInvite.createManyAndReturn).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: true,
      invites: [
        {
          created: true,
          invite: { externalReference: "order-1", source: "workflow", workflowId: "workflow1" },
        },
        {
          created: true,
          invite: { externalReference: "order-2", source: "workflow", workflowId: "workflow1" },
        },
      ],
    });
    expect(insertedRows().every((row) => row.workspaceId === "workspace1")).toBe(true);
    expect(insertedRows().every((row) => row.distributionId === "link1")).toBe(true);
  });

  test("a returned invite never carries its token hash", async () => {
    const result = await createSurveyInvites(input([{}]));

    expect(result.ok && result.invites[0].invite).not.toHaveProperty("tokenHash");
  });

  test("each new invite gets its own token, stored as its hash and an encrypted copy of the same token", async () => {
    await createSurveyInvites(input([{}, {}, {}]));

    const rows = insertedRows();
    const tokens = rows.map((row) => readSurveyInviteToken(row.tokenEncrypted));
    expect(new Set(tokens).size).toBe(3);
    rows.forEach((row, i) => expect(row.tokenHash).toBe(hashSha256(tokens[i])));
  });

  test("without a workflow, a new invite records none", async () => {
    await createSurveyInvites(input([{}]));

    expect(insertedRows()[0].workflowId).toBeNull();
  });

  test("a reference that already had an invite returns it unchanged with created: false, and inserts nothing", async () => {
    const existing = record({ id: "inviteOld", externalReference: "order-1" });
    prisma.surveyInvite.findMany.mockResolvedValue([existing] as never);
    tx.surveyInvite.findMany.mockResolvedValue([existing]);

    const result = await createSurveyInvites(input([{ externalReference: "order-1" }]));

    expect(result).toEqual({ ok: true, invites: [{ invite: existing, created: false }] });
    expect(tx.surveyInvite.createManyAndReturn).not.toHaveBeenCalled();
  });

  test("a row another call inserted first returns that call's invite with created: false", async () => {
    const theirs = record({ id: "inviteTheirs", externalReference: "order-1" });
    insertEchoing(["order-1"]);
    tx.surveyInvite.findMany.mockResolvedValue([theirs]);

    const result = await createSurveyInvites(
      input([{ externalReference: "order-1" }, { externalReference: "order-2" }])
    );

    expect(result).toMatchObject({
      ok: true,
      invites: [
        { created: false, invite: { id: "inviteTheirs" } },
        { created: true, invite: { externalReference: "order-2" } },
      ],
    });
    expect(tx.surveyInvite.findMany.mock.calls[0][0].where).toEqual({
      surveyId: "survey1",
      externalReference: { in: ["order-1"] },
    });
  });

  test("a row another call inserted first on another Link is refused, and nothing is made", async () => {
    insertEchoing(["order-1"]);
    tx.surveyInvite.findMany.mockResolvedValue([
      record({ id: "inviteTheirs", externalReference: "order-1", distributionId: "link2" }),
    ]);

    const result = await createSurveyInvites(
      input([{ externalReference: "order-1" }, { externalReference: "order-2" }])
    );

    expect(result).toEqual({
      ok: false,
      reason: "invalid_rows",
      issues: [
        expect.objectContaining({ name: "invites[0].externalReference", code: "duplicate_identifier" }),
      ],
    });
  });

  test("a skipped row with no invite to return fails the whole call", async () => {
    insertEchoing(["order-1"]);

    await expect(createSurveyInvites(input([{ externalReference: "order-1" }, {}]))).rejects.toThrow(
      "A survey invite row was skipped without an existing invite to return"
    );
  });

  test("a skipped row without a reference fails the whole call", async () => {
    tx.surveyInvite.createManyAndReturn.mockResolvedValue([]);

    await expect(createSurveyInvites(input([{}]))).rejects.toThrow(
      "A survey invite row was skipped without an existing invite to return"
    );
    expect(tx.surveyInvite.findMany).not.toHaveBeenCalled();
  });
});

describe("reading invites", () => {
  test("an invite is found only on its own survey", async () => {
    prisma.surveyInvite.findFirst.mockResolvedValue(null);

    expect(await getSurveyInvite("survey1", "invite1")).toBeNull();
    expect(prisma.surveyInvite.findFirst.mock.calls[0][0]?.where).toEqual({
      id: "invite1",
      surveyId: "survey1",
    });
  });

  test("an external reference is looked up on its own survey", async () => {
    const existing = record({ externalReference: "order-1" });
    prisma.surveyInvite.findFirst.mockResolvedValue(existing as never);

    expect(await getSurveyInviteByExternalReference("survey1", "order-1")).toBe(existing);
    expect(prisma.surveyInvite.findFirst.mock.calls[0][0]?.where).toEqual({
      surveyId: "survey1",
      externalReference: "order-1",
    });
  });
});

describe("getSurveyInviteTokens", () => {
  test("hands back each found invite's token in plaintext, by invite id, from the workspace only", async () => {
    const first = issueSurveyInviteToken();
    const second = issueSurveyInviteToken();
    prisma.surveyInvite.findMany.mockResolvedValue([
      { id: "invite1", tokenEncrypted: first.encrypted },
      { id: "invite2", tokenEncrypted: second.encrypted },
    ] as never);

    const tokens = await getSurveyInviteTokens("workspace1", ["invite1", "invite2", "invite1", "gone"]);

    expect(tokens).toEqual(
      new Map([
        ["invite1", first.token],
        ["invite2", second.token],
      ])
    );
    expect(prisma.surveyInvite.findMany.mock.calls[0][0]?.where).toEqual({
      id: { in: ["invite1", "invite2", "gone"] },
      workspaceId: "workspace1",
    });
  });

  test("no invite ids read nothing", async () => {
    expect(await getSurveyInviteTokens("workspace1", [])).toEqual(new Map());
    expect(prisma.surveyInvite.findMany).not.toHaveBeenCalled();
  });
});
