import { beforeAll, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import type { TCreatedAtOrder, TCreatedAtPosition } from "@/lib/utils/created-at-keyset";
import { CONTACT_ACTIVITY_PAGE_SIZE } from "./activity-merge";
import { decodeContactActivityCursor, getContactActivityPage } from "./activity-page";

/**
 * ENG-7962: a contact's activity timeline, walked page by page against the real PostgreSQL, as the page and
 * "Load more" read it. The contact has more activity than two pages hold, with timestamps tied within and
 * across the responses and displays tables, and as much again on a survey the viewer can't see.
 */
const ids = { organization: "", workspace: "", contact: "", visibleSurvey: "", hiddenSurvey: "" };
// The viewer's survey-visibility clause, as `getUserVisibleSurveyWhere` gives a plain read member.
const visibleSurveyWhere = { visibility: "workspace" as const };
const expectedNewestFirst: string[] = [];
const hiddenIds = new Set<string>();

beforeAll(async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Contact activity pages" } });
  const { workspaceId } = await createWorkspaceWithContactDirectory(organization.id, "Activity");
  const contact = await prisma.contact.create({ data: { workspaceId }, select: { id: true } });
  const [visible, hidden] = await Promise.all(
    (["workspace", "restricted"] as const).map((visibility) =>
      prisma.survey.create({ data: { name: visibility, visibility, workspaceId }, select: { id: true } })
    )
  );
  Object.assign(ids, {
    organization: organization.id,
    workspace: workspaceId,
    contact: contact.id,
    visibleSurvey: visible.id,
    hiddenSurvey: hidden.id,
  });

  // 30 seconds of activity, each second holding a response and a display on both surveys: 60 visible
  // items in 30 ties across the two tables, and 60 hidden ones in between.
  const rows: (TCreatedAtPosition & { surveyId: string })[] = [];
  for (let second = 0; second < 30; second++) {
    const createdAt = new Date(Date.UTC(2026, 11, 1, 10, 0, second));
    for (const surveyId of [visible.id, hidden.id]) {
      const [response, display] = await Promise.all([
        prisma.response.create({
          data: { contactId: contact.id, surveyId, createdAt, data: {}, finished: true },
          select: { id: true },
        }),
        prisma.display.create({ data: { contactId: contact.id, surveyId, createdAt }, select: { id: true } }),
      ]);
      rows.push({ id: response.id, createdAt, surveyId }, { id: display.id, createdAt, surveyId });
    }
  }
  for (const row of rows) if (row.surveyId === hidden.id) hiddenIds.add(row.id);
  expectedNewestFirst.push(
    ...rows
      .filter((row) => row.surveyId === visible.id)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
      .map((row) => row.id)
  );
}, 60_000);

/** Every page from the first, following `nextCursor` through the cursor decoder as the route does. */
const walk = async (order: TCreatedAtOrder) => {
  const scope = { contactId: ids.contact, workspaceId: ids.workspace, order };
  const pages: string[][] = [];
  let cursor: string | null = null;
  do {
    const after: TCreatedAtPosition | null = cursor ? decodeContactActivityCursor(cursor, scope) : null;
    const page = await getContactActivityPage({
      ...scope,
      visibleSurveyWhere,
      writableSurveyWhere: visibleSurveyWhere,
      after,
    });
    const items: (TCreatedAtPosition & { surveyId: string })[] = [...page.responses, ...page.displays];
    pages.push(
      items
        .sort(
          (a, b) =>
            (order === "desc" ? -1 : 1) *
            (a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1))
        )
        .map((item) => item.id)
    );
    expect(page.surveys.map((survey) => survey.id)).toEqual(items.length ? [ids.visibleSurvey] : []);
    expect(page.writableSurveyIds).toEqual(page.responses.length ? [ids.visibleSurvey] : []);
    cursor = page.nextCursor;
  } while (cursor && pages.length < 10);
  return pages;
};

describe("getContactActivityPage (ENG-7962)", () => {
  test("newest first, the pages reach every visible item once, in order, and never a hidden one", async () => {
    const pages = await walk("desc");

    expect(pages.map((page) => page.length)).toEqual([
      CONTACT_ACTIVITY_PAGE_SIZE,
      CONTACT_ACTIVITY_PAGE_SIZE,
      10,
    ]);
    expect(pages.flat()).toEqual(expectedNewestFirst);
    expect(pages.flat().filter((id) => hiddenIds.has(id))).toEqual([]);
  });

  test("a survey the viewer may read but not change is shown, and not named as writable", async () => {
    const page = await getContactActivityPage({
      contactId: ids.contact,
      workspaceId: ids.workspace,
      visibleSurveyWhere,
      writableSurveyWhere: { visibility: "restricted" },
      order: "desc",
      after: null,
    });

    expect(page.surveys.map(({ id }) => id)).toEqual([ids.visibleSurvey]);
    expect(page.responses.length).toBeGreaterThan(0);
    expect(page.writableSurveyIds).toEqual([]);
  });

  test("oldest first walks the same items in the exact reverse order", async () => {
    const pages = await walk("asc");

    expect(pages.flat()).toEqual([...expectedNewestFirst].reverse());
  });
});
