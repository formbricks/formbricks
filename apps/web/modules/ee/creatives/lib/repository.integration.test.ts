import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { DEFAULT_CREATIVE_DISTRIBUTION, DEFAULT_CREATIVE_STYLING, type TCreativeState } from "./creative";
import { CreativeReferenceError } from "./creative-errors";
import { type TCreativeRecord, findCreativeRecordsPage } from "./repository";
import { archiveCreative, createCreative, pauseSurveyCreatives, updateCreative } from "./service";

/**
 * The creatives storage against a real PostgreSQL: the list query (the derived-status filter, the
 * keyset walk) and the Destination foreign key, which a mocked repository can't show.
 */

vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

const NOW = new Date("2026-10-15T12:00:00.000Z");
const hoursFromNow = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);

const seedWorkspace = async (label: string) => {
  const organization = await prisma.organization.create({ data: { name: `${label} Org` } });
  const workspace = await prisma.workspace.create({
    data: { name: `${label} Workspace`, organizationId: organization.id },
  });
  const survey = (name: string, status: "inProgress" | "paused") =>
    prisma.survey.create({ data: { name, status, type: "app", workspaceId: workspace.id } });
  const [activeSurvey, pausedSurvey] = await Promise.all([
    survey("Active", "inProgress"),
    survey("Paused", "paused"),
  ]);
  return { organizationId: organization.id, workspaceId: workspace.id, activeSurvey, pausedSurvey };
};

const feedbackButtonState = (overrides: Partial<TCreativeState> = {}): TCreativeState =>
  ({
    type: "feedbackButton",
    content: { label: { "en-US": "Feedback" }, icon: null },
    styling: DEFAULT_CREATIVE_STYLING.feedbackButton,
    name: "Creative",
    status: "inProgress",
    publishedAt: NOW,
    archivedAt: null,
    defaultLanguage: "en-US",
    languages: [],
    destination: null,
    distribution: DEFAULT_CREATIVE_DISTRIBUTION,
    schedule: { startAt: null, endAt: null },
    ...overrides,
  }) as TCreativeState;

const create = (workspaceId: string, overrides: Partial<TCreativeState> = {}): Promise<TCreativeRecord> =>
  createCreative({ workspaceId, createdBy: null, state: feedbackButtonState(overrides) });

const page = (workspaceId: string, query: Partial<Parameters<typeof findCreativeRecordsPage>[0]> = {}) =>
  findCreativeRecordsPage({ workspaceId, sortBy: "name", after: null, take: 50, now: NOW, ...query });

const names = (records: TCreativeRecord[]) => records.map(({ name }) => name);

beforeEach(async () => {
  await resetDb();
});

describe("findCreativeRecordsPage", () => {
  test("filters on the derived display status, and leaves archived creatives out by default", async () => {
    const { workspaceId, activeSurvey, pausedSurvey } = await seedWorkspace("Filter");
    await create(workspaceId, { name: "active", destination: { type: "survey", surveyId: activeSurvey.id } });
    await create(workspaceId, {
      name: "paused with its survey",
      destination: { type: "survey", surveyId: pausedSurvey.id },
    });
    await create(workspaceId, { name: "paused by its author", status: "paused" });
    await create(workspaceId, {
      name: "scheduled",
      destination: { type: "link", url: "https://example.com/help" },
      schedule: { startAt: hoursFromNow(2), endAt: null },
    });
    await create(workspaceId, { name: "ended", schedule: { startAt: null, endAt: hoursFromNow(-2) } });
    await create(workspaceId, { name: "draft", status: "draft", publishedAt: null });
    await create(workspaceId, { name: "archived", archivedAt: hoursFromNow(-1) });

    expect(names(await page(workspaceId, { displayStatuses: ["paused"] }))).toEqual([
      "paused by its author",
      "paused with its survey",
    ]);
    expect(names(await page(workspaceId, { displayStatuses: ["closed", "scheduled"] }))).toEqual([
      "ended",
      "scheduled",
    ]);
    expect(names(await page(workspaceId, { displayStatuses: ["archived"] }))).toEqual(["archived"]);
    expect(names(await page(workspaceId))).not.toContain("archived");
    expect(names(await page(workspaceId))).toHaveLength(6);
  });

  test("counts a published creative the SDK is never sent as paused, not active", async () => {
    const { workspaceId } = await seedWorkspace("Gaps");
    const link = { type: "link" as const, url: "https://example.com/help" };
    await create(workspaceId, { name: "button with a link", destination: link });
    await create(workspaceId, { name: "button with nothing to open" });
    await create(workspaceId, {
      name: "button on no action",
      destination: link,
      distribution: { ...DEFAULT_CREATIVE_DISTRIBUTION, showOn: "action", triggers: [] },
    });
    await create(workspaceId, {
      name: "banner without a button",
      ...({
        type: "banner",
        content: {
          message: { "en-US": [{ text: "Down tonight" }] },
          button: null,
          dismissible: true,
          accessibleName: null,
        },
        styling: DEFAULT_CREATIVE_STYLING.banner,
      } as Partial<TCreativeState>),
    });

    expect(names(await page(workspaceId, { displayStatuses: ["active"] }))).toEqual([
      "banner without a button",
      "button with a link",
    ]);
    expect(names(await page(workspaceId, { displayStatuses: ["paused"] }))).toEqual([
      "button on no action",
      "button with nothing to open",
    ]);
  });

  test("scopes to the workspace and narrows by name, type and survey", async () => {
    const { workspaceId, activeSurvey } = await seedWorkspace("Narrow");
    const other = await seedWorkspace("Other");
    await create(workspaceId, {
      name: "100% feedback",
      destination: { type: "survey", surveyId: activeSurvey.id },
    });
    await create(workspaceId, { name: "100 feedback" });
    await create(other.workspaceId, { name: "100% feedback elsewhere" });

    // `%` is a literal, not a wildcard.
    expect(names(await page(workspaceId, { name: "100%" }))).toEqual(["100% feedback"]);
    expect(names(await page(workspaceId, { surveyId: activeSurvey.id }))).toEqual(["100% feedback"]);
    expect(names(await page(workspaceId, { types: ["banner"] }))).toEqual([]);
  });

  test.each(["name", "updatedAt", "createdAt"] as const)(
    "walks every row exactly once, in order, sorted by %s",
    async (sortBy) => {
      const { workspaceId } = await seedWorkspace(`Walk ${sortBy}`);
      // Duplicate names and shared timestamps put page boundaries inside tie groups.
      for (const name of ["b", "a", "c", "a", "b", "a", "c"]) {
        await create(workspaceId, { name });
      }
      await prisma.creative.updateMany({ where: { workspaceId }, data: { updatedAt: NOW, createdAt: NOW } });

      const seen: TCreativeRecord[] = [];
      let after: { value: string; id: string } | null = null;
      for (let guard = 0; guard < 10; guard++) {
        const rows = await page(workspaceId, { sortBy, after, take: 3 });
        const pageRows = rows.slice(0, 2);
        seen.push(...pageRows);
        const last = pageRows.at(-1);
        if (rows.length <= 2 || !last) break;
        after = { value: sortBy === "name" ? last.name : last[sortBy].toISOString(), id: last.id };
      }

      const ids = seen.map(({ id }) => id);
      expect(new Set(ids).size).toBe(7);
      expect(seen).toHaveLength(7);
      // With identical timestamps the descending ID tie-breaker determines the entire order.
      const expectedOrder =
        sortBy === "name" ? ["a", "a", "a", "b", "b", "c", "c"] : ids.toSorted().reverse();
      expect(sortBy === "name" ? names(seen) : ids).toEqual(expectedOrder);
    }
  );
});

describe("the Destination foreign key", () => {
  test("a creative can only open a survey of its own workspace", async () => {
    const { workspaceId } = await seedWorkspace("Mine");
    const other = await seedWorkspace("Theirs");

    await expect(
      create(workspaceId, { destination: { type: "survey", surveyId: other.activeSurvey.id } })
    ).rejects.toBeInstanceOf(CreativeReferenceError);
    await expect(
      prisma.creative.create({
        data: {
          name: "Raw",
          type: "feedbackButton",
          workspaceId,
          surveyId: other.activeSurvey.id,
          content: {},
          styling: {},
        },
      })
    ).rejects.toThrow("Creative_surveyId_workspaceId_fkey");
  });

  test("blocks deleting a linked survey, but not deleting the workspace that holds both", async () => {
    const { organizationId, workspaceId, activeSurvey } = await seedWorkspace("Cascade");
    await create(workspaceId, { destination: { type: "survey", surveyId: activeSurvey.id } });

    await expect(prisma.survey.delete({ where: { id: activeSurvey.id } })).rejects.toThrow(
      "Creative_surveyId_workspaceId_fkey"
    );

    await prisma.workspace.delete({ where: { id: workspaceId } });
    expect(await prisma.creative.count({ where: { workspaceId } })).toBe(0);
    await prisma.organization.delete({ where: { id: organizationId } });
  });
});

describe("a write to an existing creative", () => {
  test("plans under the row lock from the row as stored, and a lifecycle change writes only its own columns", async () => {
    const { workspaceId, activeSurvey } = await seedWorkspace("Locked");
    const creative = await create(workspaceId, {
      destination: { type: "survey", surveyId: activeSurvey.id },
    });
    // Paused by another request after this one first read the creative.
    await prisma.creative.update({ where: { id: creative.id }, data: { status: "paused" } });

    let lockedWhilePlanning = false;
    const renamed = await updateCreative({
      creativeId: creative.id,
      workspaceId,
      surveyIdToLink: null,
      plan: async (current) => {
        // Another connection can't take the row while the write plans from it.
        await prisma.$queryRaw`SELECT 1 FROM "Creative" WHERE "id" = ${creative.id} FOR UPDATE NOWAIT`.catch(
          () => {
            lockedWhilePlanning = true;
          }
        );
        return { ...current, name: "Renamed" };
      },
    });
    const archived = await archiveCreative(creative.id, workspaceId, NOW);

    expect(lockedWhilePlanning).toBe(true);
    expect(renamed.after).toMatchObject({ name: "Renamed", status: "paused" });
    expect(archived.after).toMatchObject({
      name: "Renamed",
      status: "paused",
      archivedAt: NOW,
      surveyId: activeSurvey.id,
    });
  });
});

// "Keep creatives paused" when a survey resumes (ENG-6602): one request, however many creatives.
describe("pauseSurveyCreatives", () => {
  const opens = (surveyId: string) => ({ destination: { type: "survey" as const, surveyId } });
  const readRow = (id: string) => prisma.creative.findUniqueOrThrow({ where: { id } });

  test("pauses only the survey's own In progress creatives that aren't archived or ended, writing only their status", async () => {
    const { workspaceId, activeSurvey, pausedSurvey } = await seedWorkspace("Pause");
    const other = await seedWorkspace("Pause elsewhere");
    const live = await create(workspaceId, { name: "live", ...opens(activeSurvey.id) });
    const endsLater = await create(workspaceId, {
      name: "ends later",
      schedule: { startAt: null, endAt: hoursFromNow(1) },
      ...opens(activeSurvey.id),
    });
    const untouched = await Promise.all([
      create(workspaceId, { name: "draft", status: "draft", publishedAt: null, ...opens(activeSurvey.id) }),
      create(workspaceId, { name: "paused", status: "paused", ...opens(activeSurvey.id) }),
      create(workspaceId, { name: "closed", status: "completed", ...opens(activeSurvey.id) }),
      create(workspaceId, { name: "archived", archivedAt: hoursFromNow(-1), ...opens(activeSurvey.id) }),
      create(workspaceId, {
        name: "schedule ended",
        schedule: { startAt: null, endAt: hoursFromNow(-1) },
        ...opens(activeSurvey.id),
      }),
      create(workspaceId, { name: "another survey's", ...opens(pausedSurvey.id) }),
      create(other.workspaceId, { name: "another workspace's", ...opens(other.activeSurvey.id) }),
    ]);
    const liveBefore = await readRow(live.id);
    const untouchedBefore = await Promise.all(untouched.map(({ id }) => readRow(id)));

    expect((await pauseSurveyCreatives(activeSurvey.id, workspaceId, NOW))?.sort()).toEqual(
      [live.id, endsLater.id].sort()
    );

    const { status, updatedAt, ...rest } = await readRow(live.id);
    const { status: _status, updatedAt: _updatedAt, ...restBefore } = liveBefore;
    expect(status).toBe("paused");
    expect(updatedAt.getTime()).toBeGreaterThanOrEqual(liveBefore.updatedAt.getTime());
    expect(rest).toEqual(restBefore);
    expect(await Promise.all(untouched.map(({ id }) => readRow(id)))).toEqual(untouchedBefore);
  });

  test("pauses all 251 creatives of a survey in one call", async () => {
    const { workspaceId, activeSurvey } = await seedWorkspace("Many");
    await prisma.creative.createMany({
      data: Array.from({ length: 251 }, (_, index) => ({
        name: `Creative ${index}`,
        type: "feedbackButton" as const,
        status: "inProgress" as const,
        publishedAt: NOW,
        workspaceId,
        surveyId: activeSurvey.id,
        content: {},
        styling: {},
      })),
    });

    const paused = await pauseSurveyCreatives(activeSurvey.id, workspaceId, NOW);

    expect(paused).toHaveLength(251);
    expect(await prisma.creative.count({ where: { surveyId: activeSurvey.id, status: "paused" } })).toBe(251);
  });

  test("answers null, and pauses nothing, for a survey that is not in the workspace", async () => {
    const { workspaceId } = await seedWorkspace("Mine");
    const other = await seedWorkspace("Theirs");
    const theirs = await create(other.workspaceId, opens(other.activeSurvey.id));

    expect(await pauseSurveyCreatives(other.activeSurvey.id, workspaceId, NOW)).toBeNull();
    expect(await pauseSurveyCreatives("clunknownsurvey000000001", workspaceId, NOW)).toBeNull();
    expect((await readRow(theirs.id)).status).toBe("inProgress");
  });
});

describe("Pop-ups", () => {
  const popupState = (surveyId: string | null, overrides: Partial<TCreativeState> = {}): TCreativeState =>
    ({
      ...feedbackButtonState(),
      type: "popup",
      content: {
        accessibleName: null,
        sections: [
          {
            id: "s",
            background: { type: "none" },
            contentPosition: "middle",
            contentBackground: null,
            items: [
              { id: "h", type: "headline", text: { "en-US": "Join our beta" } },
              { id: "q", type: "survey", surveyId },
            ],
          },
        ],
      },
      styling: DEFAULT_CREATIVE_STYLING.popup,
      distribution: { ...DEFAULT_CREATIVE_DISTRIBUTION, delaySeconds: 5 },
      ...overrides,
    }) as TCreativeState;

  const readRow = (id: string) => prisma.creative.findUniqueOrThrow({ where: { id } });
  const readColumns = (id: string) =>
    prisma.creative.findUniqueOrThrow({
      where: { id },
      select: { surveyId: true, brandKitId: true, delaySeconds: true, content: true, styling: true },
    });

  test("a create and a patch keep the survey, the kit and the delay in their columns, and the content JSON without the survey", async () => {
    const { workspaceId, activeSurvey, pausedSurvey } = await seedWorkspace("Pop-up");
    const { defaultBrandKitId } = await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { defaultBrandKitId: true },
    });

    const created = await createCreative({
      workspaceId,
      createdBy: null,
      state: popupState(activeSurvey.id),
    });
    const afterCreate = await readColumns(created.id);
    expect(afterCreate).toMatchObject({
      surveyId: activeSurvey.id,
      brandKitId: defaultBrandKitId,
      delaySeconds: 5,
    });
    expect(JSON.stringify(afterCreate.content)).not.toContain(activeSurvey.id);
    expect(afterCreate.styling).not.toHaveProperty("brandKitId");

    await updateCreative({
      creativeId: created.id,
      workspaceId,
      surveyIdToLink: pausedSurvey.id,
      plan: (current) =>
        Promise.resolve(
          popupState(pausedSurvey.id, {
            styling: current.styling,
            distribution: { ...current.distribution, delaySeconds: 10 },
          } as Partial<TCreativeState>)
        ),
    });
    const afterPatch = await readColumns(created.id);
    expect(afterPatch).toMatchObject({
      surveyId: pausedSurvey.id,
      brandKitId: defaultBrandKitId,
      delaySeconds: 10,
    });
    expect(JSON.stringify(afterPatch.content)).not.toContain(pausedSurvey.id);
  });

  test("a creative opens a Pop-up of its own workspace only, and the opener is paused with its Pop-up", async () => {
    const { workspaceId, activeSurvey } = await seedWorkspace("Opener");
    const other = await seedWorkspace("Other opener");
    const popup = await createCreative({
      workspaceId,
      createdBy: null,
      state: popupState(activeSurvey.id, { status: "draft", publishedAt: null }),
    });
    const opener = await create(workspaceId, {
      name: "opens the pop-up",
      destination: { type: "popup", popupId: popup.id },
    });
    expect((await readRow(opener.id)).popupId).toBe(popup.id);
    expect(names(await page(workspaceId, { displayStatuses: ["paused"] }))).toContain("opens the pop-up");

    await expect(
      create(other.workspaceId, { destination: { type: "popup", popupId: popup.id } })
    ).rejects.toBeInstanceOf(CreativeReferenceError);
    // The composite foreign key holds even when the app's check is bypassed.
    await expect(
      prisma.creative.update({ where: { id: opener.id }, data: { workspaceId: other.workspaceId } })
    ).rejects.toThrow(/foreign key/i);
  });
});
