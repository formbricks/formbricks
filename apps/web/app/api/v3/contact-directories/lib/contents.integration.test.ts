import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { listV3ContactAttributeKeys } from "@/app/api/v3/contact-attribute-keys/lib/operations";
import { listV3ContactAttributeValues } from "@/app/api/v3/contacts/attribute-values/lib/operations";
import { ZV3ContactAttributeValuesQuery } from "@/app/api/v3/contacts/attribute-values/lib/schemas";
import { listV3Contacts } from "@/app/api/v3/contacts/lib/operations";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { listV3Segments } from "@/app/api/v3/segments/lib/operations";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import {
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { resetDb } from "@/integration/reset-db";

/**
 * The contents of a contact directory, read through `/api/v3/contact-directories/{id}/…` (ENG-7746,
 * ADR 0096), against real PostgreSQL and SpiceDB, called the way the routes and the MCP tools call
 * them. Contents follow workspace permissions: read on any workspace linked to the directory reads
 * them; the organization-level Contact directories permission reads none of them.
 *
 * Layout: workspaces A and B share directory D (two contacts, a `plan` key, one shared segment that
 * surveys of A and B use); C has directory F of its own; E is a directory no workspace uses; the
 * foreign organization has its own workspace and directory.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

type TOrganizationAccess = {
  accessControl: { read: boolean; write: boolean };
  contactDirectories?: { read: boolean; write: boolean };
};

type TKey = {
  id: string;
  organizationId: string;
  organizationAccess: TOrganizationAccess;
  workspaceIds: string[];
};

const layout = {
  organizationId: "",
  workspaceA: "",
  workspaceB: "",
  workspaceC: "",
  directoryD: "",
  directoryE: "",
  directoryF: "",
  foreignDirectory: "",
  contacts: [] as string[],
  segmentId: "",
  surveys: { a: "", b: "", bRestricted: "", c: "" },
  users: { owner: "", member: "" },
  keys: {} as Record<"readA" | "readB" | "readC" | "directoriesOnly" | "foreign", TKey>,
};

const apiKeyAuth = (key: TKey): TV3Authentication =>
  ({
    type: "apiKey",
    apiKeyId: key.id,
    organizationId: key.organizationId,
    organizationAccess: key.organizationAccess,
    workspacePermissions: key.workspaceIds.map((workspaceId) => ({
      workspaceId,
      workspaceName: "W",
      permission: "read",
    })),
  }) as never;

const context = (authentication: TV3Authentication) => ({
  authentication,
  requestId: "req",
  instance: "/api/v3/contact-directories",
});

const readers = {
  contacts: (auth: TV3Authentication, contactDirectoryId: string, params: [string, string][] = []) =>
    listV3Contacts({ contactDirectoryId, searchParams: new URLSearchParams(params), ...context(auth) }),
  attributeKeys: (auth: TV3Authentication, contactDirectoryId: string, params: [string, string][] = []) =>
    listV3ContactAttributeKeys({
      contactDirectoryId,
      searchParams: new URLSearchParams(params),
      ...context(auth),
    }),
  attributeValues: (auth: TV3Authentication, contactDirectoryId: string, key = "plan") =>
    listV3ContactAttributeValues({
      contactDirectoryId,
      query: ZV3ContactAttributeValuesQuery.parse({ key }),
      ...context(auth),
    }),
  segments: (auth: TV3Authentication, contactDirectoryId: string, params: [string, string][] = []) =>
    listV3Segments({ contactDirectoryId, searchParams: new URLSearchParams(params), ...context(auth) }),
};

const readAll = (auth: TV3Authentication, contactDirectoryId: string) =>
  Promise.all(Object.values(readers).map((read) => read(auth, contactDirectoryId).then(outcomeOf)));

type TSegmentBody = {
  data: {
    id: string;
    workspaceId?: string;
    surveys: string[];
    activeSurveys: { id: string; name: string }[];
    inactiveSurveys: { id: string; name: string }[];
    filters: { resource: { value: { surveyIds: string[] } } }[];
  }[];
};

const seed = async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Contents Org" } });
  const foreign = await prisma.organization.create({ data: { name: "Foreign Org" } });
  layout.organizationId = organization.id;

  const a = await createWorkspaceWithContactDirectory(organization.id, "A");
  layout.workspaceA = a.workspaceId;
  layout.directoryD = a.directoryId;
  layout.workspaceB = await createWorkspaceOnContactDirectory(organization.id, a.directoryId, "B");
  const c = await createWorkspaceWithContactDirectory(organization.id, "C");
  layout.workspaceC = c.workspaceId;
  layout.directoryF = c.directoryId;
  layout.directoryE = (
    await prisma.contactDirectory.create({
      data: { organizationId: organization.id, name: "Unlinked", matchingKey: "email" },
    })
  ).id;
  const foreignWorkspace = await createWorkspaceWithContactDirectory(foreign.id, "Foreign");
  layout.foreignDirectory = foreignWorkspace.directoryId;

  const planKey = await prisma.contactAttributeKey.create({
    data: { key: "plan", name: "Plan", directoryId: a.directoryId, workspaceId: a.workspaceId },
  });
  // A key of the same name in another directory, which a read of D must never reach.
  await prisma.contactAttributeKey.create({
    data: { key: "tier", name: "Tier", directoryId: c.directoryId, workspaceId: c.workspaceId },
  });
  for (const [workspaceId, plan] of [
    [a.workspaceId, "pro"],
    [layout.workspaceB, "team"],
  ] as const) {
    const contact = await prisma.contact.create({
      data: {
        directoryId: a.directoryId,
        workspaceId,
        attributes: { create: [{ attributeKeyId: planKey.id, value: plan }] },
      },
    });
    layout.contacts.push(contact.id);
  }
  await prisma.contact.create({ data: { directoryId: c.directoryId, workspaceId: c.workspaceId } });

  const owner = await prisma.user.create({ data: { email: "owner@contents.test", name: "Owner" } });
  const member = await prisma.user.create({ data: { email: "member@contents.test", name: "Member" } });
  await prisma.membership.createMany({
    data: [
      { accepted: true, organizationId: organization.id, role: "owner", userId: owner.id },
      { accepted: true, organizationId: organization.id, role: "member", userId: member.id },
    ],
  });
  layout.users = { owner: owner.id, member: member.id };

  const createSurvey = async (workspaceId: string, extra: Record<string, unknown> = {}) =>
    (
      await prisma.survey.create({
        data: {
          name: `Survey ${workspaceId.slice(-4)}`,
          type: "app",
          status: "inProgress",
          workspaceId,
          ...extra,
        },
        select: { id: true },
      })
    ).id;
  layout.surveys = {
    a: await createSurvey(a.workspaceId),
    b: await createSurvey(layout.workspaceB),
    bRestricted: await createSurvey(layout.workspaceB, { visibility: "restricted", ownerId: owner.id }),
    c: await createSurvey(c.workspaceId),
  };

  const segment = await prisma.segment.create({
    data: {
      title: "Shared",
      isPrivate: false,
      workspaceId: a.workspaceId,
      directoryId: a.directoryId,
      surveys: { connect: [{ id: layout.surveys.a }, { id: layout.surveys.b }] },
      filters: [
        {
          id: "clfilter00000000000000001",
          connector: null,
          resource: {
            id: "clresrc000000000000000001",
            root: { type: "surveyInteraction" },
            qualifier: { operator: "haveSeen" },
            value: {
              surveyScope: "specific",
              surveyIds: Object.values(layout.surveys),
              within: { amount: 1, unit: "months" },
            },
          },
        },
      ],
    },
  });
  layout.segmentId = segment.id;

  const NONE = { read: false, write: false };
  const makeKey = async (
    label: string,
    organizationAccess: TOrganizationAccess,
    workspaceIds: string[],
    organizationId = organization.id
  ): Promise<TKey> => {
    const key = await prisma.apiKey.create({
      data: { hashedKey: `${label}-hash`, label, organizationId, organizationAccess },
    });
    for (const workspaceId of workspaceIds) {
      await prisma.apiKeyWorkspace.create({ data: { apiKeyId: key.id, permission: "read", workspaceId } });
    }
    return { id: key.id, organizationId, organizationAccess, workspaceIds };
  };
  layout.keys = {
    readA: await makeKey("read-a", { accessControl: NONE, contactDirectories: NONE }, [a.workspaceId]),
    readB: await makeKey("read-b", { accessControl: NONE, contactDirectories: NONE }, [layout.workspaceB]),
    readC: await makeKey("read-c", { accessControl: NONE, contactDirectories: NONE }, [c.workspaceId]),
    directoriesOnly: await makeKey(
      "directories-only",
      { accessControl: { read: true, write: true }, contactDirectories: { read: true, write: true } },
      []
    ),
    foreign: await makeKey(
      "foreign",
      { accessControl: NONE, contactDirectories: { read: true, write: true } },
      [foreignWorkspace.workspaceId],
      foreign.id
    ),
  };

  await synchronizeAuthzedIntegrationFixture();
};

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

/** The parameters a 400 names, or the status of anything else. */
const invalidParamsOf = async (response: Response): Promise<string[] | number> => {
  if (response.status !== 400) return response.status;
  const body = (await response.json()) as { invalid_params: { name: string }[] };
  return body.invalid_params.map(({ name }) => name);
};

const ALLOWED = Array.from({ length: 4 }, () => ({ status: 200 }));
const FORBIDDEN = Array.from({ length: 4 }, () => ({ status: 403, code: "forbidden" }));

describe("who reads a contact directory's contents", () => {
  test.each([
    ["an API key with read on A", () => apiKeyAuth(layout.keys.readA)],
    ["an API key with read on B only", () => apiKeyAuth(layout.keys.readB)],
    ["an Owner session", () => sessionOf(layout.users.owner)],
  ])("%s reads the directory A and B share", async (_label, auth) => {
    expect(await readAll(auth(), layout.directoryD)).toEqual(ALLOWED);
  });

  test.each([
    ["an API key with read on a workspace of another directory", () => apiKeyAuth(layout.keys.readC)],
    [
      "an API key with only the Contact directories permission (and Access control)",
      () => apiKeyAuth(layout.keys.directoriesOnly),
    ],
    ["an API key of another organization", () => apiKeyAuth(layout.keys.foreign)],
    ["a Member session with no workspace access", () => sessionOf(layout.users.member)],
  ])("%s gets the standard not-permitted problem on every read", async (_label, auth) => {
    expect(await readAll(auth(), layout.directoryD)).toEqual(FORBIDDEN);
  });

  test("a directory no workspace uses is unreachable, even for an Owner", async () => {
    expect(await readAll(sessionOf(layout.users.owner), layout.directoryE)).toEqual(FORBIDDEN);
  });

  test("an unknown directory answers exactly like one the caller can't reach", async () => {
    const owner = sessionOf(layout.users.owner);
    const unknown = await readers.contacts(owner, "clunknown0000000000000000");
    const unreachable = await readers.contacts(apiKeyAuth(layout.keys.readC), layout.directoryD);
    expect(unknown.status).toBe(403);
    expect(await unknown.json()).toEqual(await unreachable.json());
  });

  test("without Contacts on the plan, an authorized caller gets 403 after authorization", async () => {
    entitlement.contacts = false;
    for (const read of Object.values(readers)) {
      const response = await read(apiKeyAuth(layout.keys.readA), layout.directoryD);
      expect(response.status).toBe(403);
      expect(((await response.json()) as { detail: string }).detail).toContain("contacts feature");
    }
    // An unauthorized caller still gets the authorization answer, not the plan.
    const refused = await readers.contacts(apiKeyAuth(layout.keys.readC), layout.directoryD);
    expect(((await refused.json()) as { detail: string }).detail).not.toContain("contacts feature");
  });
});

describe("what a directory's contents read as", () => {
  test("contacts are the directory's, whichever linked workspace created them", async () => {
    const response = await readers.contacts(apiKeyAuth(layout.keys.readB), layout.directoryD, [
      ["filter[attribute.plan][in]", "pro"],
      ["filter[attribute.plan][in]", "team"],
      ["includeTotalCount", "true"],
    ]);
    const body = (await response.json()) as { data: { id: string }[]; meta: { totalCount: number } };
    expect(body.data.map(({ id }) => id).sort()).toEqual([...layout.contacts].sort());
    expect(body.meta.totalCount).toBe(2);
  });

  test("an attribute filter naming another directory's key is a 400 naming it", async () => {
    const response = await readers.contacts(apiKeyAuth(layout.keys.readA), layout.directoryD, [
      ["filter[attribute.tier][eq]", "gold"],
    ]);
    expect(await invalidParamsOf(response)).toEqual(["filter[attribute.tier][eq]"]);
  });

  test("a workspaceId is no longer a parameter of any read", async () => {
    const auth = apiKeyAuth(layout.keys.readA);
    const params: [string, string][] = [["workspaceId", layout.workspaceA]];
    for (const response of [
      await readers.contacts(auth, layout.directoryD, params),
      await readers.attributeKeys(auth, layout.directoryD, params),
      await readers.segments(auth, layout.directoryD, params),
    ]) {
      expect(response.status).toBe(400);
    }
    expect(
      ZV3ContactAttributeValuesQuery.safeParse({ key: "plan", workspaceId: layout.workspaceA }).success
    ).toBe(false);
  });

  test("attribute keys and values are the directory's only", async () => {
    const auth = apiKeyAuth(layout.keys.readB);
    const keys = (await (await readers.attributeKeys(auth, layout.directoryD)).json()) as {
      data: { key: string }[];
    };
    expect(keys.data.map(({ key }) => key)).toContain("plan");
    expect(keys.data.map(({ key }) => key)).not.toContain("tier");

    const values = (await (await readers.attributeValues(auth, layout.directoryD)).json()) as {
      data: { value: string }[];
    };
    expect(values.data.map(({ value }) => value)).toEqual(["pro", "team"]);
    expect(await invalidParamsOf(await readers.attributeValues(auth, layout.directoryD, "tier"))).toEqual([
      "key",
    ]);
  });

  test("a contacts cursor is bound to the directory it was issued for", async () => {
    const first = (await (
      await readers.contacts(sessionOf(layout.users.owner), layout.directoryD, [["limit", "1"]])
    ).json()) as { meta: { nextCursor: string } };
    const rebound = await readers.contacts(sessionOf(layout.users.owner), layout.directoryF, [
      ["cursor", first.meta.nextCursor],
    ]);
    expect(rebound.status).toBe(400);
  });
});

describe("segments read through a shared directory", () => {
  const segmentOf = async (auth: TV3Authentication) => {
    const response = await readers.segments(auth, layout.directoryD);
    expect(response.status).toBe(200);
    const [segment] = ((await response.json()) as TSegmentBody).data;
    return segment;
  };

  test("carry no workspaceId", async () => {
    expect(await segmentOf(apiKeyAuth(layout.keys.readA))).not.toHaveProperty("workspaceId");
  });

  test("list only the surveys of workspaces the caller can read", async () => {
    const readA = await segmentOf(apiKeyAuth(layout.keys.readA));
    expect(readA.surveys).toEqual([layout.surveys.a]);
    expect(readA.activeSurveys.map(({ id }) => id)).toEqual([layout.surveys.a]);

    const readB = await segmentOf(apiKeyAuth(layout.keys.readB));
    expect(readB.surveys).toEqual([layout.surveys.b]);

    const owner = await segmentOf(sessionOf(layout.users.owner));
    expect([...owner.surveys].sort()).toEqual([layout.surveys.a, layout.surveys.b].sort());
  });

  test("keep survey ids of the other linked workspace in filters, and redact hidden and foreign ones", async () => {
    const readB = await segmentOf(apiKeyAuth(layout.keys.readB));
    // B is readable: its restricted survey is hidden from an API key. A is linked but not readable:
    // its survey is kept by id, as the editor needs. C's directory is another: always redacted.
    expect([...readB.filters[0].resource.value.surveyIds].sort()).toEqual(
      [layout.surveys.a, layout.surveys.b].sort()
    );
  });
});
