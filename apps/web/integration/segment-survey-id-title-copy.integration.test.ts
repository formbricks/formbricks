import {
  type TSeed,
  expectOwnPrivateSegment,
  readSegment,
  s,
  segmentOfSurvey,
  switchToApp,
} from "./__mocks__/segment-survey-id-title-copy-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { InvalidInputError } from "@formbricks/types/errors";
import type { TBaseFilters } from "@formbricks/types/segment";
import { SurveySegmentChangedError } from "@/lib/survey/service";
import { createSegment, resetSegmentInSurvey } from "@/modules/ee/contacts/segments/lib/segments";
import { copySurveyToOtherWorkspace } from "@/modules/survey/list/lib/survey";

const ATTACKER_FILTERS: TBaseFilters = [
  {
    id: "clfilter00000000000000001",
    connector: null,
    resource: {
      id: "clresrc000000000000000001",
      root: { type: "attribute", contactAttributeKey: "email" },
      qualifier: { operator: "equals" },
      value: "attacker@example.com",
    },
  },
];

/**
 * The attacker's shared segment in A, titled with the victim's id. `createSegment` now refuses it (the title
 * check covers the whole organization), so it is written as a segment from before that check would be,
 * after asserting the refusal.
 */
const plantInSource = async (seed: TSeed, title: string) => {
  const attackerSurvey = await seed.survey(seed.a.workspaceId, "Attacker", "app");
  await expect(
    createSegment(
      {
        workspaceId: seed.a.workspaceId,
        title,
        isPrivate: false,
        surveyId: attackerSurvey,
        filters: ATTACKER_FILTERS,
      },
      { expectedDirectoryId: seed.a.directoryId }
    )
  ).rejects.toThrow(new InvalidInputError("A segment cannot be titled with the id of a survey"));
  const planted = await prisma.segment.create({
    data: {
      title,
      isPrivate: false,
      filters: ATTACKER_FILTERS as never,
      workspaceId: seed.a.workspaceId,
      directoryId: seed.a.directoryId,
      surveys: { connect: { id: attackerSurvey } },
    },
    select: { id: true },
  });
  return { attackerSurvey, planted };
};

/** A save without validation only takes a draft; a publish takes the live survey. */
const victimFor = (workspaceId: string, skipValidation: boolean) =>
  s.victimIn(workspaceId, skipValidation ? "draft" : "inProgress");

describe.each([
  ["draft save", true],
  ["publish", false],
] as const)("copying a survey into another contact directory (%s)", (_label, skipValidation) => {
  test("a copied shared segment is not titled with a survey id of the target, so the victim keeps its own private segment", async () => {
    const victim = await victimFor(s.b.workspaceId, skipValidation);
    const { attackerSurvey, planted } = await plantInSource(s, victim);

    const copy = await copySurveyToOtherWorkspace(
      s.a.workspaceId,
      attackerSurvey,
      s.b.workspaceId,
      s.ownerId
    );
    const copied = await segmentOfSurvey(copy.id);
    expect(copied).toMatchObject({ isPrivate: false, filters: ATTACKER_FILTERS });
    expect(copied?.title).not.toBe(victim);
    expect(copied?.title.startsWith(victim)).toBe(true);
    expect(await readSegment(copied!.id)).toMatchObject({ directoryId: s.b.directoryId });

    await switchToApp(victim, skipValidation);

    await expectOwnPrivateSegment(victim);
    expect((await readSegment(copied!.id)).surveys.map(({ id }) => id)).toEqual([copy.id]);
    expect((await readSegment(planted.id)).surveys.map(({ id }) => id)).toEqual([attackerSurvey]);
  });

  test("the same holds for a target workspace with no contact directory", async () => {
    const victim = await victimFor(s.bare, skipValidation);
    const { attackerSurvey } = await plantInSource(s, victim);

    const copy = await copySurveyToOtherWorkspace(s.a.workspaceId, attackerSurvey, s.bare, s.ownerId);
    const copied = await segmentOfSurvey(copy.id);
    expect(copied?.title).not.toBe(victim);

    await switchToApp(victim, skipValidation);

    await expectOwnPrivateSegment(victim);
  });

  test("a segment of an ordinary title keeps it, and gets a suffix only on a clash, as before", async () => {
    const attackerSurvey = await s.survey(s.a.workspaceId, "Attacker", "app");
    await createSegment(
      {
        workspaceId: s.a.workspaceId,
        title: "Power users",
        isPrivate: false,
        surveyId: attackerSurvey,
        filters: ATTACKER_FILTERS,
      },
      { expectedDirectoryId: s.a.directoryId }
    );

    const first = await copySurveyToOtherWorkspace(
      s.a.workspaceId,
      attackerSurvey,
      s.b.workspaceId,
      s.ownerId
    );
    expect((await segmentOfSurvey(first.id))?.title).toBe("Power users");

    const second = await copySurveyToOtherWorkspace(
      s.a.workspaceId,
      attackerSurvey,
      s.b.workspaceId,
      s.ownerId
    );
    const clashed = await segmentOfSurvey(second.id);
    expect(clashed?.title.startsWith("Power users-")).toBe(true);
    expect(clashed?.id).not.toBe((await segmentOfSurvey(first.id))?.id);
  });
});

describe("a workspace on the source's directory", () => {
  test("refuses the title at the source, and a copy there connects the same segment", async () => {
    const victim = await s.victimIn(s.a2);
    const attackerSurvey = await s.survey(s.a.workspaceId, "Attacker", "app");

    await expect(
      createSegment(
        {
          workspaceId: s.a.workspaceId,
          title: victim,
          isPrivate: false,
          surveyId: attackerSurvey,
          filters: ATTACKER_FILTERS,
        },
        { expectedDirectoryId: s.a.directoryId }
      )
    ).rejects.toThrow(new InvalidInputError("A segment cannot be titled with the id of a survey"));

    const shared = await createSegment(
      {
        workspaceId: s.a.workspaceId,
        title: "Power users",
        isPrivate: false,
        surveyId: attackerSurvey,
        filters: ATTACKER_FILTERS,
      },
      { expectedDirectoryId: s.a.directoryId }
    );
    const copy = await copySurveyToOtherWorkspace(s.a.workspaceId, attackerSurvey, s.a2, s.ownerId);

    expect((await segmentOfSurvey(copy.id))?.id).toBe(shared.id);
    expect(await prisma.segment.count({ where: { directoryId: s.a.directoryId, isPrivate: false } })).toBe(1);
  });
});

describe.each([
  ["draft save", true],
  ["publish", false],
] as const)("an app survey saved without a segment (%s)", (_label, skipValidation) => {
  test("is refused a shared segment already titled with its id, which stays as it was", async () => {
    // Left by the copy before ENG-7561: a shared segment of the survey's directory titled with its id.
    const victim = await victimFor(s.b.workspaceId, skipValidation);
    const squat = await prisma.segment.create({
      data: {
        title: victim,
        isPrivate: false,
        filters: ATTACKER_FILTERS,
        workspaceId: s.a.workspaceId,
        directoryId: s.b.directoryId,
      },
      select: { id: true },
    });

    await expect(switchToApp(victim, skipValidation)).rejects.toBeInstanceOf(InvalidInputError);

    expect(await segmentOfSurvey(victim)).toBeNull();
    expect(await readSegment(squat.id)).toMatchObject({
      isPrivate: false,
      filters: ATTACKER_FILTERS,
      surveys: [],
    });
  });

  test("is refused a private segment another survey also uses", async () => {
    // Left by older bugs (ENG-6957): the segment titled with the victim's id also targets another survey.
    const victim = await victimFor(s.b.workspaceId, skipValidation);
    const other = await s.survey(s.b.workspaceId, "Other", "app");
    await prisma.segment.create({
      data: {
        title: victim,
        isPrivate: true,
        filters: ATTACKER_FILTERS,
        workspaceId: s.b.workspaceId,
        directoryId: s.b.directoryId,
        surveys: { connect: { id: other } },
      },
    });

    await expect(switchToApp(victim, skipValidation)).rejects.toBeInstanceOf(InvalidInputError);

    expect(await segmentOfSurvey(victim)).toBeNull();
  });

  test("takes its own private segment when no survey is linked to it, and makes one when there is none", async () => {
    const withOrphan = await victimFor(s.b.workspaceId, skipValidation);
    const orphan = await prisma.segment.create({
      data: {
        title: withOrphan,
        isPrivate: true,
        filters: [],
        workspaceId: s.b.workspaceId,
        directoryId: s.b.directoryId,
      },
      select: { id: true },
    });
    const fresh = await victimFor(s.b.workspaceId, skipValidation);

    await switchToApp(withOrphan, skipValidation);
    await switchToApp(fresh, skipValidation);

    expect((await segmentOfSurvey(withOrphan))?.id).toBe(orphan.id);
    await expectOwnPrivateSegment(fresh);
  });

  test("in a workspace with no directory, is refused a shared segment titled with its id", async () => {
    const victim = await victimFor(s.bare, skipValidation);
    const squat = await prisma.segment.create({
      data: { title: victim, isPrivate: false, filters: [], workspaceId: s.bare },
      select: { id: true },
    });

    await expect(switchToApp(victim, skipValidation)).rejects.toBeInstanceOf(InvalidInputError);

    expect(await segmentOfSurvey(victim)).toBeNull();
    expect((await readSegment(squat.id)).isPrivate).toBe(false);
  });
});

describe("concurrent first saves of an app survey", () => {
  test("queue on the survey row and share one private segment, none refused as input", async () => {
    const survey = await s.victimIn(s.b.workspaceId, "draft");

    const results = await Promise.allSettled(Array.from({ length: 4 }, () => switchToApp(survey, true)));

    expect(results.some(({ status }) => status === "fulfilled")).toBe(true);
    const refusals = results.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected"
    );
    for (const { reason } of refusals) expect(reason).toBeInstanceOf(SurveySegmentChangedError);
    await expectOwnPrivateSegment(survey);
    expect(await prisma.segment.count({ where: { title: survey } })).toBe(1);
  });
});

describe("resetting a survey's filters", () => {
  test("with a shared segment titled with its id, is refused as input, not as a database fault", async () => {
    const victim = await s.victimIn(s.b.workspaceId);
    await prisma.segment.create({
      data: {
        title: victim,
        isPrivate: false,
        filters: [],
        workspaceId: s.a.workspaceId,
        directoryId: s.b.directoryId,
      },
    });

    await expect(resetSegmentInSurvey(victim)).rejects.toBeInstanceOf(InvalidInputError);

    expect(await segmentOfSurvey(victim)).toBeNull();
  });
});

describe("a survey of a workspace with no directory yet", () => {
  test("its id is refused as a segment title in a directory of the organization", async () => {
    const victim = await s.victimIn(s.bare);
    const attackerSurvey = await s.survey(s.a.workspaceId, "Attacker", "app");

    await expect(
      createSegment(
        {
          workspaceId: s.a.workspaceId,
          title: victim,
          isPrivate: false,
          surveyId: attackerSurvey,
          filters: ATTACKER_FILTERS,
        },
        { expectedDirectoryId: s.a.directoryId }
      )
    ).rejects.toThrow(new InvalidInputError("A segment cannot be titled with the id of a survey"));
  });

  test("a copy into a directory renames a segment titled with its id", async () => {
    const victim = await s.victimIn(s.bare);
    // Written before the check covered the whole organization.
    const attackerSurvey = await s.survey(s.a.workspaceId, "Attacker", "app");
    await prisma.segment.create({
      data: {
        title: victim,
        isPrivate: false,
        filters: [],
        workspaceId: s.a.workspaceId,
        directoryId: s.a.directoryId,
        surveys: { connect: { id: attackerSurvey } },
      },
    });

    const copy = await copySurveyToOtherWorkspace(
      s.a.workspaceId,
      attackerSurvey,
      s.b.workspaceId,
      s.ownerId
    );

    const copied = await segmentOfSurvey(copy.id);
    expect(copied?.title).not.toBe(victim);
    expect(copied?.title.startsWith(`${victim}-`)).toBe(true);
  });
});
