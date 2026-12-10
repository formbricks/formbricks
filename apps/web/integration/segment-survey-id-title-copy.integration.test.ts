import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { InvalidInputError } from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import {
  createDefaultAttributeKeys,
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";
import { SurveySegmentChangedError, selectSurvey, updateSurveyInternal } from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";
import { updateContactDirectory } from "@/modules/ee/contacts/directories/lib/directory-service";
import { createSegment, resetSegmentInSurvey } from "@/modules/ee/contacts/segments/lib/segments";
import { copySurveyToOtherWorkspace } from "@/modules/survey/list/lib/survey";

/**
 * ENG-7561 against real Postgres and SpiceDB. A survey's private targeting segment is found by its title,
 * the survey's id. ENG-6956 refuses a segment titled with the id of a survey of the same contact directory,
 * but a copy into another directory wrote the source's title unchecked, and the app save then connected
 * whatever segment held the id, a shared one included. The unit suites mock Prisma, so only a real database
 * shows the `(directoryId, title)` index the copy and the connect meet on.
 */

vi.mock("@/lingodotdev/server", () => ({ getTranslate: async () => (key: string) => key }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: async () => true,
}));

const BLOCKS = [
  {
    id: "clbk1234567890123456780001",
    name: "Main Block",
    elements: [
      {
        id: "satisfaction",
        type: "openText",
        headline: { default: "What should we improve?" },
        required: true,
        inputType: "text",
        charLimit: { enabled: false },
      },
    ],
  },
];

const ATTACKER_FILTERS = [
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

type TSeed = Awaited<ReturnType<typeof seed>>;

/**
 * Workspace A (directory DA) and workspace B (directory DB) of one organization, with a member who can
 * write both; A2 shares A's directory and Bare has none (decision 3).
 */
const seed = async () => {
  const organization = await prisma.organization.create({ data: { name: "ENG-7561 Org" } });
  const owner = await prisma.user.create({ data: { email: "owner@eng-7561.test", name: "Owner" } });
  await prisma.membership.create({
    data: { accepted: true, organizationId: organization.id, role: "owner", userId: owner.id },
  });
  const a = await createWorkspaceWithContactDirectory(organization.id, "A");
  const b = await createWorkspaceWithContactDirectory(organization.id, "B");
  const a2 = await createWorkspaceOnContactDirectory(organization.id, a.directoryId, "A2");
  // The attacker's filters name `email`, which a segment's directory must hold (filters are checked
  // against the directory's attribute keys).
  await createDefaultAttributeKeys(a.directoryId);
  await createDefaultAttributeKeys(b.directoryId);
  const bare = (await prisma.workspace.create({ data: { name: "Bare", organizationId: organization.id } }))
    .id;
  expect(await drainAuthzedOutbox()).toMatchObject({ deadLettered: 0, failed: 0, status: "drained" });

  const actionClasses = new Map<string, string>();
  /** A survey of the workspace; its trigger lets a save publish it as an app survey. */
  const survey = async (
    workspaceId: string,
    name: string,
    type: "app" | "link",
    status: "draft" | "inProgress" = "inProgress"
  ) => {
    if (!actionClasses.has(workspaceId)) {
      actionClasses.set(
        workspaceId,
        (
          await prisma.actionClass.create({
            data: { name: "Opened", type: "code", key: "opened", workspaceId },
            select: { id: true },
          })
        ).id
      );
    }
    return (
      await prisma.survey.create({
        data: {
          name,
          type,
          status,
          workspaceId,
          blocks: BLOCKS as never,
          triggers: { create: { actionClassId: actionClasses.get(workspaceId)! } },
        },
        select: { id: true },
      })
    ).id;
  };

  return {
    organizationId: organization.id,
    ownerId: owner.id,
    a,
    b,
    a2,
    bare,
    survey,
    /** The id the attacker titles a segment with: a survey they cannot write, in the target workspace. */
    victimIn: (workspaceId: string, status: "draft" | "inProgress" = "inProgress") =>
      survey(workspaceId, "Victim", "link", status),
  };
};

/**
 * The attacker's shared segment in A, titled with the victim's id. `createSegment` now refuses it (the title
 * check covers the whole organization), so it is written as a segment from before that check would be,
 * after asserting the refusal.
 */
const plantInSource = async (s: TSeed, title: string) => {
  const attackerSurvey = await s.survey(s.a.workspaceId, "Attacker", "app");
  await expect(
    createSegment(
      {
        workspaceId: s.a.workspaceId,
        title,
        isPrivate: false,
        surveyId: attackerSurvey,
        filters: ATTACKER_FILTERS,
      },
      { expectedDirectoryId: s.a.directoryId }
    )
  ).rejects.toThrow(new InvalidInputError("A segment cannot be titled with the id of a survey"));
  const planted = await prisma.segment.create({
    data: {
      title,
      isPrivate: false,
      filters: ATTACKER_FILTERS as never,
      workspaceId: s.a.workspaceId,
      directoryId: s.a.directoryId,
      surveys: { connect: { id: attackerSurvey } },
    },
    select: { id: true },
  });
  return { attackerSurvey, planted };
};

const loadSurvey = async (surveyId: string) =>
  transformPrismaSurvey<TSurvey>(
    await prisma.survey.findUniqueOrThrow({ where: { id: surveyId }, select: selectSurvey })
  );

/** The owner switches the survey to an app survey: the editor saves it with no segment. */
const switchToApp = async (surveyId: string, skipValidation: boolean) =>
  updateSurveyInternal({ ...(await loadSurvey(surveyId)), type: "app", segment: null }, skipValidation);

const segmentOfSurvey = async (surveyId: string) => {
  const { segment } = await prisma.survey.findUniqueOrThrow({
    where: { id: surveyId },
    select: { segment: { select: { id: true, title: true, isPrivate: true, filters: true } } },
  });
  return segment;
};

const readSegment = (id: string) =>
  prisma.segment.findUniqueOrThrow({
    where: { id },
    select: {
      title: true,
      isPrivate: true,
      filters: true,
      directoryId: true,
      surveys: { select: { id: true } },
    },
  });

/** Every segment titled with a survey id the attacker cannot reach, so any link to one is a plant. */
const expectOwnPrivateSegment = async (surveyId: string) => {
  const segment = await segmentOfSurvey(surveyId);
  expect(segment).toMatchObject({ title: surveyId, isPrivate: true, filters: [] });
};

let s: TSeed;

/** A save without validation only takes a draft; a publish takes the live survey. */
const victimFor = (workspaceId: string, skipValidation: boolean) =>
  s.victimIn(workspaceId, skipValidation ? "draft" : "inProgress");

beforeEach(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
  s = await seed();
});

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
    for (const result of results) {
      if (result.status === "rejected") expect(result.reason).toBeInstanceOf(SurveySegmentChangedError);
    }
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

describe("a workspace with no directory joining one", () => {
  test("adopts a shared segment titled with a survey id renamed, so segments nesting it keep resolving", async () => {
    // Left from before the check covered the whole organization: a shared segment of a directoryless
    // workspace titled with the id of a survey of the directory it joins later, nested by a private one.
    const victim = await s.victimIn(s.b.workspaceId, "draft");
    const planted = await prisma.segment.create({
      data: { title: victim, isPrivate: false, filters: [], workspaceId: s.bare },
      select: { id: true },
    });
    const nesting = await prisma.segment.create({
      data: {
        title: await s.survey(s.bare, "Nesting", "app"),
        isPrivate: true,
        filters: [
          {
            id: "n1",
            connector: null,
            resource: {
              id: "r1",
              root: { type: "segment", segmentId: planted.id },
              qualifier: { operator: "userIsIn" },
              value: planted.id,
            },
          },
        ] as never,
        workspaceId: s.bare,
      },
      select: { id: true },
    });
    const ordinary = await prisma.segment.create({
      data: { title: "Power users", isPrivate: false, filters: [], workspaceId: s.bare },
      select: { id: true },
    });
    // A second directoryless workspace with a segment of the same title (the legacy unique index is per
    // workspace): both join in one call, so their new titles must differ.
    const { id: bare2 } = await prisma.workspace.create({
      data: { name: "Bare 2", organizationId: s.organizationId },
      select: { id: true },
    });
    const plantedToo = await prisma.segment.create({
      data: { title: victim, isPrivate: false, filters: [], workspaceId: bare2 },
      select: { id: true },
    });

    // The first one's new title already held in the directory, the second one's in its own workspace (a
    // directoryless segment, unique per workspace): each gets a random suffix instead.
    await prisma.segment.create({
      data: {
        title: `${victim}-${planted.id}`,
        isPrivate: false,
        filters: [],
        workspaceId: s.b.workspaceId,
        directoryId: s.b.directoryId,
      },
    });
    const holder = await prisma.segment.create({
      data: { title: `${victim}-${plantedToo.id}`, isPrivate: false, filters: [], workspaceId: bare2 },
      select: { id: true },
    });

    await updateContactDirectory({
      organizationId: s.organizationId,
      directoryId: s.b.directoryId,
      workspaceIds: [s.b.workspaceId, s.bare, bare2],
    });

    const renamed = await readSegment(planted.id);
    expect(renamed.directoryId).toBe(s.b.directoryId);
    expect(renamed.title).toMatch(new RegExp(String.raw`^${victim}-${planted.id}-[a-z0-9]+$`));
    expect(await readSegment(holder.id)).toMatchObject({
      directoryId: s.b.directoryId,
      title: `${victim}-${plantedToo.id}`,
    });
    const renamedToo = await readSegment(plantedToo.id);
    expect(renamedToo.directoryId).toBe(s.b.directoryId);
    expect(renamedToo.title).toMatch(new RegExp(String.raw`^${victim}-${plantedToo.id}-[a-z0-9]+$`));
    // A nested segment resolves only within the nesting segment's directory (`prisma-query.ts`, the
    // segment filter's directory check): both now share it.
    expect(await readSegment(nesting.id)).toMatchObject({ directoryId: s.b.directoryId });
    expect(await readSegment(ordinary.id)).toMatchObject({ directoryId: s.b.directoryId });
    await switchToApp(victim, true);
    await expectOwnPrivateSegment(victim);
  });
});
