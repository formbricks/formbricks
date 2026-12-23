import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { SurveyStatus } from "@formbricks/database/prisma";
import type { TBaseFilters } from "@formbricks/types/segment";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import { segmentFilterToPrismaQuery } from "@/modules/ee/contacts/segments/lib/filter/prisma-query";
import { getPersonSegmentIds, getSegments } from "./segments";

/**
 * ENG-1932: the contact sync evaluates only segments some survey uses, of any status. Real Postgres,
 * because the prune is a relation filter in the segment query and nested segments load from the database,
 * neither of which a mock can show.
 */

const noInteractions = { displays: [], responses: [] };

const planIs = (value: string): TBaseFilters => [
  {
    id: `plan-${value}`,
    connector: null,
    resource: {
      id: `plan-${value}-resource`,
      root: { type: "attribute", contactAttributeKey: "plan" },
      value,
      qualifier: { operator: "equals" },
    },
  },
];

const userIsIn = (segmentId: string): TBaseFilters => [
  {
    id: `in-${segmentId}`,
    connector: null,
    resource: {
      id: `in-${segmentId}-resource`,
      root: { type: "segment", segmentId },
      value: "",
      qualifier: { operator: "userIsIn" },
    },
  },
];

let ids: { workspaceId: string; directoryId: string; contactId: string };

beforeEach(async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "ENG-1932 org" } });
  const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(organization.id);
  const planKey = await prisma.contactAttributeKey.create({
    data: { key: "plan", name: "Plan", directoryId, workspaceId },
  });
  const contact = await prisma.contact.create({ data: { workspaceId, directoryId } });
  await prisma.contactAttribute.create({
    data: { contactId: contact.id, attributeKeyId: planKey.id, value: "pro" },
  });
  ids = { workspaceId, directoryId, contactId: contact.id };
});

const createSegment = async (title: string, filters: TBaseFilters): Promise<string> =>
  (
    await prisma.segment.create({
      data: {
        title,
        isPrivate: false,
        filters,
        workspaceId: ids.workspaceId,
        directoryId: ids.directoryId,
      },
      select: { id: true },
    })
  ).id;

const createSurveyOn = async (segmentId: string, status: SurveyStatus = "inProgress"): Promise<void> => {
  await prisma.survey.create({
    data: { name: `Survey ${status}`, workspaceId: ids.workspaceId, type: "app", status, segmentId },
  });
};

const personSegmentIds = () =>
  getPersonSegmentIds(
    ids.workspaceId,
    ids.directoryId,
    ids.contactId,
    "eng-1932-user",
    "desktop",
    noInteractions
  );

describe("getPersonSegmentIds prunes segments no survey uses (ENG-1932)", () => {
  test("a segment with no survey is not evaluated, even one that would always match", async () => {
    await createSegment("Unused everyone", []);
    await createSegment("Unused pro", planIs("pro"));
    const usedPro = await createSegment("Used pro", planIs("pro"));
    await createSurveyOn(usedPro);

    expect((await getSegments(ids.workspaceId)).map((segment) => segment.id)).toEqual([usedPro]);
    expect(await personSegmentIds()).toEqual([usedPro]);
  });

  test("segments on a draft, paused, completed and in-progress survey are all evaluated", async () => {
    const statuses: SurveyStatus[] = ["draft", "paused", "completed", "inProgress"];
    const segmentIds: string[] = [];
    for (const status of statuses) {
      const segmentId = await createSegment(`On ${status}`, planIs("pro"));
      await createSurveyOn(segmentId, status);
      segmentIds.push(segmentId);
    }
    const onDraftNoMatch = await createSegment("On draft, free", planIs("free"));
    await createSurveyOn(onDraftNoMatch, "draft");

    const result = await personSegmentIds();
    expect([...result].sort()).toEqual([...segmentIds].sort());
  });

  test("an empty-filter segment on a survey still always matches", async () => {
    const everyone = await createSegment("Everyone", []);
    await createSurveyOn(everyone, "paused");

    expect(await personSegmentIds()).toEqual([everyone]);
  });

  test("a segment used only as a nested filter of a used segment still evaluates correctly", async () => {
    const nestedPro = await createSegment("Nested pro", planIs("pro"));
    const nestedFree = await createSegment("Nested free", planIs("free"));
    const inPro = await createSegment("In nested pro", userIsIn(nestedPro));
    const inFree = await createSegment("In nested free", userIsIn(nestedFree));
    await createSurveyOn(inPro);
    await createSurveyOn(inFree);

    // The nested segments have no survey, so they are not listed, but their parents read them by id.
    expect(await personSegmentIds()).toEqual([inPro]);
  });
});

const numberFilter = (
  key: string,
  operator: "greaterThan" | "lessThan",
  value: number
): TBaseFilters[number] => ({
  id: `${key}-${operator}`,
  connector: null,
  resource: {
    id: `${key}-${operator}-resource`,
    root: { type: "attribute", contactAttributeKey: key },
    qualifier: { operator },
    value,
  },
});

const numericKey = (key: string) =>
  prisma.contactAttributeKey.create({
    data: { workspaceId: ids.workspaceId, directoryId: ids.directoryId, key, dataType: "number" },
  });

const createAgeFixture = async () => {
  const { workspaceId, directoryId } = ids;
  const other = await prisma.contact.create({ data: { workspaceId, directoryId } });
  return { other, age: await numericKey("age") };
};

test("identify fetches only its own legacy numeric matches while full segments still include both contacts", async () => {
  const { workspaceId, directoryId, contactId } = ids;
  const { other, age } = await createAgeFixture();
  await prisma.contactAttribute.createMany({
    data: [
      { contactId, attributeKeyId: age.id, value: "25.5" },
      { contactId: other.id, attributeKeyId: age.id, value: "40" },
    ],
  });
  const filters = [numberFilter("age", "greaterThan", 25)];
  const adults = await createSegment("Adults", filters);
  await createSurveyOn(adults);

  const query = await segmentFilterToPrismaQuery(adults, filters, directoryId, workspaceId);
  if (!query.ok) throw new Error("Failed to build the full segment query");
  const matches = await prisma.contact.findMany({ where: query.data.whereClause, select: { id: true } });
  expect(matches.map(({ id }) => id).sort()).toEqual([contactId, other.id].sort());

  const fallback = vi.spyOn(prisma, "$queryRawUnsafe");
  try {
    expect(await personSegmentIds()).toEqual([adults]);
    await expect(fallback.mock.results[0].value).resolves.toEqual([{ contactId }]);

    fallback.mockClear();
    await prisma.contactAttribute.updateMany({
      where: { contactId, attributeKeyId: age.id },
      data: { value: "invalid" },
    });
    expect(await personSegmentIds()).toEqual([]);
    await expect(fallback.mock.results[0].value).resolves.toEqual([]);
  } finally {
    fallback.mockRestore();
  }
});

test("identify probes each numeric key once across comparisons and nested segments, then probes afresh", async () => {
  const { workspaceId, directoryId, contactId } = ids;
  const { other, age } = await createAgeFixture();
  const score = await numericKey("score");
  await prisma.contactAttribute.createMany({
    data: [
      { contactId, attributeKeyId: age.id, value: "25" },
      { contactId: other.id, attributeKeyId: age.id, value: "40", valueNumber: 40 },
      { contactId, attributeKeyId: score.id, value: "-1", valueNumber: -1 },
    ],
  });
  const under30 = await createSegment("Under 30", [numberFilter("age", "lessThan", 30)]);
  const range = await createSegment("Age range", [
    numberFilter("age", "greaterThan", 18),
    { ...userIsIn(under30)[0], connector: "and" },
    { ...numberFilter("score", "lessThan", 0), connector: "and" },
    { ...numberFilter("score", "greaterThan", -2), connector: "and" },
  ]);
  const older = await createSegment("Older", [numberFilter("age", "greaterThan", 30)]);
  await createSurveyOn(range);
  await createSurveyOn(older);

  const probes = vi.spyOn(prisma.contactAttribute, "findFirst");
  try {
    expect(await personSegmentIds()).toEqual([range]);
    expect(probes).toHaveBeenCalledTimes(2);
    expect(probes.mock.calls.map(([args]) => args?.where?.attributeKey)).toEqual(
      expect.arrayContaining([
        { directoryId, key: "age", dataType: "number" },
        { directoryId, key: "score", dataType: "number" },
      ])
    );

    probes.mockClear();
    expect(
      await getPersonSegmentIds(workspaceId, directoryId, other.id, "other", "desktop", noInteractions)
    ).toEqual([older]);
    expect(probes).toHaveBeenCalledTimes(2);
  } finally {
    probes.mockRestore();
  }
});

test("identify probes only its own rows, so another contact's legacy value never triggers the fallback (ENG-8398)", async () => {
  const { directoryId, contactId } = ids;
  const { other, age } = await createAgeFixture();
  await prisma.contactAttribute.createMany({
    data: [
      { contactId, attributeKeyId: age.id, value: "40", valueNumber: 40 },
      { contactId: other.id, attributeKeyId: age.id, value: "40" },
    ],
  });
  const adults = await createSegment("Adults", [numberFilter("age", "greaterThan", 25)]);
  await createSurveyOn(adults);

  const probe = vi.spyOn(prisma.contactAttribute, "findFirst");
  const fallback = vi.spyOn(prisma, "$queryRawUnsafe");
  try {
    expect(await personSegmentIds()).toEqual([adults]);
    // Without the contact in the probe, Postgres scans every attribute row to learn that none is left to migrate.
    expect(probe.mock.calls.map(([args]) => args?.where)).toEqual([
      { attributeKey: { directoryId, key: "age", dataType: "number" }, contactId, valueNumber: null },
    ]);
    expect(fallback).not.toHaveBeenCalled();
  } finally {
    probe.mockRestore();
    fallback.mockRestore();
  }
});
