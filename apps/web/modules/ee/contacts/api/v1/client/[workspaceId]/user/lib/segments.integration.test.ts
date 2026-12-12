import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { SurveyStatus } from "@formbricks/database/prisma";
import type { TBaseFilters } from "@formbricks/types/segment";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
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
    const unusedEveryone = await createSegment("Unused everyone", []);
    const unusedPro = await createSegment("Unused pro", planIs("pro"));
    const usedPro = await createSegment("Used pro", planIs("pro"));
    await createSurveyOn(usedPro);

    expect((await getSegments(ids.workspaceId)).map((segment) => segment.id)).toEqual([usedPro]);
    const result = await personSegmentIds();
    expect(result).toEqual([usedPro]);
    expect(result).not.toContain(unusedEveryone);
    expect(result).not.toContain(unusedPro);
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
