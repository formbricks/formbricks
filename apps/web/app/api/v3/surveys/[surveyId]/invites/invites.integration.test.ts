import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { InvalidParam } from "@/app/api/v3/lib/problem-response";
import { POST as revokeRoute } from "@/app/api/v3/surveys/[surveyId]/invites/[inviteId]/revoke/route";
import {
  DELETE as deleteRoute,
  GET as getRoute,
  PATCH as patchRoute,
} from "@/app/api/v3/surveys/[surveyId]/invites/[inviteId]/route";
import { POST as createRoute, GET as listRoute } from "@/app/api/v3/surveys/[surveyId]/invites/route";
import { type TApiOwner, callRoute, createOwnerApiKey, seedOwner } from "@/integration/api-routes";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { getSurveyLinkId, seedDistribution } from "@/integration/distribution-fixture";
import { resetDb } from "@/integration/reset-db";
import { hashSha256 } from "@/lib/crypto";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { createEmptyWorkflowDefinition } from "@/modules/ee/workflows/lib/default-workflow";
import { createApiKey } from "@/modules/organization/settings/api-keys/lib/api-key";
import {
  SURVEY_INVITES_EXTERNAL_REFERENCE_FILTER_MAX,
  SURVEY_INVITES_MAX_ROWS_PER_CREATE,
  SURVEY_INVITE_EMBEDDED_DATA_MAX_BYTES,
  SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH,
} from "@/modules/survey-invites/lib/limits";

/**
 * The Invites API against real Postgres and SpiceDB, called the way a client calls it: through the route
 * handlers with a key minted by the real `createApiKey` (spec 5.2, Testing Decisions seam 1). What these
 * prove is which rows a call leaves and what it answers: all or nothing, the same reference twice (also at
 * once), the link per caller, what can change in which status, 403 across workspaces, every limit at its
 * boundary. The rate limit has a file of its own, because the harness turns rate limiting off.
 */

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

// The harness runs without a licence. Contacts is granted by default and refused per test.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn().mockResolvedValue(true),
}));

let owner: TApiOwner;
let apiKey: string;

const FUTURE = () => new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();

type TField = {
  name: string;
  source?: "ingested" | "computed";
  dataType?: "string" | "number";
  locked?: boolean;
};

const DEFAULT_FIELDS: TField[] = [
  { name: "agent" },
  { name: "orderValue", dataType: "number" },
  { name: "plan", locked: true },
  { name: "score", source: "computed", dataType: "number" },
];

const seedSurvey = async (
  workspaceId: string,
  options: { type?: "link" | "app"; archived?: boolean; fields?: TField[] } = {}
): Promise<string> => {
  const survey = await prisma.survey.create({
    data: {
      name: "Delivery feedback",
      type: options.type ?? "link",
      status: "inProgress",
      workspaceId,
      archivedAt: options.archived ? new Date() : null,
      visibility: "workspace",
    },
    select: { id: true },
  });

  for (const [order, field] of (options.fields ?? DEFAULT_FIELDS).entries()) {
    const row = await prisma.embeddedData.create({
      data: {
        name: field.name,
        source: field.source ?? "ingested",
        dataType: field.dataType ?? "string",
        locked: field.locked ?? false,
        defaultValue: field.locked ? "basic" : undefined,
        surveyId: survey.id,
        workspaceId,
      },
      select: { id: true },
    });
    await prisma.surveyEmbeddedData.create({
      data: { workspaceId, surveyId: survey.id, embeddedDataId: row.id, storageKey: field.name, order },
    });
  }

  await synchronizeAuthzedIntegrationFixture();
  return survey.id;
};

const createReadOnlyKey = async (target: TApiOwner): Promise<string> => {
  const { actualKey } = await createApiKey(target.organizationId, target.userId, {
    label: "read only",
    workspacePermissions: [{ workspaceId: target.workspaceId, permission: "read" }],
    organizationAccess: { accessControl: { read: false, write: false } },
  });
  await synchronizeAuthzedIntegrationFixture();
  return actualKey;
};

/**
 * A create on the survey's Survey link unless the body names another distribution (or sets
 * `distributionId: undefined` to send none): every invite belongs to a Link (ADR 0108).
 */
const create = async (surveyId: string, body: Record<string, unknown>, key = apiKey) =>
  callRoute(createRoute, {
    method: "POST",
    path: `/api/v3/surveys/${surveyId}/invites`,
    params: { surveyId },
    apiKey: key,
    body: {
      distributionId: await prisma.distribution
        .findFirst({ where: { surveyId, isSurveyLink: true }, select: { id: true } })
        .then((link) => link?.id),
      ...body,
    },
  });

const list = (surveyId: string, query: Record<string, string | number> = {}, key = apiKey) =>
  callRoute(listRoute, {
    path: `/api/v3/surveys/${surveyId}/invites`,
    params: { surveyId },
    query,
    apiKey: key,
  });

const listWithParams = (surveyId: string, search: URLSearchParams) =>
  callRoute(listRoute, {
    path: `/api/v3/surveys/${surveyId}/invites?${search.toString()}`,
    params: { surveyId },
    apiKey,
  });

const read = (surveyId: string, inviteId: string, key = apiKey) =>
  callRoute(getRoute, {
    path: `/api/v3/surveys/${surveyId}/invites/${inviteId}`,
    params: { surveyId, inviteId },
    apiKey: key,
  });

const patch = (surveyId: string, inviteId: string, body: unknown, key = apiKey) =>
  callRoute(patchRoute, {
    method: "PATCH",
    path: `/api/v3/surveys/${surveyId}/invites/${inviteId}`,
    params: { surveyId, inviteId },
    apiKey: key,
    body,
  });

const revoke = (surveyId: string, inviteId: string, key = apiKey) =>
  callRoute(revokeRoute, {
    method: "POST",
    path: `/api/v3/surveys/${surveyId}/invites/${inviteId}/revoke`,
    params: { surveyId, inviteId },
    apiKey: key,
  });

const remove = (surveyId: string, inviteId: string, key = apiKey) =>
  callRoute(deleteRoute, {
    method: "DELETE",
    path: `/api/v3/surveys/${surveyId}/invites/${inviteId}`,
    params: { surveyId, inviteId },
    apiKey: key,
  });

const inviteCount = (surveyId: string) => prisma.surveyInvite.count({ where: { surveyId } });

const createOne = async (surveyId: string, row: Record<string, unknown> = {}) => {
  const created = await create(surveyId, { invites: [row] });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.data[0] as { id: string; link: string; externalReference: string | null };
};

const issueNames = (body: { invalid_params?: { name: string }[] }) =>
  (body.invalid_params ?? []).map((param) => param.name);

beforeEach(async () => {
  await resetDb();
  vi.mocked(getIsContactsEnabled).mockResolvedValue(true);
  owner = await seedOwner();
  apiKey = await createOwnerApiKey(owner);
});

describe("create", () => {
  test("makes an invite whose link carries only a random token, stored as a hash and an encrypted copy", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const created = await create(surveyId, {
      invites: [{ externalReference: "order-1", embeddedData: { agent: "Dana", orderValue: 129.5 } }],
    });

    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const [invite] = created.body.data as { id: string; link: string }[];
    expect(invite).toMatchObject({
      surveyId,
      status: "created",
      externalReference: "order-1",
      embeddedData: { agent: "Dana", orderValue: 129.5 },
      contactId: null,
      source: "api",
      workflowId: null,
      created: true,
    });
    expect(invite.link).toMatch(/\/i\/[0-9A-Za-z]{22}$/);

    const token = invite.link.split("/i/")[1];
    const stored = await prisma.surveyInvite.findUniqueOrThrow({ where: { id: invite.id } });
    expect(stored.tokenHash).toBe(hashSha256(token));
    expect(stored.tokenEncrypted).not.toContain(token);
    expect(stored.workspaceId).toBe(owner.workspaceId);
    expect(invite).not.toHaveProperty("tokenHash");
    expect(invite).not.toHaveProperty("workspaceId");

    // The same link comes back on a read: built again from the encrypted copy, never stored as a URL.
    expect((await read(surveyId, invite.id)).body.data.link).toBe(invite.link);
  });

  test("the same external reference returns the existing invite unchanged, with 200 when every row existed", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const first = await createOne(surveyId, {
      externalReference: "order-1",
      embeddedData: { agent: "Dana" },
    });

    const again = await create(surveyId, {
      invites: [{ externalReference: "order-1", embeddedData: { agent: "Sam" }, expiresAt: FUTURE() }],
    });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.data[0]).toMatchObject({
      id: first.id,
      link: first.link,
      embeddedData: { agent: "Dana" },
      expiresAt: null,
      created: false,
    });

    const mixed = await create(surveyId, {
      invites: [{ externalReference: "order-1" }, { externalReference: "order-2" }],
    });
    expect(mixed.status).toBe(201);
    expect((mixed.body.data as { created: boolean }[]).map((row) => row.created)).toEqual([false, true]);
    expect(await inviteCount(surveyId)).toBe(2);
  });

  test("a retry returns the existing invite though its other values would now be refused", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const row = { externalReference: "order-1", embeddedData: { agent: "Dana" } };
    const first = await createOne(surveyId, row);
    // The field was removed from the survey since: a new row with it is refused.
    await prisma.surveyEmbeddedData.deleteMany({ where: { surveyId, storageKey: "agent" } });

    const retry = await create(surveyId, {
      invites: [
        {
          ...row,
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
          contact: { email: "nobody@example.com" },
        },
      ],
    });

    expect(retry.status, JSON.stringify(retry.body)).toBe(200);
    expect(retry.body.data[0]).toMatchObject({
      id: first.id,
      embeddedData: { agent: "Dana" },
      contactId: null,
      expiresAt: null,
      created: false,
    });
    expect(await inviteCount(surveyId)).toBe(1);
  });

  test("two calls with the same reference at once end with one invite, and both return it", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const [left, right] = await Promise.all([
      create(surveyId, { invites: [{ externalReference: "order-race" }] }),
      create(surveyId, { invites: [{ externalReference: "order-race" }] }),
    ]);

    expect([left.status, right.status].sort((a, b) => a - b)).toEqual([200, 201]);
    expect(left.body.data[0].id).toBe(right.body.data[0].id);
    expect(await inviteCount(surveyId)).toBe(1);
  });

  test("a revoked invite keeps its reference; deleting an invite frees it", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId, { externalReference: "order-1" });
    await revoke(surveyId, invite.id);

    const afterRevoke = await create(surveyId, { invites: [{ externalReference: "order-1" }] });
    expect(afterRevoke.body.data[0]).toMatchObject({ id: invite.id, status: "revoked", created: false });

    expect((await remove(surveyId, invite.id)).status).toBe(204);
    const afterDelete = await create(surveyId, { invites: [{ externalReference: "order-1" }] });
    expect(afterDelete.status).toBe(201);
    expect(afterDelete.body.data[0].id).not.toBe(invite.id);
  });

  test("one bad row refuses the whole call with 422 naming the row, and writes nothing", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const refused = await create(surveyId, {
      invites: [
        { externalReference: "order-1", embeddedData: { agent: "Dana" } },
        { externalReference: "order-2", embeddedData: { agnet: "Sam" } },
      ],
    });

    expect(refused.status).toBe(422);
    expect(issueNames(refused.body)).toEqual(["invites[1].embeddedData.agnet"]);
    expect(await inviteCount(surveyId)).toBe(0);
  });

  test("refuses by name a locked field, a computed field and a reserved name", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const refused = await create(surveyId, {
      invites: [{ embeddedData: { plan: "pro", score: 3, userAgent: "x", agent: "Dana" } }],
    });

    expect(refused.status).toBe(422);
    expect(issueNames(refused.body).sort()).toEqual([
      "invites[0].embeddedData.plan",
      "invites[0].embeddedData.score",
      "invites[0].embeddedData.userAgent",
    ]);
  });

  test("the same reference twice in one call is refused, naming both rows", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const refused = await create(surveyId, {
      invites: [{ externalReference: "order-1" }, {}, { externalReference: "order-1" }],
    });

    expect(refused.status).toBe(422);
    expect(refused.body.invalid_params).toEqual([
      expect.objectContaining({
        name: "invites[2].externalReference",
        conflictsWith: "invites[0].externalReference",
      }),
    ]);
    expect(await inviteCount(surveyId)).toBe(0);
  });

  test("names at most 50 bad rows", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const refused = await create(surveyId, {
      invites: Array.from({ length: 80 }, () => ({ embeddedData: { unknown: "x" } })),
    });

    expect(refused.status).toBe(422);
    expect(refused.body.invalid_params).toHaveLength(50);
    expect(refused.body.invalid_params[0].name).toBe("invites[0].embeddedData.unknown");
  });

  test("an app survey answers 422 and an archived survey 409 survey_archived", async () => {
    const appSurveyId = await seedSurvey(owner.workspaceId, { type: "app" });
    const archivedSurveyId = await seedSurvey(owner.workspaceId, { archived: true });

    // An app survey has no Link: the survey is refused before the distribution is looked up.
    const app = await create(appSurveyId, { distributionId: "clnolink00000000000000000", invites: [{}] });
    expect(app.status).toBe(422);
    expect(issueNames(app.body)).toEqual(["surveyId"]);

    const archived = await create(archivedSurveyId, { invites: [{}] });
    expect(archived.status).toBe(409);
    expect(archived.body.code).toBe("survey_archived");
  });
});

describe("the Link the invites belong to (ADR 0108)", () => {
  test("an invite reads the Link it was made on, and the list filters by it", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const surveyLinkId = await getSurveyLinkId(surveyId);
    const newsletterId = await seedDistribution({ surveyId, workspaceId: owner.workspaceId });

    const onSurveyLink = await createOne(surveyId);
    const onNewsletter = await create(surveyId, { distributionId: newsletterId, invites: [{}, {}] });
    expect(onNewsletter.status, JSON.stringify(onNewsletter.body)).toBe(201);

    expect((await read(surveyId, onSurveyLink.id)).body.data.distributionId).toBe(surveyLinkId);
    const newsletterInvites = (await list(surveyId, { distributionId: newsletterId })).body.data as {
      id: string;
      distributionId: string;
    }[];
    expect(newsletterInvites.map((invite) => invite.id).sort()).toEqual(
      (onNewsletter.body.data as { id: string }[]).map((invite) => invite.id).sort()
    );
    expect(newsletterInvites.every((invite) => invite.distributionId === newsletterId)).toBe(true);
  });

  test("a draft or paused Link takes invites, whoever its own address lets answer", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    for (const status of ["draft", "paused"] as const) {
      const distributionId = await seedDistribution(
        { surveyId, workspaceId: owner.workspaceId },
        { status, access: "invite_only" }
      );
      const made = await create(surveyId, { distributionId, invites: [{}] });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
    }
  });

  test("no distribution, a QR code, Social post or embed, another survey's Link or an archived Link is refused, and nothing is made", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const otherSurveyId = await seedSurvey(owner.workspaceId);
    const fixture = { surveyId, workspaceId: owner.workspaceId };

    expect((await create(surveyId, { distributionId: undefined, invites: [{}] })).status).toBe(400);
    for (const type of ["qr_code", "social_post", "website_embed", "email_embed"] as const) {
      const refused = await create(surveyId, {
        distributionId: await seedDistribution(fixture, { type }),
        invites: [{}],
      });
      expect(refused.status, type).toBe(422);
      expect(issueNames(refused.body)).toEqual(["distributionId"]);
    }
    const otherSurveys = await create(surveyId, {
      distributionId: await getSurveyLinkId(otherSurveyId),
      invites: [{}],
    });
    expect(otherSurveys.status).toBe(422);
    expect(issueNames(otherSurveys.body)).toEqual(["distributionId"]);
    const archived = await create(surveyId, {
      distributionId: await seedDistribution(fixture, { status: "archived" }),
      invites: [{}],
    });
    expect(archived.status).toBe(409);
    expect(archived.body.code).toBe("distribution_archived");

    expect(await inviteCount(surveyId)).toBe(0);
  });

  test("an external reference stays unique per survey: on another Link it is refused, on its own it returns the invite", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const newsletterId = await seedDistribution({ surveyId, workspaceId: owner.workspaceId });
    const first = await createOne(surveyId, { externalReference: "order-1" });

    const onOtherLink = await create(surveyId, {
      distributionId: newsletterId,
      invites: [{ externalReference: "order-2" }, { externalReference: "order-1" }],
    });
    expect(onOtherLink.status).toBe(422);
    expect(onOtherLink.body.invalid_params).toEqual([
      expect.objectContaining({ name: "invites[1].externalReference", code: "duplicate_identifier" }),
    ]);
    expect(await inviteCount(surveyId)).toBe(1);

    const again = await create(surveyId, { invites: [{ externalReference: "order-1" }] });
    expect(again.status).toBe(200);
    expect(again.body.data[0].id).toBe(first.id);
  });

  test("the stored status moves with the write that changes it; Expired is read from the expiry", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId, { expiresAt: FUTURE() });
    const stored = async () =>
      (await prisma.surveyInvite.findUniqueOrThrow({ where: { id: invite.id }, select: { status: true } }))
        .status;
    expect(await stored()).toBe("created");

    await prisma.surveyInvite.update({ where: { id: invite.id }, data: { openedAt: new Date() } });
    expect(await stored()).toBe("opened");

    await prisma.surveyInvite.update({
      where: { id: invite.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await stored()).toBe("opened");
    expect((await read(surveyId, invite.id)).body.data.status).toBe("expired");

    expect((await revoke(surveyId, invite.id)).body.data.status).toBe("revoked");
    expect(await stored()).toBe("revoked");
    const revoked = (await list(surveyId, { "filter[status][in]": "revoked" })).body.data as { id: string }[];
    expect(revoked.map((row) => row.id)).toEqual([invite.id]);
  });
});

describe("limits at their boundary", () => {
  test(`${SURVEY_INVITES_MAX_ROWS_PER_CREATE} rows are made in one call; one more is refused with 422 and nothing is made`, async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const over = await create(surveyId, {
      invites: Array.from({ length: SURVEY_INVITES_MAX_ROWS_PER_CREATE + 1 }, () => ({})),
    });
    expect(over.status).toBe(422);
    expect(over.body.invalid_params[0]).toMatchObject({ name: "invites", code: "limit_exceeded" });
    expect(over.body.invalid_params[0].reason).toContain(String(SURVEY_INVITES_MAX_ROWS_PER_CREATE));
    expect(await inviteCount(surveyId)).toBe(0);

    const atLimit = await create(surveyId, {
      invites: Array.from({ length: SURVEY_INVITES_MAX_ROWS_PER_CREATE }, () => ({})),
    });
    expect(atLimit.status).toBe(201);
    expect(await inviteCount(surveyId)).toBe(SURVEY_INVITES_MAX_ROWS_PER_CREATE);
  });

  test("a body over 8 MB is refused with 413", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const tooLarge = await create(surveyId, {
      invites: Array.from({ length: 600 }, () => ({ embeddedData: { agent: "x".repeat(15_000) } })),
    });
    expect(tooLarge.status).toBe(413);
    expect(await inviteCount(surveyId)).toBe(0);
  });

  test(`an external reference of ${SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH} characters is taken, one more is refused`, async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const atLimit = await create(surveyId, {
      invites: [{ externalReference: "é".repeat(SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH) }],
    });
    expect(atLimit.status).toBe(201);

    const over = await create(surveyId, {
      invites: [
        { externalReference: "a".repeat(SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH + 1) },
        { externalReference: "" },
        { externalReference: " order-1" },
        { externalReference: "order\u0007" },
      ],
    });
    expect(over.status).toBe(422);
    expect(issueNames(over.body)).toEqual([
      "invites[0].externalReference",
      "invites[1].externalReference",
      "invites[2].externalReference",
      "invites[3].externalReference",
    ]);
    expect(over.body.invalid_params[0].reason).toContain(String(SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH));
    // A length is a limit; a control character or an edge space is a reference that can't be used.
    expect((over.body.invalid_params as InvalidParam[]).map((param) => param.code)).toEqual([
      "limit_exceeded",
      "limit_exceeded",
      "forbidden_identifier",
      "forbidden_identifier",
    ]);
  });

  test(`Embedded Data of ${SURVEY_INVITE_EMBEDDED_DATA_MAX_BYTES} bytes is taken, one more byte is refused`, async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    // `{"agent":"…"}` is 12 bytes around the value.
    const value = (bytes: number) => "x".repeat(bytes - 12);

    const atLimit = await create(surveyId, {
      invites: [{ embeddedData: { agent: value(SURVEY_INVITE_EMBEDDED_DATA_MAX_BYTES) } }],
    });
    expect(atLimit.status, JSON.stringify(atLimit.body)).toBe(201);

    const over = await create(surveyId, {
      invites: [{ embeddedData: { agent: value(SURVEY_INVITE_EMBEDDED_DATA_MAX_BYTES + 1) } }],
    });
    expect(over.status).toBe(422);
    expect(over.body.invalid_params[0]).toMatchObject({
      name: "invites[0].embeddedData",
      code: "limit_exceeded",
    });
  });

  test("an expiry that is not later than now is refused", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const refused = await create(surveyId, {
      invites: [{ expiresAt: new Date(Date.now() - 1000).toISOString() }],
    });
    expect(refused.status).toBe(422);
    expect(issueNames(refused.body)).toEqual(["invites[0].expiresAt"]);
  });

  test(`the list takes ${SURVEY_INVITES_EXTERNAL_REFERENCE_FILTER_MAX} external references, one more is refused with 422`, async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const references = (count: number) => {
      const search = new URLSearchParams();
      for (let i = 0; i < count; i += 1) search.append("filter[externalReference][in]", `order-${i}`);
      return search;
    };

    expect(
      (await listWithParams(surveyId, references(SURVEY_INVITES_EXTERNAL_REFERENCE_FILTER_MAX))).status
    ).toBe(200);
    const over = await listWithParams(surveyId, references(SURVEY_INVITES_EXTERNAL_REFERENCE_FILTER_MAX + 1));
    expect(over.status).toBe(422);
    expect(issueNames(over.body)).toEqual(["filter[externalReference][in]"]);
  });
});

describe("contacts", () => {
  const seedContact = async (attributes: { email?: string; userId?: string }) => {
    const directory = await prisma.workspace.findUniqueOrThrow({
      where: { id: owner.workspaceId },
      select: { contactDirectoryId: true },
    });
    const contact = await prisma.contact.create({
      data: { workspaceId: owner.workspaceId, directoryId: directory.contactDirectoryId },
    });
    for (const [key, value] of Object.entries(attributes)) {
      const attributeKey = await prisma.contactAttributeKey.findFirstOrThrow({
        where: { key, directoryId: directory.contactDirectoryId },
      });
      await prisma.contactAttribute.create({
        data: { contactId: contact.id, attributeKeyId: attributeKey.id, value },
      });
    }
    return contact.id;
  };

  test("names a contact by ID, email or user ID", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const contactId = await seedContact({ email: "dana@example.com", userId: "usr_dana" });

    const created = await create(surveyId, {
      invites: [
        { contact: { id: contactId } },
        { contact: { email: "dana@example.com" } },
        { contact: { userId: "usr_dana" } },
      ],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((created.body.data as { contactId: string }[]).map((row) => row.contactId)).toEqual([
      contactId,
      contactId,
      contactId,
    ]);
  });

  test("a contact nobody matches fails its row unless the call asks for the invite anyway", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const other = await seedOwner("other");
    const foreignContact = await prisma.contact.create({ data: { workspaceId: other.workspaceId } });

    const refused = await create(surveyId, {
      invites: [{ contact: { email: "nobody@example.com" } }, { contact: { id: foreignContact.id } }],
    });
    expect(refused.status).toBe(422);
    expect(issueNames(refused.body)).toEqual(["invites[0].contact", "invites[1].contact"]);

    const anyway = await create(surveyId, {
      onContactNotFound: "createWithoutContact",
      invites: [{ contact: { email: "nobody@example.com" } }],
    });
    expect(anyway.status).toBe(201);
    expect(anyway.body.data[0].contactId).toBeNull();
  });

  test("a call that names a contact needs the contacts licence; one without a contact needs none", async () => {
    vi.mocked(getIsContactsEnabled).mockResolvedValue(false);
    const surveyId = await seedSurvey(owner.workspaceId);
    const existing = await createOne(surveyId, { externalReference: "order-1" });

    // Checked before the rows, so also a row whose reference already has an invite.
    const refused = await create(surveyId, {
      invites: [{ externalReference: existing.externalReference, contact: { email: "dana@example.com" } }],
    });
    expect(refused.status).toBe(403);
    expect(await inviteCount(surveyId)).toBe(1);
  });
});

describe("who gets the link", () => {
  test("a caller who can only read gets every field and link: null", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId, {
      externalReference: "order-1",
      embeddedData: { agent: "Dana" },
    });
    const readOnlyKey = await createReadOnlyKey(owner);

    const single = await read(surveyId, invite.id, readOnlyKey);
    expect(single.status).toBe(200);
    expect(single.body.data).toMatchObject({ id: invite.id, link: null, embeddedData: { agent: "Dana" } });

    const listed = await list(surveyId, {}, readOnlyKey);
    expect(listed.body.data[0]).toMatchObject({ id: invite.id, link: null, externalReference: "order-1" });

    // And it can't make, change or revoke one.
    expect((await create(surveyId, { invites: [{}] }, readOnlyKey)).status).toBe(403);
    expect((await revoke(surveyId, invite.id, readOnlyKey)).status).toBe(403);
  });
});

describe("update, revoke and delete follow what can change when", () => {
  const setTimestamps = (id: string, data: Record<string, Date | null>) =>
    prisma.surveyInvite.update({ where: { id }, data });

  test("Embedded Data merges while the invite was never opened, also when expired", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId, { embeddedData: { agent: "Dana", orderValue: 10 } });
    await setTimestamps(invite.id, { expiresAt: new Date(Date.now() - 1000) });

    const changed = await patch(surveyId, invite.id, {
      embeddedData: { agent: "Sam", orderValue: null },
      expiresAt: FUTURE(),
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.data).toMatchObject({ status: "created", embeddedData: { agent: "Sam" } });
  });

  test("Embedded Data can't change once opened, but the expiry still can", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId, { embeddedData: { agent: "Dana" } });
    await setTimestamps(invite.id, { openedAt: new Date() });

    const refused = await patch(surveyId, invite.id, { embeddedData: { agent: "Sam" }, expiresAt: FUTURE() });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      code: "invalid_invite_state",
      details: { status: "opened", field: "embeddedData" },
    });
    // Both fields in one call are all or nothing.
    expect((await read(surveyId, invite.id)).body.data.expiresAt).toBeNull();

    const moved = await patch(surveyId, invite.id, { expiresAt: null });
    expect(moved.status).toBe(200);
  });

  test("a completed or revoked invite's expiry can't change; a past expiry is 422", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const completed = await createOne(surveyId);
    await setTimestamps(completed.id, {
      openedAt: new Date(),
      startedAt: new Date(),
      completedAt: new Date(),
    });
    const revoked = await createOne(surveyId);
    await revoke(surveyId, revoked.id);
    const live = await createOne(surveyId);

    expect((await patch(surveyId, completed.id, { expiresAt: FUTURE() })).body.details).toEqual({
      status: "completed",
      field: "expiresAt",
    });
    expect((await patch(surveyId, revoked.id, { expiresAt: FUTURE() })).status).toBe(409);
    const past = await patch(surveyId, live.id, { expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(past.status).toBe(422);
    expect(issueNames(past.body)).toEqual(["expiresAt"]);
  });

  test("revoke is final, a repeat changes nothing, and a completed invite can't be revoked", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId);

    const first = await revoke(surveyId, invite.id);
    expect(first.status).toBe(200);
    expect(first.body.data.status).toBe("revoked");
    const second = await revoke(surveyId, invite.id);
    expect(second.status).toBe(200);
    expect(second.body.data.revokedAt).toBe(first.body.data.revokedAt);

    const completed = await createOne(surveyId);
    await setTimestamps(completed.id, {
      openedAt: new Date(),
      startedAt: new Date(),
      completedAt: new Date(),
    });
    const refused = await revoke(surveyId, completed.id);
    expect(refused.status).toBe(409);
    expect(refused.body.details).toEqual({ status: "completed", field: "revoke" });
  });

  test("an invite that has a response can't be deleted", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId);
    await prisma.response.create({ data: { surveyId, inviteId: invite.id, finished: false, data: {} } });
    await setTimestamps(invite.id, { openedAt: new Date(), startedAt: new Date() });

    const refused = await remove(surveyId, invite.id);
    expect(refused.status).toBe(409);
    expect(refused.body.details).toEqual({ status: "started", field: "delete" });
    expect(await inviteCount(surveyId)).toBe(1);
  });

  test("delete works on an archived survey", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId);
    await prisma.survey.update({ where: { id: surveyId }, data: { archivedAt: new Date() } });

    expect((await remove(surveyId, invite.id)).status).toBe(204);
    expect(await inviteCount(surveyId)).toBe(0);
  });
});

describe("list", () => {
  test("filters by status, external reference, Link, contact, workflow and creation time", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const [created, opened, expired] = await Promise.all([
      createOne(surveyId, { externalReference: "order-1" }),
      createOne(surveyId, { externalReference: "order,2" }),
      createOne(surveyId, { externalReference: "order-3" }),
    ]);
    await prisma.surveyInvite.update({ where: { id: opened.id }, data: { openedAt: new Date() } });
    await prisma.surveyInvite.update({
      where: { id: expired.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const workflow = await prisma.workflow.create({
      data: {
        name: "Ask after delivery",
        workspaceId: owner.workspaceId,
        definition: createEmptyWorkflowDefinition(),
      },
    });
    await prisma.surveyInvite.update({ where: { id: created.id }, data: { workflowId: workflow.id } });

    const ids = (response: { body: { data: { id: string }[] } }) =>
      response.body.data.map((row) => row.id).sort();

    expect(ids(await list(surveyId, { "filter[status][in]": "opened,expired" }))).toEqual(
      [opened.id, expired.id].sort()
    );
    // A reference with a comma is one value: the filter reads repeated keys, never splits.
    expect(ids(await list(surveyId, { "filter[externalReference][in]": "order,2" }))).toEqual([opened.id]);
    expect(ids(await list(surveyId, { workflowId: workflow.id }))).toEqual([created.id]);
    expect(ids(await list(surveyId, { distributionId: await getSurveyLinkId(surveyId) }))).toHaveLength(3);
    expect(ids(await list(surveyId, { contactId: "clcontact0000000000000000" }))).toEqual([]);
    expect(
      ids(await list(surveyId, { "filter[createdAt][gt]": new Date(Date.now() + 60_000).toISOString() }))
    ).toEqual([]);
  });

  test("pages with a cursor through rows made in one call, and adds the total on request", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    await create(surveyId, { invites: Array.from({ length: 5 }, () => ({})) });

    const first = await list(surveyId, { limit: 2, includeTotalCount: "true" });
    expect(first.body.meta).toMatchObject({ limit: 2, totalCount: 5 });
    const second = await list(surveyId, { limit: 2, cursor: first.body.meta.nextCursor });
    const third = await list(surveyId, { limit: 2, cursor: second.body.meta.nextCursor });

    const seen = [...first.body.data, ...second.body.data, ...third.body.data].map(
      (row: { id: string }) => row.id
    );
    expect(new Set(seen).size).toBe(5);
    expect(third.body.meta.nextCursor).toBeNull();
    expect(second.body.meta.totalCount).toBeNull();

    // A cursor issued for other filters is refused.
    const mismatched = await list(surveyId, {
      limit: 2,
      cursor: first.body.meta.nextCursor,
      "filter[status][in]": "created",
    });
    expect(mismatched.status).toBe(400);
  });
});

describe("another workspace", () => {
  test("its survey, an invite of another survey and an unknown invite all answer the same 403", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const invite = await createOne(surveyId);
    const otherSurveyId = await seedSurvey(owner.workspaceId);

    const other = await seedOwner("other");
    const otherKey = await createOwnerApiKey(other);

    const foreign = [
      await read(surveyId, invite.id, otherKey),
      await list(surveyId, {}, otherKey),
      await create(surveyId, { invites: [{}] }, otherKey),
      await patch(surveyId, invite.id, { expiresAt: null }, otherKey),
      await revoke(surveyId, invite.id, otherKey),
      await remove(surveyId, invite.id, otherKey),
    ];
    expect(foreign.map((response) => response.status)).toEqual([403, 403, 403, 403, 403, 403]);

    const wrongSurvey = await read(otherSurveyId, invite.id);
    const unknown = await read(surveyId, "clunknown0000000000000000");
    expect(wrongSurvey.status).toBe(403);
    expect(unknown.status).toBe(403);
    expect(unknown.body.detail).toBe(wrongSurvey.body.detail);
    expect(await inviteCount(surveyId)).toBe(1);
  });
});
