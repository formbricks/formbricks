import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { mockDeep } from "vitest-mock-extended";
import type { Prisma } from "@formbricks/database/prisma";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { hashSha256 } from "@/lib/crypto";
import type { TSurveyInviteContactRef } from "./contacts";
import { expiryProblem } from "./row-checks";
import {
  type TCreateSurveyInviteRow,
  type TCreateSurveyInvitesInput,
  type TSurveyInviteRecord,
  type TSurveyInviteSurvey,
  createSurveyInvites,
  getSurveyInvite,
  getSurveyInviteByExternalReference,
  getSurveyInviteSurvey,
  getSurveyInviteTokens,
  planSurveyInvites,
} from "./service";
import { issueSurveyInviteToken, readSurveyInviteToken } from "./token";

/**
 * Making and reading survey invites (spec 5.1, 5.2; ADR 0075). The rows a create leaves, the unique rule on
 * (survey, external reference) and a concurrent create are proven against PostgreSQL in
 * `invites.integration.test.ts`; this file proves the decisions: the refusals and their order, each row's
 * checks, a known reference returning its invite, and what is handed to the insert.
 */

const { mockGetIsContactsEnabled, mockResolveSurveyInviteContacts } = vi.hoisted(() => ({
  mockGetIsContactsEnabled: vi.fn(),
  mockResolveSurveyInviteContacts: vi.fn(),
}));

vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  ENCRYPTION_KEY: "a".repeat(64),
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsContactsEnabled: mockGetIsContactsEnabled }));
vi.mock("./contacts", () => ({ resolveSurveyInviteContacts: mockResolveSurveyInviteContacts }));
// vitestSetup fakes `createHash` with a constant; the insert matches its rows back by token hash.
vi.unmock("crypto");
vi.unmock("node:crypto");

const NOW = new Date("2026-12-04T12:00:00.000Z");
const LATER = new Date("2026-12-31T00:00:00.000Z");

const ingested = (
  name: string,
  overrides: Partial<TLinkedEmbeddedField["field"]> = {}
): TLinkedEmbeddedField => ({
  field: {
    key: null,
    name,
    source: "ingested",
    dataType: "string",
    defaultValue: null,
    locked: false,
    ...overrides,
  },
  link: { storageKey: name },
});

const survey = (overrides: Partial<TSurveyInviteSurvey> = {}): TSurveyInviteSurvey => ({
  id: "survey1",
  workspaceId: "workspace1",
  type: "link",
  archived: false,
  embeddedFields: [ingested("plan"), ingested("region", { locked: true })],
  elementIds: new Set(["q1"]),
  surveyLinkId: "surveyLink1",
  ...overrides,
});

const input = (
  rows: TCreateSurveyInviteRow[],
  overrides: Partial<TCreateSurveyInvitesInput> = {}
): TCreateSurveyInvitesInput => ({
  survey: survey(),
  organizationId: "org1",
  distributionId: "link1",
  rows,
  onContactNotFound: "reject",
  source: "api",
  now: NOW,
  ...overrides,
});

const record = (overrides: Partial<TSurveyInviteRecord> = {}): TSurveyInviteRecord => ({
  id: "invite1",
  surveyId: "survey1",
  tokenEncrypted: "encrypted",
  embeddedData: {},
  contactId: null,
  externalReference: null,
  expiresAt: null,
  openedAt: null,
  startedAt: null,
  completedAt: null,
  revokedAt: null,
  status: "created",
  distributionId: "link1",
  source: "api",
  workflowId: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

/** The directory: contacts the lookup finds, by how a row names them. */
const directory = (found: Record<string, string>) => {
  mockResolveSurveyInviteContacts.mockResolvedValue(
    (ref: TSurveyInviteContactRef) => found[Object.values(ref)[0]] ?? null
  );
};

/** The transaction client: the insert echoes each row back with an ID; `skip` lists references it skips. */
const tx = {
  surveyInvite: { createManyAndReturn: vi.fn(), findMany: vi.fn() },
};

const client = mockDeep<Prisma.TransactionClient>(tx);

const insertEchoing = (skip: string[] = []) => {
  tx.surveyInvite.createManyAndReturn.mockImplementation(
    ({ data }: { data: (Partial<TSurveyInviteRecord> & { tokenHash: string })[] }) =>
      Promise.resolve(
        data
          .filter((row) => !skip.includes(row.externalReference ?? ""))
          .map((row, i) => ({ ...record(), ...row, id: `new${i}` }))
      )
  );
};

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

const issuesOf = async (
  rows: TCreateSurveyInviteRow[],
  overrides: Partial<TCreateSurveyInvitesInput> = {}
) => {
  const result = await planSurveyInvites(input(rows, overrides));
  if (result.ok || result.reason !== "invalid_rows")
    throw new Error(`expected invalid_rows, got ${JSON.stringify(result)}`);
  return result.issues;
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetIsContactsEnabled.mockResolvedValue(true);
  prisma.distribution.findFirst.mockResolvedValue({ id: "link1", type: "link", status: "active" } as never);
  directory({});
  prisma.surveyInvite.findMany.mockResolvedValue([]);
  prisma.$transaction.mockImplementation((callback) => callback(client));
  tx.surveyInvite.findMany.mockResolvedValue([]);
  insertEchoing();
});

describe("getSurveyInviteSurvey", () => {
  test("a survey that doesn't exist, or isn't in the given workspace, is null", async () => {
    prisma.survey.findFirst.mockResolvedValue(null);

    expect(await getSurveyInviteSurvey("survey1", "workspace1")).toBeNull();
    expect(prisma.survey.findFirst.mock.calls[0][0]?.where).toEqual({
      id: "survey1",
      workspaceId: "workspace1",
    });
  });

  test("without a workspace the survey is read unscoped, for the API to authorize its own workspace", async () => {
    prisma.survey.findFirst.mockResolvedValue(null);

    await getSurveyInviteSurvey("survey1");

    expect(prisma.survey.findFirst.mock.calls[0][0]?.where).toEqual({ id: "survey1" });
  });

  test("hands out whether it is archived, its Embedded Data fields and its question ids", async () => {
    const field = ingested("plan").field;
    prisma.survey.findFirst.mockResolvedValue({
      id: "survey1",
      workspaceId: "workspace1",
      type: "link",
      archivedAt: NOW,
      blocks: [
        { id: "b1", elements: [{ id: "q1" }, { id: "q2" }] },
        { id: "b2", elements: [{ id: "q3" }] },
      ],
      embeddedDataLinks: [{ storageKey: "plan", embeddedData: field }],
      distributions: [{ id: "surveyLink1" }],
    } as never);

    expect(await getSurveyInviteSurvey("survey1")).toEqual({
      id: "survey1",
      workspaceId: "workspace1",
      type: "link",
      archived: true,
      embeddedFields: [{ field, link: { storageKey: "plan" } }],
      elementIds: new Set(["q1", "q2", "q3"]),
      surveyLinkId: "surveyLink1",
    });
  });
});

describe("planSurveyInvites: the Link the invites belong to (ADR 0108)", () => {
  test.each(["qr_code", "social_post", "website_embed", "email_embed"])(
    "a %s distribution holds no invites",
    async (type) => {
      prisma.distribution.findFirst.mockResolvedValue({ id: "link1", type, status: "active" } as never);

      expect(await planSurveyInvites(input([{}]))).toEqual({ ok: false, reason: "distribution_not_link" });
    }
  );

  test("a distribution of another survey, or none at all, is refused, looked up on this survey only", async () => {
    prisma.distribution.findFirst.mockResolvedValue(null);

    expect(await planSurveyInvites(input([{}]))).toEqual({ ok: false, reason: "distribution_not_found" });
    expect(prisma.distribution.findFirst.mock.calls[0][0]?.where).toEqual({
      id: "link1",
      surveyId: "survey1",
    });
  });

  test("an archived Link is refused; a draft, active or paused one takes invites", async () => {
    prisma.distribution.findFirst.mockResolvedValue({
      id: "link1",
      type: "link",
      status: "archived",
    } as never);
    expect(await planSurveyInvites(input([{}]))).toEqual({ ok: false, reason: "distribution_archived" });

    for (const status of ["draft", "active", "paused"]) {
      prisma.distribution.findFirst.mockResolvedValue({ id: "link1", type: "link", status } as never);
      expect(await planSurveyInvites(input([{}]))).toMatchObject({ ok: true, distributionId: "link1" });
    }
  });

  test("the Link is checked after the survey and before the contacts licence", async () => {
    prisma.distribution.findFirst.mockResolvedValue(null);
    mockGetIsContactsEnabled.mockResolvedValue(false);

    expect(await planSurveyInvites(input([{}], { survey: survey({ archived: true }) }))).toEqual({
      ok: false,
      reason: "survey_archived",
    });
    expect(await planSurveyInvites(input([{ contact: { email: "ada@example.com" } }]))).toEqual({
      ok: false,
      reason: "distribution_not_found",
    });
  });

  test("a call that names no distribution (a Create invite step saved before them) goes to the Survey link", async () => {
    prisma.distribution.findFirst.mockResolvedValue({
      id: "surveyLink1",
      type: "link",
      status: "active",
    } as never);

    expect(await planSurveyInvites(input([{}], { distributionId: null }))).toMatchObject({
      ok: true,
      distributionId: "surveyLink1",
    });
    expect(prisma.distribution.findFirst.mock.calls[0][0]?.where).toEqual({
      id: "surveyLink1",
      surveyId: "survey1",
    });
  });

  test("a reference whose invite is on another Link of the survey is refused on its row", async () => {
    prisma.surveyInvite.findMany.mockResolvedValue([
      record({ externalReference: "order-1", distributionId: "link2" }),
    ] as never);

    expect(await issuesOf([{}, { externalReference: "order-1" }])).toEqual([
      expect.objectContaining({ name: "invites[1].externalReference", code: "duplicate_identifier" }),
    ]);
  });

  test("an invite made before distributions is the Survey link's, so a retry on the Survey link gets it", async () => {
    const existing = record({ externalReference: "order-1", distributionId: null });
    prisma.surveyInvite.findMany.mockResolvedValue([existing] as never);
    prisma.distribution.findFirst.mockResolvedValue({
      id: "surveyLink1",
      type: "link",
      status: "active",
    } as never);

    expect(
      await planSurveyInvites(input([{ externalReference: "order-1" }], { distributionId: "surveyLink1" }))
    ).toMatchObject({ ok: true, rows: [{ existing }] });
  });
});

describe("expiryProblem", () => {
  test("an expiry is taken only when it is later than now", () => {
    expect(expiryProblem(LATER, NOW)).toBeNull();
    expect(expiryProblem(NOW, NOW)).toBe("The expiry must be later than now.");
    expect(expiryProblem(new Date(NOW.getTime() - 1), NOW)).not.toBeNull();
  });
});

describe("planSurveyInvites: refusals before the rows, in order", () => {
  test("more rows than the entry point takes are refused, before the survey is looked at", async () => {
    const rows = Array.from({ length: 3 }, () => ({}));

    expect(await planSurveyInvites(input(rows, { maxRows: 2, survey: survey({ type: "app" }) }))).toEqual({
      ok: false,
      reason: "too_many_rows",
      maxRows: 2,
    });
  });

  test("without a row limit of its own, a call takes 1,000 rows and refuses 1,001", async () => {
    expect((await planSurveyInvites(input(Array.from({ length: 1000 }, () => ({}))))).ok).toBe(true);
    expect(await planSurveyInvites(input(Array.from({ length: 1001 }, () => ({}))))).toEqual({
      ok: false,
      reason: "too_many_rows",
      maxRows: 1000,
    });
  });

  test("an app survey is refused before an archived one", async () => {
    expect(await planSurveyInvites(input([{}], { survey: survey({ type: "app", archived: true }) }))).toEqual(
      {
        ok: false,
        reason: "survey_not_link",
      }
    );
    expect(await planSurveyInvites(input([{}], { survey: survey({ archived: true }) }))).toEqual({
      ok: false,
      reason: "survey_archived",
    });
  });

  test("a row naming a contact needs the contacts licence, also when its reference already has an invite", async () => {
    mockGetIsContactsEnabled.mockResolvedValue(false);
    prisma.surveyInvite.findMany.mockResolvedValue([record({ externalReference: "order-1" })] as never);

    expect(
      await planSurveyInvites(
        input([{ externalReference: "order-1", contact: { email: "ada@example.com" } }])
      )
    ).toEqual({ ok: false, reason: "contacts_not_entitled" });
  });

  test("a call that names no contact needs no contacts licence", async () => {
    mockGetIsContactsEnabled.mockResolvedValue(false);

    expect((await planSurveyInvites(input([{ externalReference: "order-1" }]))).ok).toBe(true);
  });
});

describe("planSurveyInvites: each row", () => {
  test("a valid row is planned with its reference, Embedded Data, contact and expiry", async () => {
    directory({ "ada@example.com": "contactAda" });

    expect(
      await planSurveyInvites(
        input([
          {
            externalReference: "order-1",
            embeddedData: { plan: "pro" },
            contact: { email: "ada@example.com" },
            expiresAt: LATER.toISOString(),
          },
        ])
      )
    ).toEqual({
      ok: true,
      distributionId: "link1",
      rows: [
        {
          index: 0,
          externalReference: "order-1",
          embeddedData: { plan: "pro" },
          contactId: "contactAda",
          expiresAt: LATER,
          existing: null,
        },
      ],
    });
  });

  test("an external reference is 1 to 255 characters, counted as characters, not UTF-16 units", async () => {
    const emoji255 = "😀".repeat(255);
    expect((await planSurveyInvites(input([{ externalReference: emoji255 }]))).ok).toBe(true);

    const issues = await issuesOf([{ externalReference: "" }, { externalReference: "x".repeat(256) }]);
    expect(issues).toEqual([
      expect.objectContaining({ name: "invites[0].externalReference", code: "limit_exceeded" }),
      expect.objectContaining({ name: "invites[1].externalReference", code: "limit_exceeded" }),
    ]);
    expect(issues[1].reason).toContain("this one is 256");
  });

  test("an external reference with a control character, a bidi mark or edge spaces is refused, not trimmed", async () => {
    const issues = await issuesOf([
      { externalReference: "order\n1" },
      { externalReference: "order\u202e1" },
      { externalReference: " order-1" },
      { externalReference: "order-1 " },
    ]);

    expect(issues.map((issue) => [issue.name, issue.code])).toEqual([
      ["invites[0].externalReference", "forbidden_identifier"],
      ["invites[1].externalReference", "forbidden_identifier"],
      ["invites[2].externalReference", "forbidden_identifier"],
      ["invites[3].externalReference", "forbidden_identifier"],
    ]);
  });

  test("the same reference twice in one call is refused on the later row, naming the first", async () => {
    const issues = await issuesOf([
      { externalReference: "order-1" },
      { externalReference: "order-2" },
      { externalReference: "order-1" },
    ]);

    expect(issues).toEqual([
      expect.objectContaining({
        name: "invites[2].externalReference",
        code: "duplicate_identifier",
        conflictsWith: "invites[0].externalReference",
      }),
    ]);
  });

  test("Embedded Data is checked against the survey's fields, issues named under the row", async () => {
    const issues = await issuesOf([{}, { embeddedData: { unknown: "x", region: "eu" } }]);

    expect(issues.map((issue) => issue.name)).toEqual([
      "invites[1].embeddedData.unknown",
      "invites[1].embeddedData.region",
    ]);
  });

  test("an expiry that is not later than now is refused on its row", async () => {
    const issues = await issuesOf([{ expiresAt: NOW }]);

    expect(issues).toEqual([{ name: "invites[0].expiresAt", reason: "The expiry must be later than now." }]);
  });

  test("a contact nobody matches fails its row, unless the call asks for the invite without one", async () => {
    const rows = [{ contact: { userId: "missing" } }];

    expect(await issuesOf(rows)).toEqual([
      expect.objectContaining({ name: "invites[0].contact", code: "invalid_reference" }),
    ]);

    const result = await planSurveyInvites(input(rows, { onContactNotFound: "createWithoutContact" }));
    expect(result).toMatchObject({ ok: true, rows: [{ contactId: null }] });
  });

  test("every bad row is reported at once", async () => {
    const issues = await issuesOf([{ expiresAt: NOW }, {}, { externalReference: "" }]);

    expect(issues.map((issue) => issue.name)).toEqual([
      "invites[0].expiresAt",
      "invites[2].externalReference",
    ]);
  });
});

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
