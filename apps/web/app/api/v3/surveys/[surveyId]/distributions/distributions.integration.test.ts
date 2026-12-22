import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { POST as archiveRoute } from "@/app/api/v3/surveys/[surveyId]/distributions/[distributionId]/archive/route";
import { POST as pauseRoute } from "@/app/api/v3/surveys/[surveyId]/distributions/[distributionId]/pause/route";
import { POST as publishRoute } from "@/app/api/v3/surveys/[surveyId]/distributions/[distributionId]/publish/route";
import { POST as resumeRoute } from "@/app/api/v3/surveys/[surveyId]/distributions/[distributionId]/resume/route";
import {
  DELETE as deleteRoute,
  GET as getRoute,
  PATCH as patchRoute,
} from "@/app/api/v3/surveys/[surveyId]/distributions/[distributionId]/route";
import { POST as unarchiveRoute } from "@/app/api/v3/surveys/[surveyId]/distributions/[distributionId]/unarchive/route";
import { POST as createRoute, GET as listRoute } from "@/app/api/v3/surveys/[surveyId]/distributions/route";
import { type TApiOwner, callRoute, createOwnerApiKey, seedOwner } from "@/integration/api-routes";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { getIsSpamProtectionEnabled } from "@/modules/ee/license-check/lib/utils";
import { createApiKey } from "@/modules/organization/settings/api-keys/lib/api-key";
import { getLinkEntry } from "@/modules/survey/link/lib/link-entry";

/**
 * The Distributions API against real Postgres and SpiceDB, called the way a client calls it: through the
 * route handlers with a key minted by the real `createApiKey` (spec "Testing Decisions", seam 3). What
 * these prove is what a call answers and what it leaves: the status moves, the delete rules, the Survey
 * link rules, the numbers, 403 across workspaces and for readers who try to write, and that a Link made
 * here opens at its own address with its own settings.
 */

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

// The harness has no licence and no reCAPTCHA keys: spam protection is granted per test.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsSpamProtectionEnabled: vi.fn().mockResolvedValue(false),
}));

let owner: TApiOwner;
let apiKey: string;

const seedSurvey = async (
  workspaceId: string,
  options: { type?: "link" | "app"; archived?: boolean; slug?: string } = {}
): Promise<string> => {
  const survey = await prisma.survey.create({
    data: {
      name: "Event feedback",
      type: options.type ?? "link",
      status: "inProgress",
      workspaceId,
      archivedAt: options.archived ? new Date() : null,
      visibility: "workspace",
      slug: options.slug,
    },
    select: { id: true },
  });
  await synchronizeAuthzedIntegrationFixture();
  return survey.id;
};

const surveyLinkOf = async (surveyId: string) =>
  prisma.distribution.findFirstOrThrow({ where: { surveyId, isSurveyLink: true }, select: { id: true } });

const createReadOnlyKey = async (target: TApiOwner): Promise<string> => {
  const { actualKey } = await createApiKey(target.organizationId, target.userId, {
    label: "read only",
    workspacePermissions: [{ workspaceId: target.workspaceId, permission: "read" }],
    organizationAccess: { accessControl: { read: false, write: false } },
  });
  await synchronizeAuthzedIntegrationFixture();
  return actualKey;
};

const list = (surveyId: string, query: Record<string, string | number> = {}, key = apiKey) =>
  callRoute(listRoute, {
    path: `/api/v3/surveys/${surveyId}/distributions`,
    params: { surveyId },
    query,
    apiKey: key,
  });

const create = (surveyId: string, body: unknown, key = apiKey) =>
  callRoute(createRoute, {
    method: "POST",
    path: `/api/v3/surveys/${surveyId}/distributions`,
    params: { surveyId },
    apiKey: key,
    body,
  });

const read = (surveyId: string, distributionId: string, key = apiKey) =>
  callRoute(getRoute, {
    path: `/api/v3/surveys/${surveyId}/distributions/${distributionId}`,
    params: { surveyId, distributionId },
    apiKey: key,
  });

const patch = (surveyId: string, distributionId: string, body: unknown, key = apiKey) =>
  callRoute(patchRoute, {
    method: "PATCH",
    path: `/api/v3/surveys/${surveyId}/distributions/${distributionId}`,
    params: { surveyId, distributionId },
    apiKey: key,
    body,
  });

const remove = (surveyId: string, distributionId: string, key = apiKey) =>
  callRoute(deleteRoute, {
    method: "DELETE",
    path: `/api/v3/surveys/${surveyId}/distributions/${distributionId}`,
    params: { surveyId, distributionId },
    apiKey: key,
  });

const ACTION_ROUTES = {
  publish: publishRoute,
  pause: pauseRoute,
  resume: resumeRoute,
  archive: archiveRoute,
  unarchive: unarchiveRoute,
} as const;

const act = (action: keyof typeof ACTION_ROUTES, surveyId: string, distributionId: string, key = apiKey) =>
  callRoute(ACTION_ROUTES[action], {
    method: "POST",
    path: `/api/v3/surveys/${surveyId}/distributions/${distributionId}/${action}`,
    params: { surveyId, distributionId },
    apiKey: key,
  });

const namesOf = (body: { data: unknown }) => (body.data as { name: string }[]).map((d) => d.name);

const createLink = async (surveyId: string, body: Record<string, unknown> = {}) => {
  const created = await create(surveyId, { name: "Newsletter", type: "link", ...body });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.data as { id: string; status: string; link: string; updatedAt: string };
};

const seedInvite = (surveyId: string, distributionId: string, workspaceId: string, n: number) =>
  prisma.surveyInvite.create({
    data: {
      surveyId,
      workspaceId,
      distributionId,
      tokenHash: `hash-${distributionId}-${n}`,
      tokenEncrypted: "encrypted",
      source: "api",
    },
  });

beforeEach(async () => {
  await resetDb();
  vi.mocked(getIsSpamProtectionEnabled).mockResolvedValue(false);
  owner = await seedOwner();
  apiKey = await createOwnerApiKey(owner);
});

describe("list", () => {
  test("a link survey lists its Survey link first, at the survey's own address", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);

    const listed = await list(surveyId);

    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(listed.headers.get("cache-control")).toBe("private, no-store");
    expect(namesOf(listed.body)).toEqual(["Survey link", "Newsletter"]);
    expect(listed.body.data[0]).toMatchObject({
      surveyId,
      type: "link",
      status: "active",
      isSurveyLink: true,
      access: "anyone",
      link: expect.stringMatching(new RegExp(`/s/${surveyId}$`)),
    });
    expect(listed.body.data[1]).toMatchObject({
      id: link.id,
      isSurveyLink: false,
      status: "draft",
      link: expect.stringMatching(new RegExp(`/s/${link.id}$`)),
    });
    expect(listed.body.meta).toEqual({ limit: 50, nextCursor: null, totalCount: null });
  });

  test("filters by status and pages with a cursor", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const first = await createLink(surveyId, { name: "One" });
    await createLink(surveyId, { name: "Two" });
    await act("publish", surveyId, first.id);
    await act("archive", surveyId, first.id);

    const notArchived = await list(surveyId, {
      "filter[status][in]": "draft,active,paused",
      includeTotalCount: "true",
    });
    expect(namesOf(notArchived.body)).toEqual(["Survey link", "Two"]);
    expect(notArchived.body.meta.totalCount).toBe(2);

    const page1 = await list(surveyId, { limit: 2 });
    expect(page1.body.data).toHaveLength(2);
    const page2 = await list(surveyId, { limit: 2, cursor: page1.body.meta.nextCursor });
    expect(namesOf(page2.body)).toEqual(["Two"]);
    expect(page2.body.meta.nextCursor).toBeNull();
  });

  test("an unknown query parameter is a 400", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    expect((await list(surveyId, { foo: "bar" })).status).toBe(400);
  });
});

describe("create", () => {
  test("makes a draft Link with its settings, and never returns the PIN", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);

    const created = await create(surveyId, {
      name: "  Event  ",
      type: "link",
      access: "invite_only",
      pin: "4821",
      isVerifyEmailEnabled: true,
      shareCard: { title: { "en-US": "Tell us about the event" }, ogImage: "https://example.com/a.png" },
      slug: "event-2027",
    });

    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.headers.get("location")).toBe(
      `/api/v3/surveys/${surveyId}/distributions/${created.body.data.id}`
    );
    expect(created.body.data).toMatchObject({
      name: "Event",
      type: "link",
      status: "draft",
      isSurveyLink: false,
      access: "invite_only",
      hasPin: true,
      isVerifyEmailEnabled: true,
      recaptcha: { enabled: false, threshold: 0.1 },
      shareCard: { title: { "en-US": "Tell us about the event" }, ogImage: "https://example.com/a.png" },
      slug: "event-2027",
      stats: { opens: 0, responses: 0, completedResponses: 0, completionRate: 0, invites: 0 },
    });
    expect(JSON.stringify(created.body)).not.toContain("4821");

    const stored = await prisma.distribution.findUniqueOrThrow({ where: { id: created.body.data.id } });
    expect(stored).toMatchObject({
      pin: "4821",
      workspaceId: owner.workspaceId,
      metadata: { title: { default: "Tell us about the event" }, ogImage: "https://example.com/a.png" },
    });
  });

  test("refuses an app survey with 422 and an archived survey with 409, making nothing", async () => {
    const appSurveyId = await seedSurvey(owner.workspaceId, { type: "app" });
    const archivedId = await seedSurvey(owner.workspaceId, { archived: true });

    const app = await create(appSurveyId, { name: "Newsletter", type: "link" });
    const archived = await create(archivedId, { name: "Newsletter", type: "link" });

    expect(app.status).toBe(422);
    expect(archived.status).toBe(409);
    expect(archived.body.code).toBe("survey_archived");
    expect(await prisma.distribution.count({ where: { isSurveyLink: false } })).toBe(0);
  });

  test("a survey holds at most 250 distributions, the Survey link included: one more is a 422", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    await prisma.distribution.createMany({
      data: Array.from({ length: 248 }, (_, index) => ({
        name: `QR code ${index}`,
        type: "qr_code" as const,
        surveyId,
        workspaceId: owner.workspaceId,
      })),
    });

    const last = await create(surveyId, { name: "Poster", type: "qr_code" });
    expect(last.status, JSON.stringify(last.body)).toBe(201);

    const over = await create(surveyId, { name: "One too many", type: "qr_code" });
    expect(over.status).toBe(422);
    expect(over.body).toMatchObject({
      invalid_params: [expect.objectContaining({ name: "surveyId", code: "limit_exceeded" })],
    });
    expect(await prisma.distribution.count({ where: { surveyId } })).toBe(250);
  });

  test("only a Link can be invite-only or have a pretty URL", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);

    const refused = await create(surveyId, {
      name: "Poster",
      type: "qr_code",
      access: "invite_only",
      slug: "poster",
    });

    expect(refused.status).toBe(422);
    expect((refused.body.invalid_params as { name: string }[]).map((p) => p.name)).toEqual([
      "access",
      "slug",
    ]);
  });

  test("a share card in a language the survey doesn't have is a 422", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const refused = await create(surveyId, {
      name: "Newsletter",
      type: "link",
      shareCard: { title: { fr: "Bonjour" } },
    });
    expect(refused.status).toBe(422);
  });

  test("a slug another survey or distribution holds is a 409", async () => {
    await seedSurvey(owner.workspaceId, { slug: "taken-by-survey" });
    const surveyId = await seedSurvey(owner.workspaceId);
    await createLink(surveyId, { slug: "taken-by-link" });

    const bySurvey = await create(surveyId, { name: "A", type: "link", slug: "taken-by-survey" });
    const byLink = await create(surveyId, { name: "B", type: "link", slug: "taken-by-link" });

    expect(bySurvey.status).toBe(409);
    expect(bySurvey.body.code).toBe("distribution_slug_taken");
    expect(byLink.status).toBe(409);
    expect(byLink.body.code).toBe("distribution_slug_taken");
  });

  test("reCAPTCHA needs spam protection", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const body = { name: "Newsletter", type: "link", recaptcha: { enabled: true, threshold: 0.5 } };

    const refused = await create(surveyId, body);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("spam_protection_not_enabled");

    vi.mocked(getIsSpamProtectionEnabled).mockResolvedValue(true);
    const made = await create(surveyId, body);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.data.recaptcha).toEqual({ enabled: true, threshold: 0.5 });
  });
});

describe("access", () => {
  test("a reader sees distributions and their links but changes nothing", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);
    const readOnly = await createReadOnlyKey(owner);

    expect((await list(surveyId, {}, readOnly)).status).toBe(200);
    const read1 = await read(surveyId, link.id, readOnly);
    expect(read1.status).toBe(200);
    expect(read1.body.data.link).toBe(link.link);

    expect((await create(surveyId, { name: "X", type: "link" }, readOnly)).status).toBe(403);
    expect((await patch(surveyId, link.id, { name: "X" }, readOnly)).status).toBe(403);
    expect((await act("publish", surveyId, link.id, readOnly)).status).toBe(403);
    expect((await remove(surveyId, link.id, readOnly)).status).toBe(403);
    expect(await prisma.distribution.findUniqueOrThrow({ where: { id: link.id } })).toMatchObject({
      name: "Newsletter",
      status: "draft",
    });
  });

  test("another workspace's survey, and a distribution of another survey, answer 403", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const otherSurveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);
    const stranger = await seedOwner("stranger");
    const strangerKey = await createOwnerApiKey(stranger);

    expect((await list(surveyId, {}, strangerKey)).status).toBe(403);
    expect((await read(surveyId, link.id, strangerKey)).status).toBe(403);
    expect((await create(surveyId, { name: "X", type: "link" }, strangerKey)).status).toBe(403);

    const viaOtherSurvey = await read(otherSurveyId, link.id);
    expect(viaOtherSurvey.status).toBe(403);
    expect((await remove(otherSurveyId, link.id)).status).toBe(403);
    expect(await prisma.distribution.count({ where: { id: link.id } })).toBe(1);
  });
});

describe("status moves", () => {
  test("draft → active → paused → active → archived → paused", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);

    const steps: [keyof typeof ACTION_ROUTES, string][] = [
      ["publish", "active"],
      ["pause", "paused"],
      ["resume", "active"],
      ["archive", "archived"],
      ["unarchive", "paused"],
    ];
    for (const [action, status] of steps) {
      const moved = await act(action, surveyId, link.id);
      expect(moved.status, `${action}: ${JSON.stringify(moved.body)}`).toBe(200);
      expect(moved.body.data.status).toBe(status);
    }
  });

  test("a move the status doesn't allow is a 409 that names the status and the move", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);

    const refused = await act("pause", surveyId, link.id);

    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      code: "invalid_distribution_state",
      details: { status: "draft", action: "pause" },
    });
    expect((await act("archive", surveyId, link.id)).body.code).toBe("invalid_distribution_state");
  });

  test("repeating a move answers 200 and changes nothing", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);
    await act("publish", surveyId, link.id);
    const before = await prisma.distribution.findUniqueOrThrow({ where: { id: link.id } });

    const again = await act("publish", surveyId, link.id);

    expect(again.status).toBe(200);
    expect(again.body.data.status).toBe("active");
    const after = await prisma.distribution.findUniqueOrThrow({ where: { id: link.id } });
    expect(after.updatedAt).toEqual(before.updatedAt);
  });

  test("the Survey link can be paused and resumed but never archived", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const { id } = await surveyLinkOf(surveyId);

    expect((await act("pause", surveyId, id)).body.data.status).toBe("paused");
    const archived = await act("archive", surveyId, id);
    expect(archived.status).toBe(409);
    expect(archived.body.code).toBe("survey_link_not_removable");
    expect((await act("resume", surveyId, id)).body.data.status).toBe("active");
  });
});

describe("update", () => {
  test("renames any distribution, the Survey link included", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const { id } = await surveyLinkOf(surveyId);

    const renamed = await patch(surveyId, id, { name: "Website footer" });

    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body.data).toMatchObject({ name: "Website footer", isSurveyLink: true });
  });

  test("the Survey link's settings are written back to its survey", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const { id } = await surveyLinkOf(surveyId);

    const changed = await patch(surveyId, id, { pin: "1234", access: "invite_only" });

    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.data).toMatchObject({ hasPin: true, access: "invite_only" });
    const survey = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyId },
      select: { pin: true, singleUse: true },
    });
    expect(survey.pin).toBe("1234");
    expect(survey.singleUse).toMatchObject({ enabled: true });
  });

  test("clears a PIN with null and leaves fields it isn't sent alone", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId, { pin: "4821", isVerifyEmailEnabled: true });

    const cleared = await patch(surveyId, link.id, { pin: null });

    expect(cleared.body.data).toMatchObject({
      hasPin: false,
      isVerifyEmailEnabled: true,
      name: "Newsletter",
    });
  });

  test("a blank name is a 422", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);
    expect((await patch(surveyId, link.id, { name: "   " })).status).toBe(422);
  });

  test("with expectedUpdatedAt, a change made since the read is a 409 that writes nothing", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);
    const readAt = link.updatedAt;

    const first = await patch(surveyId, link.id, { name: "Spring mailing", expectedUpdatedAt: readAt });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const currentUpdatedAt = (first.body.data as { updatedAt: string }).updatedAt;
    expect(currentUpdatedAt).not.toBe(readAt);

    // A second editor still holding the first read.
    const stale = await patch(surveyId, link.id, { pin: "4821", expectedUpdatedAt: readAt });

    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({
      code: "conflict",
      details: { expectedUpdatedAt: readAt, currentUpdatedAt },
    });
    expect((await read(surveyId, link.id)).body.data).toMatchObject({
      name: "Spring mailing",
      hasPin: false,
    });
  });
});

describe("delete", () => {
  test("deletes a distribution without responses, with its invites, and keeps its displays", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);
    await act("publish", surveyId, link.id);
    await seedInvite(surveyId, link.id, owner.workspaceId, 1);
    await seedInvite(surveyId, link.id, owner.workspaceId, 2);
    const display = await prisma.display.create({ data: { surveyId, distributionId: link.id } });

    const deleted = await remove(surveyId, link.id);

    expect(deleted.status).toBe(204);
    expect(await prisma.distribution.count({ where: { id: link.id } })).toBe(0);
    expect(await prisma.surveyInvite.count({ where: { surveyId } })).toBe(0);
    expect(
      await prisma.display.findUniqueOrThrow({ where: { id: display.id }, select: { distributionId: true } })
    ).toEqual({ distributionId: null });
  });

  test("refuses a distribution with responses", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);
    await prisma.response.create({ data: { surveyId, distributionId: link.id } });

    const refused = await remove(surveyId, link.id);

    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("distribution_has_responses");
    expect(await prisma.distribution.count({ where: { id: link.id } })).toBe(1);
  });

  test("never deletes the Survey link", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const { id } = await surveyLinkOf(surveyId);

    const refused = await remove(surveyId, id);

    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("survey_link_not_removable");
    expect(await prisma.distribution.count({ where: { id } })).toBe(1);
  });
});

describe("numbers", () => {
  test("count opens, responses, completion and invites per distribution; unattributed rows are the Survey link's", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const surveyLink = await surveyLinkOf(surveyId);
    const link = await createLink(surveyId);

    await prisma.display.createMany({
      data: [
        { surveyId, distributionId: link.id },
        { surveyId, distributionId: link.id },
        { surveyId, distributionId: link.id },
        { surveyId, distributionId: surveyLink.id },
        { surveyId, distributionId: null },
      ],
    });
    await prisma.response.createMany({
      data: [
        { surveyId, distributionId: link.id, finished: true },
        { surveyId, distributionId: link.id, finished: false },
        { surveyId, distributionId: null, finished: true },
      ],
    });
    await seedInvite(surveyId, link.id, owner.workspaceId, 1);
    await seedInvite(surveyId, link.id, owner.workspaceId, 2);
    await prisma.surveyInvite.create({
      data: {
        surveyId,
        workspaceId: owner.workspaceId,
        distributionId: null,
        tokenHash: "hash-unattributed",
        tokenEncrypted: "encrypted",
        source: "api",
      },
    });

    const listed = await list(surveyId);
    const byName = Object.fromEntries(
      (listed.body.data as { name: string; stats: unknown }[]).map((d) => [d.name, d.stats])
    );

    expect(byName["Newsletter"]).toEqual({
      opens: 3,
      responses: 2,
      completedResponses: 1,
      completionRate: 33.33,
      invites: 2,
    });
    expect(byName["Survey link"]).toEqual({
      opens: 2,
      responses: 1,
      completedResponses: 1,
      completionRate: 50,
      invites: 1,
    });
    expect((await read(surveyId, link.id)).body.data.stats).toEqual(byName["Newsletter"]);
  });
});

describe("a Link made through the API", () => {
  test("opens at its own address with its own PIN and who may answer, and pausing it stops only it", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const pinned = await createLink(surveyId, { name: "Event", pin: "4821" });
    const inviteOnly = await createLink(surveyId, { name: "Members", access: "invite_only" });

    expect(await getLinkEntry({ linkId: pinned.id, surface: "link_page" })).toMatchObject({
      decision: "inactive",
      isScheduled: true,
    });

    await act("publish", surveyId, pinned.id);
    await act("publish", surveyId, inviteOnly.id);

    expect(await getLinkEntry({ linkId: pinned.id, surface: "link_page" })).toMatchObject({
      decision: "allow",
      distribution: { id: pinned.id },
      gates: { pin: true },
    });
    expect(await getLinkEntry({ linkId: inviteOnly.id, surface: "link_page" })).toMatchObject({
      decision: "link_invalid",
    });

    await act("pause", surveyId, pinned.id);

    expect(await getLinkEntry({ linkId: pinned.id, surface: "link_page" })).toMatchObject({
      decision: "inactive",
      status: "paused",
    });
    expect(await getLinkEntry({ linkId: surveyId, surface: "link_page" })).toMatchObject({
      decision: "allow",
      gates: { pin: false },
    });
  });
});
