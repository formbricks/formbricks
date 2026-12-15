import { createId } from "@paralleldrive/cuid2";
import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import type { TBaseFilters, TSegmentAttributeFilter, TSegmentCreateInput } from "@formbricks/types/segment";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import { selectSurvey, updateSurveyInternal } from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";
import {
  ContactDirectoryMissingError,
  getWorkspaceContactDirectoryId,
} from "@/modules/ee/contacts/lib/contact-directory";
import { segmentFilterToPrismaQuery } from "@/modules/ee/contacts/segments/lib/filter/prisma-query";
import { assertNewSegmentSurveyInteractionSurveyIds } from "@/modules/ee/contacts/segments/lib/helper";
import {
  ALL_SEGMENT_SURVEY_REFS,
  createSegment,
  getSegmentInWorkspace,
  getSegments,
  resetSegmentInSurvey,
} from "@/modules/ee/contacts/segments/lib/segments";

/**
 * Decision 24 against real Postgres: segments belong to the contact directory. Workspaces A and B share
 * directory D; workspace C is on a directory of its own in the same organization. The unit suites mock
 * Prisma, so only a real database shows the title rule (the `(directoryId, title)` index), the raw SQL
 * of number filters, and what deleting one workspace of a shared directory leaves behind.
 */

const ageOver = (value: number): TBaseFilters => [
  {
    id: createId(),
    connector: null,
    resource: {
      id: createId(),
      root: { type: "attribute", contactAttributeKey: "age" },
      value,
      qualifier: { operator: "greaterThan" },
    },
  },
];

let workspaceA: string;
let workspaceB: string;
let workspaceC: string;
let directoryD: string;
let directoryC: string;
let ageKeyD: string;
let ageKeyC: string;

/** ENG-7756: a create writes into the directory its reference guard checked, so it is passed here. */
const createFor = async (input: TSegmentCreateInput) =>
  createSegment(input, { expectedDirectoryId: await getWorkspaceContactDirectoryId(input.workspaceId) });

const publicSegmentIn = (workspaceId: string, title: string) =>
  createFor({ workspaceId, title, isPrivate: false, filters: ageOver(30), surveyId: "" });

/**
 * A contact with an `age` attribute as a 6.2 pod left it: the number only in `value`, `valueNumber`
 * empty, so evaluation takes the raw SQL fallback.
 */
const contactAged = async (workspaceId: string, directoryId: string, ageKeyId: string, age: string) => {
  const contact = await prisma.contact.create({ data: { workspaceId, directoryId }, select: { id: true } });
  await prisma.contactAttribute.create({
    data: { contactId: contact.id, attributeKeyId: ageKeyId, value: age, valueNumber: null },
  });
  return contact.id;
};

beforeEach(async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "ENG-7496 Org" } });
  ({ workspaceId: workspaceA, directoryId: directoryD } = await createWorkspaceWithContactDirectory(
    organization.id,
    "A"
  ));
  workspaceB = await createWorkspaceOnContactDirectory(organization.id, directoryD, "B");
  ({ workspaceId: workspaceC, directoryId: directoryC } = await createWorkspaceWithContactDirectory(
    organization.id,
    "C"
  ));
  // The segments filter on `age`, which a segment write refuses in a directory without it (ENG-7746).
  // D's key was made from workspace A; the contacts come from both workspaces of the directory.
  ({ id: ageKeyD } = await prisma.contactAttributeKey.create({
    data: { key: "age", dataType: "number", workspaceId: workspaceA, directoryId: directoryD },
    select: { id: true },
  }));
  ({ id: ageKeyC } = await prisma.contactAttributeKey.create({
    data: { key: "age", dataType: "number", workspaceId: workspaceC, directoryId: directoryC },
    select: { id: true },
  }));
});

describe("public segments of a shared directory", () => {
  test("a segment made in one workspace is listed and usable in every workspace of the directory", async () => {
    const segment = await publicSegmentIn(workspaceA, "Adults");

    const listedInB = await getSegments(workspaceB, ALL_SEGMENT_SURVEY_REFS);
    expect(listedInB.map(({ id }) => id)).toEqual([segment.id]);
    await expect(getSegmentInWorkspace(segment.id, workspaceB)).resolves.toMatchObject({
      workspaceId: workspaceA,
      directoryId: directoryD,
    });

    await expect(getSegments(workspaceC, ALL_SEGMENT_SURVEY_REFS)).resolves.toEqual([]);
    await expect(getSegmentInWorkspace(segment.id, workspaceC)).rejects.toBeInstanceOf(ResourceNotFoundError);
  });

  test("a workspace sees only its own surveys among those a shared segment targets", async () => {
    const surveyIn = (workspaceId: string, name: string) =>
      prisma.survey.create({
        data: { name, type: "app", status: "inProgress", workspaceId },
        select: { id: true },
      });
    const surveyInA = await surveyIn(workspaceA, "A's survey");
    const surveyInB = await surveyIn(workspaceB, "B's survey");
    const segment = await publicSegmentIn(workspaceA, "Adults");
    await prisma.segment.update({
      where: { id: segment.id },
      data: { surveys: { connect: [{ id: surveyInA.id }, { id: surveyInB.id }] } },
    });

    const [listedInB] = await getSegments(workspaceB, {});
    expect(listedInB.surveys).toEqual([surveyInB.id]);
    expect(listedInB.activeSurveys).toEqual([{ id: surveyInB.id, name: "B's survey" }]);
    expect(listedInB.inactiveSurveys).toEqual([]);
  });

  test("titles are unique per directory, not per workspace", async () => {
    await publicSegmentIn(workspaceA, "Adults");

    await expect(publicSegmentIn(workspaceB, "Adults")).rejects.toBeInstanceOf(InvalidInputError);
    await expect(publicSegmentIn(workspaceC, "Adults")).resolves.toMatchObject({ title: "Adults" });
  });

  test("private segments are never listed in another workspace, and save by directory and title", async () => {
    const surveyInA = await prisma.survey.create({
      data: { name: "App survey", type: "app", status: "inProgress", workspaceId: workspaceA },
      select: { id: true },
    });
    const privateSegment = await createFor({
      workspaceId: workspaceA,
      title: surveyInA.id,
      isPrivate: true,
      surveyId: surveyInA.id,
      filters: ageOver(30),
    });

    // A second save of the survey's targeting updates the same row, found by (directory, title).
    const newerFilters = ageOver(40);
    const saved = await createFor({
      workspaceId: workspaceA,
      title: surveyInA.id,
      isPrivate: true,
      surveyId: surveyInA.id,
      filters: newerFilters,
    });
    expect(saved.id).toBe(privateSegment.id);
    await expect(
      prisma.segment.findUniqueOrThrow({
        where: { directoryId_title: { directoryId: directoryD, title: surveyInA.id } },
        select: { id: true, filters: true },
      })
    ).resolves.toEqual({ id: privateSegment.id, filters: newerFilters });

    expect((await getSegments(workspaceB, ALL_SEGMENT_SURVEY_REFS)).map(({ id }) => id)).not.toContain(
      privateSegment.id
    );
    expect((await getSegments(workspaceA, ALL_SEGMENT_SURVEY_REFS)).map(({ id }) => id)).toContain(
      privateSegment.id
    );
  });
});

describe("evaluation reads contacts and keys by directory", () => {
  test("the raw SQL of a number filter matches the directory's contacts, whichever workspace made the key", async () => {
    const olderInB = await contactAged(workspaceB, directoryD, ageKeyD, "42");
    const olderInA = await contactAged(workspaceA, directoryD, ageKeyD, "51");
    await contactAged(workspaceB, directoryD, ageKeyD, "12");
    await contactAged(workspaceC, directoryC, ageKeyC, "60");

    const query = await segmentFilterToPrismaQuery(createId(), ageOver(30), directoryD, workspaceB);
    if (!query.ok) throw new Error("the filter did not build");
    const matched = await prisma.contact.findMany({ where: query.data.whereClause, select: { id: true } });

    expect(matched.map(({ id }) => id).sort()).toEqual([olderInA, olderInB].sort());
  });

  // ENG-7981: every key match names the directory. Directory C has keys of the same names, holding the
  // same values, and none of its contacts counts toward a segment of directory D. A contact of D holding
  // C's key (a row the app never writes) shows the key match itself is scoped: it has no `city` in D.
  test("a key of the same name in another directory does not change which contacts match", async () => {
    const keysOf = async (workspaceId: string, directoryId: string) => {
      const create = (key: string, dataType: "string" | "number" | "date") =>
        prisma.contactAttributeKey.create({
          data: { key, dataType, workspaceId, directoryId },
          select: { id: true },
        });
      return {
        city: (await create("city", "string")).id,
        signupDate: (await create("signupDate", "date")).id,
      };
    };
    const keysD = await keysOf(workspaceA, directoryD);
    const keysC = await keysOf(workspaceC, directoryC);
    const contactWith = async (
      workspaceId: string,
      directoryId: string,
      attributes: { attributeKeyId: string; value: string; valueNumber?: number; valueDate?: Date }[]
    ) => {
      const contact = await prisma.contact.create({
        data: { workspaceId, directoryId, attributes: { create: attributes } },
        select: { id: true },
      });
      return contact.id;
    };
    const berlinD = await contactWith(workspaceA, directoryD, [
      { attributeKeyId: keysD.city, value: "Berlin" },
      {
        attributeKeyId: keysD.signupDate,
        value: "2026-06-01T00:00:00.000Z",
        valueDate: new Date("2026-06-01"),
      },
      { attributeKeyId: ageKeyD, value: "40", valueNumber: 40 },
    ]);
    const withoutCityD = await contactWith(workspaceB, directoryD, [
      { attributeKeyId: ageKeyD, value: "20", valueNumber: 20 },
    ]);
    const holdingKeyOfC = await contactWith(workspaceB, directoryD, [
      { attributeKeyId: keysC.city, value: "Berlin" },
    ]);
    await contactWith(workspaceC, directoryC, [
      { attributeKeyId: keysC.city, value: "Berlin" },
      {
        attributeKeyId: keysC.signupDate,
        value: "2026-06-01T00:00:00.000Z",
        valueDate: new Date("2026-06-01"),
      },
      { attributeKeyId: ageKeyC, value: "40", valueNumber: 40 },
    ]);
    const membersOf = async (
      contactAttributeKey: string,
      operator: TSegmentAttributeFilter["qualifier"]["operator"],
      value: TSegmentAttributeFilter["value"]
    ) => {
      const filters: TBaseFilters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(),
            root: { type: "attribute", contactAttributeKey },
            value,
            qualifier: { operator },
          },
        },
      ];
      const query = await segmentFilterToPrismaQuery(createId(), filters, directoryD, workspaceA);
      if (!query.ok) throw new Error("the filter did not build");
      const rows = await prisma.contact.findMany({ where: query.data.whereClause, select: { id: true } });
      return rows.map(({ id }) => id).sort();
    };

    expect(await membersOf("city", "isSet", "")).toEqual([berlinD]);
    expect(await membersOf("city", "isNotSet", "")).toEqual([withoutCityD, holdingKeyOfC].sort());
    expect(await membersOf("city", "equals", "berlin")).toEqual([berlinD]);
    expect(await membersOf("signupDate", "isAfter", "2026-01-01")).toEqual([berlinD]);
    expect(await membersOf("age", "greaterThan", 30)).toEqual([berlinD]);
  });
});

describe("deleting one workspace of a shared directory", () => {
  test("keeps the segments the other workspaces' surveys use", async () => {
    const segment = await publicSegmentIn(workspaceA, "Adults");
    const surveyInB = await prisma.survey.create({
      data: {
        name: "App survey",
        type: "app",
        status: "inProgress",
        workspaceId: workspaceB,
        segmentId: segment.id,
      },
      select: { id: true },
    });

    await prisma.workspace.delete({ where: { id: workspaceA } });

    await expect(
      prisma.segment.findUnique({
        where: { id: segment.id },
        select: { workspaceId: true, directoryId: true },
      })
    ).resolves.toEqual({ workspaceId: null, directoryId: directoryD });
    await expect(
      prisma.survey.findUnique({ where: { id: surveyInB.id }, select: { segmentId: true } })
    ).resolves.toEqual({ segmentId: segment.id });
    // A segment with no origin workspace still lists in B.
    expect((await getSegments(workspaceB, ALL_SEGMENT_SURVEY_REFS)).map(({ id }) => id)).toEqual([
      segment.id,
    ]);
  });
});

// Decision 3: a new workspace starts with no contact directory, and its app surveys still get a private
// segment, kept by workspace until a directory is picked.
describe("a workspace with no contact directory", () => {
  test("its app surveys keep a private segment, found by workspace and title", async () => {
    const organization = await prisma.organization.create({ data: { name: "No directory Org" } });
    const bareWorkspace = (
      await prisma.workspace.create({ data: { name: "Bare", organizationId: organization.id } })
    ).id;
    const survey = await prisma.survey.create({
      data: { name: "App survey", type: "app", status: "draft", workspaceId: bareWorkspace },
      select: { id: true },
    });
    const load = async () =>
      transformPrismaSurvey<TSurvey>(
        await prisma.survey.findUniqueOrThrow({ where: { id: survey.id }, select: selectSurvey })
      );

    // The draft autosave of an app survey with no segment makes its private one.
    await updateSurveyInternal({ ...(await load()), segment: null }, true);
    const created = await prisma.segment.findUniqueOrThrow({
      where: { workspaceId_title: { workspaceId: bareWorkspace, title: survey.id } },
      select: { id: true, directoryId: true, isPrivate: true },
    });
    expect(created).toMatchObject({ directoryId: null, isPrivate: true });

    // "Reset all filters" and a private save find that same segment.
    await expect(resetSegmentInSurvey(survey.id)).resolves.toMatchObject({ id: created.id });
    await expect(
      createFor({
        workspaceId: bareWorkspace,
        title: survey.id,
        isPrivate: true,
        surveyId: survey.id,
        filters: ageOver(30),
      })
    ).resolves.toMatchObject({ id: created.id });

    // A shared segment needs a directory.
    await expect(publicSegmentIn(bareWorkspace, "Adults")).rejects.toThrow(ContactDirectoryMissingError);
  });
});

describe("private segments on a shared directory", () => {
  const privateSegmentIn = (workspaceId: string, directoryId: string, filters: TBaseFilters) =>
    prisma.segment.create({
      data: { workspaceId, directoryId, title: createId(), isPrivate: true, filters },
      select: { id: true },
    });

  test("another workspace of the directory cannot reach one by id", async () => {
    const segment = await privateSegmentIn(workspaceA, directoryD, ageOver(30));

    await expect(getSegmentInWorkspace(segment.id, workspaceA)).resolves.toMatchObject({ id: segment.id });
    await expect(getSegmentInWorkspace(segment.id, workspaceB)).rejects.toBeInstanceOf(ResourceNotFoundError);
  });

  test("another workspace of the directory cannot nest one as a filter", async () => {
    const older = await contactAged(workspaceA, directoryD, ageKeyD, "51");
    const younger = await contactAged(workspaceA, directoryD, ageKeyD, "12");
    const secret = await privateSegmentIn(workspaceA, directoryD, ageOver(30));
    const nesting: TBaseFilters = [
      {
        id: createId(),
        connector: null,
        resource: {
          id: createId(),
          root: { type: "segment", segmentId: secret.id },
          value: "",
          qualifier: { operator: "userIsIn" },
        },
      },
    ];
    const members = async (workspaceId: string) => {
      const query = await segmentFilterToPrismaQuery(createId(), nesting, directoryD, workspaceId);
      if (!query.ok) throw new Error("the filter did not build");
      const rows = await prisma.contact.findMany({ where: query.data.whereClause, select: { id: true } });
      return rows.map(({ id }) => id).sort();
    };

    expect(await members(workspaceA)).toEqual([older]);
    // From B the private segment's filters are not applied: membership tells nothing about them.
    expect(await members(workspaceB)).toEqual([older, younger].sort());
  });
});

describe("a new segment copied from a shared one", () => {
  const seenSurvey = (surveyId: string): TBaseFilters => [
    {
      id: createId(),
      connector: null,
      resource: {
        id: createId(),
        root: { type: "surveyInteraction" },
        qualifier: { operator: "haveSeen" },
        value: { surveyScope: "specific", surveyIds: [surveyId], within: { amount: 30, unit: "days" } },
      },
    },
  ];
  const surveyIn = async (workspaceId: string) =>
    (
      await prisma.survey.create({
        data: { name: "Survey", type: "app", status: "inProgress", workspaceId },
        select: { id: true },
      })
    ).id;

  test("keeps a survey of another workspace that a segment of the directory already names", async () => {
    const surveyInA = await surveyIn(workspaceA);
    await createFor({
      workspaceId: workspaceA,
      title: "Saw A's survey",
      isPrivate: false,
      filters: seenSurvey(surveyInA),
      surveyId: "",
    });

    await expect(
      assertNewSegmentSurveyInteractionSurveyIds(seenSurvey(surveyInA), workspaceB, {})
    ).resolves.toBeUndefined();
  });

  test("refuses a survey of another workspace that no segment of the directory names", async () => {
    const surveyInA = await surveyIn(workspaceA);

    await expect(
      assertNewSegmentSurveyInteractionSurveyIds(seenSurvey(surveyInA), workspaceB, {})
    ).rejects.toBeInstanceOf(InvalidInputError);
  });

  test("refuses a survey of another directory, even one its segments name", async () => {
    const surveyInC = await surveyIn(workspaceC);
    await createFor({
      workspaceId: workspaceC,
      title: "Saw C's survey",
      isPrivate: false,
      filters: seenSurvey(surveyInC),
      surveyId: "",
    });

    await expect(
      assertNewSegmentSurveyInteractionSurveyIds(seenSurvey(surveyInC), workspaceB, {})
    ).rejects.toBeInstanceOf(InvalidInputError);
  });
});
