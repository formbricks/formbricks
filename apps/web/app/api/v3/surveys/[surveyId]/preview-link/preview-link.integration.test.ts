import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { GET as getSurveyRoute } from "@/app/api/v3/surveys/[surveyId]/route";
import {
  type TApiOwner,
  type TRouteRequest,
  callRoute,
  createOwnerApiKey,
  seedOwner,
  signIn,
} from "@/integration/api-routes";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { resetSurveyVisibilityReadinessMemo, setProjectionScopeReady } from "@/lib/authzed/scope-readiness";
import { hashSecret, hashSha256 } from "@/lib/crypto";
import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";
import { createApiKey } from "@/modules/organization/settings/api-keys/lib/api-key";
import { findSurveyIdByPreviewToken } from "@/modules/survey-preview-link/lib/service";
import { deleteSurvey } from "@/modules/survey/lib/surveys";
import { copySurveyToOtherWorkspace } from "@/modules/survey/list/lib/survey";
import { POST as resetRoute } from "./reset/route";
import { GET as getRoute, PATCH as patchRoute } from "./route";

/**
 * The preview link API against real Postgres and SpiceDB, called the way a client calls it (ENG-8495,
 * ADR 0116): who gets the address and who may change it, what off, on and reset do to it, and what is
 * stored.
 */

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);
vi.mock("@/modules/ee/audit-logs/lib/handler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/audit-logs/lib/handler")>()),
  queueAuditEvent: vi.fn().mockResolvedValue(undefined),
}));

type TCaller = Pick<TRouteRequest, "apiKey" | "cookie">;

let owner: TApiOwner;
let writer: TCaller;

const read = (surveyId: string, caller = writer) =>
  callRoute(getRoute, { path: `/api/v3/surveys/${surveyId}/preview-link`, params: { surveyId }, ...caller });

const patch = (surveyId: string, body: unknown, caller = writer) =>
  callRoute(patchRoute, {
    method: "PATCH",
    path: `/api/v3/surveys/${surveyId}/preview-link`,
    params: { surveyId },
    body,
    ...caller,
  });

const reset = (surveyId: string, caller = writer) =>
  callRoute(resetRoute, {
    method: "POST",
    path: `/api/v3/surveys/${surveyId}/preview-link/reset`,
    params: { surveyId },
    ...caller,
  });

const turnOn = async (surveyId: string): Promise<string> => {
  const result = await patch(surveyId, { enabled: true });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body.data.link as string;
};

const turnOff = (surveyId: string) => patch(surveyId, { enabled: false });

const tokenOf = (link: string) => link.split("/preview/")[1];

const seedSurvey = async (data: Partial<Parameters<typeof prisma.survey.create>[0]["data"]> = {}) => {
  const survey = await prisma.survey.create({
    data: {
      name: "Delivery feedback",
      type: "link",
      status: "draft",
      workspaceId: owner.workspaceId,
      visibility: "workspace",
      ...data,
    } as Parameters<typeof prisma.survey.create>[0]["data"],
    select: { id: true },
  });
  await synchronizeAuthzedIntegrationFixture();
  return survey.id;
};

const createKey = async (permission: "read" | "write"): Promise<TCaller> => {
  const { actualKey } = await createApiKey(owner.organizationId, owner.userId, {
    label: permission,
    workspacePermissions: [{ workspaceId: owner.workspaceId, permission }],
    organizationAccess: { accessControl: { read: false, write: false } },
  });
  await synchronizeAuthzedIntegrationFixture();
  return { apiKey: actualKey };
};

/** A member of the owner's organization who reaches the workspace through a team with this permission. */
const signInMember = async (permission: "read" | "readWrite"): Promise<TCaller> => {
  const email = `${permission.toLowerCase()}@example.com`;
  const password = "Member-Password-1";
  const user = await prisma.user.create({
    data: {
      name: permission,
      email,
      emailVerified: true,
      locale: "en-US",
      memberships: { create: { organizationId: owner.organizationId, role: "member", accepted: true } },
    },
  });
  await prisma.account.create({
    data: {
      userId: user.id,
      type: "credential",
      provider: "credential",
      providerAccountId: user.id,
      password: await hashSecret(password, 4),
    },
  });
  const team = await prisma.team.create({
    data: { name: permission, organizationId: owner.organizationId },
  });
  await prisma.teamUser.create({ data: { role: "contributor", teamId: team.id, userId: user.id } });
  await prisma.workspaceTeam.create({
    data: { permission, teamId: team.id, workspaceId: owner.workspaceId },
  });
  await synchronizeAuthzedIntegrationFixture();
  return { cookie: await signIn({ email, password }) };
};

beforeEach(async () => {
  await resetDb();
  resetSurveyVisibilityReadinessMemo();
  owner = await seedOwner();
  writer = { apiKey: await createOwnerApiKey(owner) };
  vi.mocked(queueAuditEvent).mockClear();
});

describe("on, off and reset", () => {
  test("a survey's link is off, with no address, until someone turns it on", async () => {
    const surveyId = await seedSurvey();

    const before = await read(surveyId);
    expect(before.status, JSON.stringify(before.body)).toBe(200);
    expect(before.body.data).toEqual({ surveyId, enabled: false, link: null });

    const on = await patch(surveyId, { enabled: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.data).toEqual({ surveyId, enabled: true, link: expect.any(String) });
    expect(on.body.data.link).toMatch(/^https?:\/\/[^/]+\/preview\/[0-9A-Za-z]{22}$/);
    expect((await read(surveyId)).body.data).toEqual(on.body.data);
  });

  test("off, then on, brings back the same address; while off nobody gets it", async () => {
    const surveyId = await seedSurvey();
    const link = await turnOn(surveyId);

    const off = await turnOff(surveyId);
    expect(off.body.data).toEqual({ surveyId, enabled: false, link: null });
    expect((await read(surveyId)).body.data.link).toBeNull();
    expect(await findSurveyIdByPreviewToken(tokenOf(link))).toBeNull();

    expect(await turnOn(surveyId)).toBe(link);
    expect(await findSurveyIdByPreviewToken(tokenOf(link))).toBe(surveyId);
  });

  test("turning off a link that was never on leaves it off", async () => {
    const surveyId = await seedSurvey();
    const off = await turnOff(surveyId);
    expect(off.status).toBe(200);
    expect(off.body.data).toEqual({ surveyId, enabled: false, link: null });
  });

  test("two first turn-ons at once give both callers the same address", async () => {
    const surveyId = await seedSurvey();
    const results = await Promise.all(Array.from({ length: 4 }, () => patch(surveyId, { enabled: true })));

    expect(results.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    expect(new Set(results.map(({ body }) => body.data.link as string)).size).toBe(1);
  });

  test("a reset returns a new address, and the old token no longer finds the survey", async () => {
    const surveyId = await seedSurvey();
    const old = await turnOn(surveyId);

    const result = await reset(surveyId);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.body.data.enabled).toBe(true);
    const link = result.body.data.link as string;
    expect(link).not.toBe(old);

    expect(await findSurveyIdByPreviewToken(tokenOf(old))).toBeNull();
    expect(await findSurveyIdByPreviewToken(tokenOf(link))).toBe(surveyId);
  });

  test("a reset while off replaces the address and leaves the link off", async () => {
    const surveyId = await seedSurvey();
    const old = await turnOn(surveyId);
    await turnOff(surveyId);

    expect((await reset(surveyId)).body.data).toEqual({ surveyId, enabled: false, link: null });
    expect(await turnOn(surveyId)).not.toBe(old);
    expect(await findSurveyIdByPreviewToken(tokenOf(old))).toBeNull();
  });

  test("a reset of a link that was never on changes nothing", async () => {
    const surveyId = await seedSurvey();
    const result = await reset(surveyId);
    expect(result.status).toBe(200);
    expect(result.body.data).toEqual({ surveyId, enabled: false, link: null });
  });

  test.each([
    { type: "link", status: "draft" },
    { type: "link", status: "paused", publishOn: new Date("2030-01-08T09:00:00.000Z") },
    { type: "link", status: "inProgress" },
    { type: "link", status: "paused" },
    { type: "link", status: "completed" },
    { type: "app", status: "draft" },
    { type: "app", status: "inProgress" },
    { type: "link", status: "completed", archivedAt: new Date("2026-12-01T00:00:00.000Z") },
    { type: "app", status: "paused", archivedAt: new Date("2026-12-01T00:00:00.000Z") },
  ] as const)("works for a survey with %o", async (data) => {
    const surveyId = await seedSurvey(data);
    const link = await turnOn(surveyId);
    expect(await findSurveyIdByPreviewToken(tokenOf(link))).toBe(surveyId);
    expect((await reset(surveyId)).body.data.link).not.toBe(link);
    expect((await turnOff(surveyId)).body.data).toEqual({ surveyId, enabled: false, link: null });
  });

  test.each([[{}], [{ enabled: "true" }], [{ enabled: true, link: "https://example.com" }]])(
    "refuses the body %j with 400 and leaves the link off",
    async (body) => {
      const surveyId = await seedSurvey();
      expect((await patch(surveyId, body)).status).toBe(400);
      expect((await read(surveyId)).body.data.enabled).toBe(false);
    }
  );
});

describe("who may do what", () => {
  test.each([
    ["key", () => createKey("read")],
    ["member", () => signInMember("read")],
  ])("a read-only %s gets the address while the link is on, and can't change it", async (_label, make) => {
    const surveyId = await seedSurvey();
    const reader = await make();
    const link = await turnOn(surveyId);

    expect((await read(surveyId, reader)).body.data).toEqual({ surveyId, enabled: true, link });
    expect((await patch(surveyId, { enabled: false }, reader)).status).toBe(403);
    expect((await reset(surveyId, reader)).status).toBe(403);
    expect((await read(surveyId)).body.data).toEqual({ surveyId, enabled: true, link });

    await turnOff(surveyId);
    expect((await read(surveyId, reader)).body.data).toEqual({ surveyId, enabled: false, link: null });
    expect((await patch(surveyId, { enabled: true }, reader)).status).toBe(403);
    expect((await read(surveyId)).body.data.enabled).toBe(false);
  });

  test.each([
    ["key", () => createKey("write")],
    ["member", () => signInMember("readWrite")],
  ])("a %s with write can't read or change a Restricted survey's link", async (_label, make) => {
    await setProjectionScopeReady("survey", "integration");
    resetSurveyVisibilityReadinessMemo();
    const caller = await make();
    const visible = await seedSurvey();
    const restricted = await seedSurvey({ visibility: "restricted", ownerId: owner.userId });
    const ownerSession = { cookie: await signIn(owner) };
    const on = await patch(restricted, { enabled: true }, ownerSession);
    expect(on.status, JSON.stringify(on.body)).toBe(200);

    // The same caller changes a survey it can see, so the refusals below come from the restriction.
    expect((await patch(visible, { enabled: true }, caller)).status).toBe(200);

    const refused = await read(restricted, caller);
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).not.toContain("/preview/");
    expect((await patch(restricted, { enabled: false }, caller)).status).toBe(403);
    expect((await reset(restricted, caller)).status).toBe(403);
    expect((await read(restricted, ownerSession)).body.data).toEqual(on.body.data);
  });

  test("another organization's survey and an unknown one answer the same 403", async () => {
    const surveyId = await seedSurvey();
    await turnOn(surveyId);
    const stranger = { apiKey: await createOwnerApiKey(await seedOwner("stranger")) };

    const foreign = await read(surveyId, stranger);
    const unknown = await read("clunknown000000000000001", stranger);
    expect([foreign.status, unknown.status]).toEqual([403, 403]);
    expect(foreign.body.detail).toBe(unknown.body.detail);
    expect((await patch(surveyId, { enabled: false }, stranger)).status).toBe(403);
    expect((await reset(surveyId, stranger)).status).toBe(403);
  });
});

describe("where the token is", () => {
  test("it is stored as a hash and an encrypted copy, never as itself", async () => {
    const surveyId = await seedSurvey();
    const token = tokenOf(await turnOn(surveyId));

    const stored = await prisma.surveyPreviewLink.findUniqueOrThrow({ where: { surveyId } });
    expect(stored.tokenHash).toBe(hashSha256(token));
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  test("a read of the survey doesn't carry it", async () => {
    const surveyId = await seedSurvey();
    const token = tokenOf(await turnOn(surveyId));
    const stored = await prisma.surveyPreviewLink.findUniqueOrThrow({ where: { surveyId } });

    const survey = await callRoute(getSurveyRoute, {
      path: `/api/v3/surveys/${surveyId}`,
      params: { surveyId },
      ...writer,
    });
    expect(survey.status, JSON.stringify(survey.body)).toBe(200);
    for (const secret of [token, stored.tokenHash, stored.tokenEncrypted]) {
      expect(JSON.stringify(survey.body)).not.toContain(secret);
    }
  });

  test("a value that isn't 22 letters and digits is refused before any database read", async () => {
    const lookup = vi.spyOn(prisma.surveyPreviewLink, "findUnique");
    for (const value of ["", "Q8xT2mVb7LpZ4nRc9KdWf", "Q8xT2mVb7LpZ4nRc9KdWfA1", "Q8xT2mVb7LpZ4nRc9KdW-A"]) {
      expect(await findSurveyIdByPreviewToken(value)).toBeNull();
    }
    expect(lookup).not.toHaveBeenCalled();
    lookup.mockRestore();
  });

  test("a copy starts with its link off, and deleting the survey deletes its link", async () => {
    const surveyId = await seedSurvey();
    const link = await turnOn(surveyId);

    const copy = await copySurveyToOtherWorkspace(
      owner.workspaceId,
      surveyId,
      owner.workspaceId,
      owner.userId
    );
    await synchronizeAuthzedIntegrationFixture();
    expect((await read(copy.id)).body.data).toEqual({ surveyId: copy.id, enabled: false, link: null });
    expect(await turnOn(copy.id)).not.toBe(link);

    await deleteSurvey(surveyId);
    expect(await findSurveyIdByPreviewToken(tokenOf(link))).toBeNull();
    expect(await prisma.surveyPreviewLink.count({ where: { surveyId } })).toBe(0);
  });

  test("a survey that is being deleted is no longer found by its link", async () => {
    const surveyId = await seedSurvey();
    const link = await turnOn(surveyId);
    await prisma.survey.update({ where: { id: surveyId }, data: { purgingAt: new Date() } });
    expect(await findSurveyIdByPreviewToken(tokenOf(link))).toBeNull();
  });
});

describe("audit log", () => {
  const events = () => vi.mocked(queueAuditEvent).mock.calls.map(([event]) => event);

  test("turning on, turning off and a reset each write one event, without the address", async () => {
    const surveyId = await seedSurvey();
    const first = tokenOf(await turnOn(surveyId));
    const second = tokenOf((await reset(surveyId)).body.data.link);
    await turnOff(surveyId);

    const about = { targetType: "survey", targetId: surveyId, organizationId: owner.organizationId };
    expect(events()).toEqual([
      expect.objectContaining({
        ...about,
        action: "previewLinkChanged",
        status: "success",
        oldObject: { previewLinkEnabled: false },
        newObject: { previewLinkEnabled: true },
      }),
      expect.objectContaining({
        ...about,
        action: "previewLinkReset",
        status: "success",
        newObject: { previewLinkEnabled: true },
      }),
      expect.objectContaining({
        ...about,
        action: "previewLinkChanged",
        status: "success",
        oldObject: { previewLinkEnabled: true },
        newObject: { previewLinkEnabled: false },
      }),
    ]);
    for (const secret of [first, second, "/preview/"]) expect(JSON.stringify(events())).not.toContain(secret);
  });

  test("a call that changes nothing writes no event", async () => {
    const surveyId = await seedSurvey();
    await turnOff(surveyId);
    await reset(surveyId);
    expect(events()).toEqual([]);

    await turnOn(surveyId);
    vi.mocked(queueAuditEvent).mockClear();
    await turnOn(surveyId);
    expect(events()).toEqual([]);
  });
});
