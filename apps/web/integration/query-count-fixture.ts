import { prisma } from "@formbricks/database";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";

/**
 * Seeds for the query-count tests (ENG-3802). Every row carries the related records a per-row read
 * would fetch, so a path that loads them one row at a time shows it: a contact with attributes, a tag
 * and a quota link on every response.
 *
 * Bulk inserts only (`createMany`), so seeding 5,001 rows stays fast.
 */

export type TResponseFixture = {
  organizationId: string;
  workspaceId: string;
  directoryId: string;
  surveyId: string;
  tagId: string;
  quotaId: string;
  /** The seeded attribute keys, in `SEEDED_ATTRIBUTE_KEYS` order. */
  attributeKeys: { id: string; key: string }[];
};

/** Attribute keys each seeded contact has a value for. */
export const SEEDED_ATTRIBUTE_KEYS = ["email", "userId", "plan"] as const;

export const seedResponseFixture = async (): Promise<TResponseFixture> => {
  const organization = await prisma.organization.create({ data: { name: "Query count" } });
  const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(organization.id);
  const survey = await prisma.survey.create({
    data: { name: "Query count survey", type: "link", status: "inProgress", workspaceId },
    select: { id: true },
  });
  const tag = await prisma.tag.create({ data: { name: "seeded", workspaceId }, select: { id: true } });
  const quota = await prisma.surveyQuota.create({
    data: { surveyId: survey.id, name: "seeded", limit: 1_000_000, action: "continueSurvey" },
    select: { id: true },
  });
  const attributeKeys: { id: string; key: string }[] = [];
  for (const key of SEEDED_ATTRIBUTE_KEYS) {
    const created = await prisma.contactAttributeKey.create({
      data: { key, name: key, isUnique: key !== "plan", directoryId },
      select: { id: true },
    });
    attributeKeys.push({ id: created.id, key });
  }
  return {
    organizationId: organization.id,
    workspaceId,
    directoryId,
    surveyId: survey.id,
    tagId: tag.id,
    quotaId: quota.id,
    attributeKeys,
  };
};

/**
 * `count` responses, each from its own contact with a value for every seeded attribute key, tagged and
 * screened into the quota. `createdAt` steps back one second per row from `newest`, so the order is
 * fixed. Returns the ids newest first, the order every read here returns them in.
 */
export const seedResponses = async (
  fixture: TResponseFixture,
  count: number,
  { prefix = "r", newest = new Date(Date.UTC(2026, 0, 1)) }: { prefix?: string; newest?: Date } = {}
): Promise<string[]> => {
  if (count === 0) return [];
  const rows = Array.from({ length: count }, (_, index) => ({
    id: `${prefix}${String(index).padStart(6, "0")}`,
    contactId: `${prefix}c${String(index).padStart(6, "0")}`,
    createdAt: new Date(newest.getTime() - index * 1_000),
  }));

  await prisma.contact.createMany({
    data: rows.map((row) => ({ id: row.contactId, directoryId: fixture.directoryId })),
  });
  await prisma.contactAttribute.createMany({
    data: rows.flatMap((row) =>
      fixture.attributeKeys.map(({ id: attributeKeyId, key }) => ({
        contactId: row.contactId,
        attributeKeyId,
        value: `${key}-${row.id}`,
      }))
    ),
  });
  await prisma.response.createMany({
    data: rows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt,
      surveyId: fixture.surveyId,
      contactId: row.contactId,
      // The snapshot the Standard export's attribute-key pass reads for its `person.*` columns.
      contactAttributes: Object.fromEntries(SEEDED_ATTRIBUTE_KEYS.map((key) => [key, `${key}-${row.id}`])),
      finished: true,
      data: { q1: `answer ${row.id}` },
    })),
  });
  await prisma.tagsOnResponses.createMany({
    data: rows.map((row) => ({ responseId: row.id, tagId: fixture.tagId })),
  });
  await prisma.responseQuotaLink.createMany({
    data: rows.map((row) => ({ responseId: row.id, quotaId: fixture.quotaId, status: "screenedIn" })),
  });
  return rows.map((row) => row.id);
};
