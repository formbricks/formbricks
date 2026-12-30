import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { POST as uploadV1Storage } from "@/app/api/v1/management/storage/route";
import { PUT as updateV1Survey } from "@/app/api/v1/management/surveys/[surveyId]/route";
import { POST as createV1Survey } from "@/app/api/v1/management/surveys/route";
import { POST as createV1Webhook } from "@/app/api/v1/webhooks/route";
import { TApiOwner, callRoute, createOwnerApiKey, seedOwner } from "@/integration/api-routes";
import { resetDb } from "@/integration/reset-db";
import { invalidIdIssue } from "@/modules/api/v2/management/lib/workspace-resolver";
import { POST as createV2Webhook } from "@/modules/api/v2/management/webhooks/route";
import { POST as createV2ContactAttributeKey } from "@/modules/ee/contacts/api/v2/management/contact-attribute-keys/route";
import { PUT as uploadV2Contacts } from "@/modules/ee/contacts/api/v2/management/contacts/bulk/route";
import { POST as createV2Contact } from "@/modules/ee/contacts/api/v2/management/contacts/route";

/**
 * ENG-8286: the workspace a management request body names, through the real wrappers, Postgres and SpiceDB.
 * v2 resolves it in `bodyTransform`, before the route's schema, so an unchecked value reached Prisma: an
 * object as a filter, which told an API key whether another organization's workspace IDs exist (403 against
 * 404), and a number, array or boolean as a 500. A workspace in another organization must answer exactly as
 * a missing one, on v2 and on v1.
 */

type TResolveCallback = (error: NodeJS.ErrnoException | null, addresses: string[]) => void;

// Only external DNS is deterministic: URL parsing and private-address rejection still run normally.
vi.mock("node:dns", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:dns") & { default: typeof import("node:dns") }>();
  return {
    ...actual,
    default: {
      ...actual.default,
      resolve: vi.fn((_host: string, callback: TResolveCallback) => callback(null, ["93.184.216.34"])),
      resolve6: vi.fn((_host: string, callback: TResolveCallback) => callback(null, [])),
    },
  };
});

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

// Contacts is a licensed feature and the harness runs without a license; the gate is not under test here.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(async () => true),
}));

const OWN_LEGACY_ENV = "clegacyownenvironment000";
const OTHER_LEGACY_ENV = "clegacyotherenvironment0";
const MISSING_WORKSPACE = "clworkspacemissing000000";

let owner: TApiOwner;
let other: TApiOwner;
let apiKey: string;

beforeEach(async () => {
  await resetDb();
  owner = await seedOwner("owner");
  other = await seedOwner("other");
  apiKey = await createOwnerApiKey(owner);
  await prisma.workspace.update({
    where: { id: owner.workspaceId },
    data: { legacyEnvironmentId: OWN_LEGACY_ENV },
  });
  await prisma.workspace.update({
    where: { id: other.workspaceId },
    data: { legacyEnvironmentId: OTHER_LEGACY_ENV },
  });
});

/**
 * Every v2 management route that resolves a body workspace ID, with a body shaped for its schema. The resolver
 * answers before the schema runs, so only webhooks is shown to succeed with its body (the own-workspace test).
 */
const V2_ROUTES = [
  {
    name: "POST /webhooks",
    handler: createV2Webhook,
    method: "POST",
    path: "/api/v2/management/webhooks",
    body: {
      name: "Webhook",
      url: "https://example.com/webhook",
      source: "user",
      triggers: ["responseFinished"],
      surveyIds: [],
    },
  },
  {
    name: "POST /contacts",
    handler: createV2Contact,
    method: "POST",
    path: "/api/v2/management/contacts",
    body: { attributes: { email: "probe@example.com" } },
  },
  {
    name: "PUT /contacts/bulk",
    handler: uploadV2Contacts,
    method: "PUT",
    path: "/api/v2/management/contacts/bulk",
    body: {
      contacts: [{ attributes: [{ attributeKey: { key: "email", name: "Email" }, value: "a@example.com" }] }],
    },
  },
  {
    name: "POST /contact-attribute-keys",
    handler: createV2ContactAttributeKey,
    method: "POST",
    path: "/api/v2/management/contact-attribute-keys",
    body: { key: "plan", name: "Plan" },
  },
] as const;

type TV2Route = (typeof V2_ROUTES)[number];

const callV2 = (route: TV2Route, target: Record<string, unknown>) =>
  callRoute(route.handler, {
    method: route.method,
    path: route.path,
    apiKey,
    body: { ...target, ...route.body },
  });

const createWebhookV2 = (target: Record<string, unknown>) => callV2(V2_ROUTES[0], target);

/** What each route may have written, so a refused request is proven to have written nothing. */
const countWrites = async () => ({
  webhooks: await prisma.webhook.count(),
  contacts: await prisma.contact.count(),
  attributeKeys: await prisma.contactAttributeKey.count(),
});

describe.each(V2_ROUTES)("v2 management body workspaceId: $name", (route) => {
  test("answers a workspace in another organization exactly as a missing one", async () => {
    const before = await countWrites();
    const missing = await callV2(route, { workspaceId: MISSING_WORKSPACE });
    expect(missing.status).toBe(404);

    for (const target of [
      { workspaceId: other.workspaceId },
      { workspaceId: OTHER_LEGACY_ENV },
      { environmentId: OTHER_LEGACY_ENV },
    ]) {
      const response = await callV2(route, target);
      expect({ status: response.status, body: response.body }, JSON.stringify(target)).toEqual({
        status: missing.status,
        body: missing.body,
      });
    }
    expect(await countWrites()).toEqual(before);
  });

  test("refuses a filter or any other non-ID value with 422, before it reaches the database", async () => {
    const otherPrefix = other.workspaceId.slice(0, 8);
    expect(owner.workspaceId.startsWith(otherPrefix)).toBe(false);
    const before = await countWrites();

    const probes: Record<string, unknown>[] = [
      { workspaceId: { startsWith: otherPrefix } },
      { workspaceId: { startsWith: owner.workspaceId.slice(0, 8) } },
      { workspaceId: { gte: other.workspaceId, lte: other.workspaceId } },
      { workspaceId: { not: "x" } },
      { workspaceId: { in: [other.workspaceId] } },
      { workspaceId: {} },
      { workspaceId: 123 },
      { workspaceId: [other.workspaceId] },
      { workspaceId: true },
      { environmentId: "not an id" },
    ];

    for (const target of probes) {
      const response = await callV2(route, target);
      expect(response.status, JSON.stringify(target)).toBe(422);
      const field = Object.keys(target)[0] as "workspaceId" | "environmentId";
      expect(response.body.error.details).toEqual([{ field, issue: invalidIdIssue(field) }]);
    }
    expect(await countWrites()).toEqual(before);
  });
});

describe("v2 management body workspaceId", () => {
  test("answers a body that is not a JSON object with 422, not a 500", async () => {
    for (const body of [null, [], "workspace", 1]) {
      const response = await callRoute(createV2Webhook, {
        method: "POST",
        path: "/api/v2/management/webhooks",
        apiKey,
        body,
      });
      expect(response.status, JSON.stringify(body)).toBe(422);
    }
  });

  test("still resolves the key's own workspace by ID or legacy environment ID", async () => {
    for (const target of [
      { workspaceId: owner.workspaceId },
      { workspaceId: OWN_LEGACY_ENV },
      { environmentId: OWN_LEGACY_ENV },
    ]) {
      const response = await createWebhookV2(target);
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      expect(response.body.data.workspaceId).toBe(owner.workspaceId);
    }
  });
});

describe("v1 management body workspaceId", () => {
  const createWebhookV1 = (environmentId: string) =>
    callRoute(createV1Webhook, {
      method: "POST",
      path: "/api/v1/webhooks",
      apiKey,
      body: {
        environmentId,
        name: "Webhook",
        url: "https://example.com/webhook",
        source: "zapier",
        triggers: ["responseFinished"],
        surveyIds: [],
      },
    });

  test("answers a workspace in another organization as a missing one", async () => {
    const missing = await createWebhookV1(MISSING_WORKSPACE);
    expect(missing.status).toBe(404);

    for (const id of [other.workspaceId, OTHER_LEGACY_ENV]) {
      const response = await createWebhookV1(id);
      expect(response.status, id).toBe(404);
      // The 404 names the ID the caller sent, so compare it with that ID swapped out.
      expect(JSON.stringify(response.body).replaceAll(id, "<id>")).toBe(
        JSON.stringify(missing.body).replaceAll(MISSING_WORKSPACE, "<id>")
      );
    }
    expect(await prisma.webhook.count()).toBe(0);
  });

  test.each([
    { path: "/api/v1/webhooks", handler: createV1Webhook },
    { path: "/api/v1/management/surveys", handler: createV1Survey },
    { path: "/api/v1/management/storage", handler: uploadV1Storage },
  ])("answers a body that is not a JSON object with 400, not a 500: $path", async ({ path, handler }) => {
    for (const body of [null, [], "workspace", 1]) {
      const response = await callRoute(handler, { method: "POST", path, apiKey, body });
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(await prisma.webhook.count()).toBe(0);
    expect(await prisma.survey.count()).toBe(0);
  });

  test("answers a survey update whose body is not a JSON object with 400 and leaves the survey alone", async () => {
    const survey = await prisma.survey.create({ data: { name: "Survey", workspaceId: owner.workspaceId } });
    const path = `/api/v1/management/surveys/${survey.id}`;
    for (const body of [null, [], "workspace", 1, true]) {
      const response = await callRoute(updateV1Survey, {
        method: "PUT",
        path,
        apiKey,
        body,
        params: { surveyId: survey.id },
      });
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(await prisma.survey.findUniqueOrThrow({ where: { id: survey.id } })).toMatchObject({
      name: "Survey",
      updatedAt: survey.updatedAt,
    });
  });

  test("still resolves the key's own legacy environment ID", async () => {
    const response = await createWebhookV1(OWN_LEGACY_ENV);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
  });
});
