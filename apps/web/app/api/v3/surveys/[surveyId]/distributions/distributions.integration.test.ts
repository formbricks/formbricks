import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { type TApiOwner, createOwnerApiKey, seedOwner } from "@/integration/api-routes";
import { distributionsApi } from "@/integration/distributions-api";
import { startWhileLocked } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import { getIsSpamProtectionEnabled } from "@/modules/ee/license-check/lib/utils";
import { getLinkEntry } from "@/modules/survey/link/lib/link-entry";

/**
 * The Distributions API against real Postgres and SpiceDB, called the way a client calls it: through the
 * route handlers with a key minted by the real `createApiKey` (spec "Testing Decisions", seam 3). This file
 * covers listing, creating and who may do what, and that a Link made here opens at its own address with its
 * own settings; `distribution-changes.integration.test.ts` covers status moves, updates, deletes and the
 * numbers.
 */

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

// The harness has no licence and no reCAPTCHA keys: spam protection is granted per test.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsSpamProtectionEnabled: vi.fn().mockResolvedValue(false),
}));

let owner: TApiOwner;
let apiKey: string;

const { seedSurvey, createReadOnlyKey, list, create, read, patch, remove, act, namesOf, createLink } =
  distributionsApi(() => apiKey);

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

  test("a survey archived while a distribution is being made gets none", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);

    const made = await startWhileLocked(
      (tx) => tx.survey.update({ where: { id: surveyId }, data: { archivedAt: new Date() } }),
      () => create(surveyId, { name: "Newsletter", type: "link" })
    );

    expect(made.status, JSON.stringify(made.body)).toBe(409);
    expect(made.body.code).toBe("survey_archived");
    expect(await prisma.distribution.count({ where: { surveyId, isSurveyLink: false } })).toBe(0);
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

describe("a Link made through the API", () => {
  test("opens at its own address with its own PIN and who may answer, and pausing it stops only it", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const pinned = await createLink(surveyId, { name: "Event", pin: "4821" });
    const inviteOnly = await createLink(surveyId, { name: "Members", access: "invite_only" });

    expect(await getLinkEntry({ linkId: pinned.id, surface: "link_page" })).toMatchObject({
      decision: "inactive",
      pauseReason: "draft",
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
