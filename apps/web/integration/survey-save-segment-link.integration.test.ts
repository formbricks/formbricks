import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  createDefaultAttributeKeys,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import {
  createSurvey,
  loadNewSegmentInSurvey,
  selectSurvey,
  updateSurvey,
  updateSurveyInternal,
} from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";

/**
 * ENG-6957 against real Postgres: a survey save changes the saved survey's targeting only.
 *
 * The editor save, its autosave and the v1 management PUT all reach `updateSurveyInternal` with the
 * survey's `segment` as the client sent it. Trusting it let a member who may write their own survey
 * change another survey's targeting, a Restricted one included: connect it to their segment
 * (`segment.surveys`), overwrite the filters of a segment it uses (`segment.id`), or delete its private
 * segment (a save that leaves app targeting). The unit suite mocks Prisma, so only a real database shows
 * which rows the save actually moved.
 *
 * Fixture: W is the member's own app survey, R a Restricted app survey owned by the organization owner,
 * each with its own private segment. `shared` is a shared segment.
 */

const BLOCKS = [
  {
    id: "clbk1234567890123456786957",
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

// These tests are about which segment a save may write or link (ENG-6957), on an organization that
// may use advanced targeting. The Contacts-licence rule on those writes (ENG-7267) has its own tests.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: async () => true,
}));

const EMAIL_FILTER = [
  {
    id: "clfilter00000000000006957",
    connector: null,
    resource: {
      id: "clresrc000000000000006957",
      root: { type: "attribute", contactAttributeKey: "email" },
      qualifier: { operator: "equals" },
      value: "someone@example.com",
    },
  },
];

let workspaceId: string;
let ownerId: string;
let memberId: string;
const ids = { W: "", R: "", segmentW: "", segmentR: "", shared: "" };

const member = (): TSurveyActorContext => ({
  enforced: true,
  isOrganizationAdmin: false,
  kind: "user",
  userId: memberId,
});

const seed = async (): Promise<void> => {
  const organization = await prisma.organization.create({ data: { name: "ENG-6957 Org" } });
  // Segments belong to the workspace's contact directory (ENG-7496).
  let directoryId: string;
  ({ workspaceId, directoryId } = await createWorkspaceWithContactDirectory(
    organization.id,
    "ENG-6957 Workspace"
  ));
  // The saves name `email`, and a survey save refuses a key its directory lacks (ENG-7746).
  await createDefaultAttributeKeys(directoryId);
  ownerId = (await prisma.user.create({ data: { name: "Owner", email: "owner@eng6957.test" } })).id;
  memberId = (await prisma.user.create({ data: { name: "Member", email: "member@eng6957.test" } })).id;

  const createAppSurvey = async (name: string, extra: Record<string, unknown> = {}) => {
    const surveyId = (
      await prisma.survey.create({
        data: { name, type: "app", status: "draft", workspaceId, blocks: BLOCKS as never, ...extra },
        select: { id: true },
      })
    ).id;
    const segmentId = (
      await prisma.segment.create({
        data: {
          title: surveyId,
          isPrivate: true,
          filters: [],
          workspaceId,
          surveys: { connect: { id: surveyId } },
        },
        select: { id: true },
      })
    ).id;
    return { surveyId, segmentId };
  };

  const w = await createAppSurvey("W");
  const r = await createAppSurvey("R", { visibility: "restricted", ownerId });
  ids.W = w.surveyId;
  ids.segmentW = w.segmentId;
  ids.R = r.surveyId;
  ids.segmentR = r.segmentId;
  ids.shared = (
    await prisma.segment.create({
      data: { title: "Shared", isPrivate: false, filters: [], workspaceId },
      select: { id: true },
    })
  ).id;
};

const loadSurvey = async (surveyId: string): Promise<TSurvey> =>
  prisma.survey
    .findUniqueOrThrow({ where: { id: surveyId }, select: selectSurvey })
    .then((survey) => transformPrismaSurvey<TSurvey>(survey));

const segmentIdOf = async (surveyId: string) =>
  (await prisma.survey.findUniqueOrThrow({ where: { id: surveyId }, select: { segmentId: true } })).segmentId;

describe("a survey save changes only its own survey's targeting (ENG-6957)", () => {
  beforeEach(async () => {
    await resetDb();
    await seed();
  });

  test("another survey's id in segment.surveys does not re-point that survey (editor save)", async () => {
    const w = await loadSurvey(ids.W);

    await updateSurvey(
      { ...w, segment: { ...w.segment!, surveys: [ids.W, ids.R] } },
      { targetingActor: member() }
    );

    expect(await segmentIdOf(ids.R)).toBe(ids.segmentR);
    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
  });

  test("another survey's id in segment.surveys does not re-point that survey (draft autosave)", async () => {
    const w = await loadSurvey(ids.W);

    await updateSurveyInternal({ ...w, segment: { ...w.segment!, surveys: [ids.R] } }, true, {
      targetingActor: member(),
    });

    expect(await segmentIdOf(ids.R)).toBe(ids.segmentR);
    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
  });

  test("the save still writes the survey's own private segment", async () => {
    const w = await loadSurvey(ids.W);

    await updateSurvey(
      { ...w, segment: { ...w.segment!, filters: EMAIL_FILTER } as never },
      { targetingActor: member() }
    );

    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
    const stored = await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentW } });
    expect(stored.filters).toEqual(EMAIL_FILTER);
  });

  // ENG-7269: R's owner writes R's private segment; nested in W's targeting, that save would change W's.
  test("a save that adds another survey's private segment as a nested filter is refused", async () => {
    const w = await loadSurvey(ids.W);
    const nestsR = [
      {
        id: "clfilter00000000000007269",
        connector: null,
        resource: {
          id: "clresrc000000000000007269",
          root: { type: "segment", segmentId: ids.segmentR },
          qualifier: { operator: "userIsIn" },
          value: ids.segmentR,
        },
      },
    ];

    await expect(
      updateSurvey(
        { ...w, segment: { ...w.segment!, filters: nestsR } as never },
        { targetingActor: member() }
      )
    ).rejects.toThrow("A segment filter can't use a survey's own targeting segment");
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentW } })).filters).toEqual([]);

    // A draft autosave stores its tree unchecked: a malformed node naming a private segment still counts.
    const w2 = await loadSurvey(ids.W);
    await expect(
      updateSurveyInternal(
        {
          ...w2,
          segment: { ...w2.segment!, filters: [{ type: "segment", segmentId: ids.segmentR }] } as never,
        },
        true,
        { targetingActor: member() }
      )
    ).rejects.toThrow("A segment filter can't use a survey's own targeting segment");
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentW } })).filters).toEqual([]);

    // A tree that already holds the reference (written before the rule) keeps saving.
    await prisma.segment.update({ where: { id: ids.segmentW }, data: { filters: nestsR } });
    const stored = await loadSurvey(ids.W);
    await updateSurvey(
      {
        ...stored,
        segment: {
          ...stored.segment!,
          filters: [...nestsR, ...EMAIL_FILTER].map((filter, index) =>
            index === 0 ? filter : { ...filter, connector: "and" }
          ),
        } as never,
      },
      { targetingActor: member() }
    );
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentW } })).filters).toHaveLength(2);

    // R's segment, nested by W's: R's own save may not change it, or W's audience would change with it.
    const r = await loadSurvey(ids.R);
    await expect(
      updateSurvey(
        { ...r, segment: { ...r.segment!, filters: EMAIL_FILTER } as never },
        { targetingActor: member() }
      )
    ).rejects.toThrow("This survey's targeting is used inside another segment");
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentR } })).filters).toEqual([]);
  });

  // The write requires the stored filters to equal the ones the save read: a second edit, read back
  // with non-empty filters, must still land.
  test("a second edit of the survey's own private segment lands", async () => {
    const first = await loadSurvey(ids.W);
    await updateSurvey(
      { ...first, segment: { ...first.segment!, filters: EMAIL_FILTER } as never },
      { targetingActor: member() }
    );
    const secondFilters = [
      { ...EMAIL_FILTER[0], resource: { ...EMAIL_FILTER[0].resource, value: "other@example.com" } },
    ];

    const second = await loadSurvey(ids.W);
    await updateSurvey(
      { ...second, segment: { ...second.segment!, filters: secondFilters } as never },
      { targetingActor: member() }
    );

    const stored = await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentW } });
    expect(stored.filters).toEqual(secondFilters);
  });

  test("a save that names its own survey still links it to another segment", async () => {
    const w = await loadSurvey(ids.W);
    const shared = await prisma.segment.findUniqueOrThrow({ where: { id: ids.shared } });

    await updateSurvey(
      {
        ...w,
        segment: {
          ...shared,
          description: shared.description ?? "",
          filters: [],
          surveys: [ids.W, ids.R],
        },
      },
      { targetingActor: member() }
    );

    expect(await segmentIdOf(ids.W)).toBe(ids.shared);
    expect(await segmentIdOf(ids.R)).toBe(ids.segmentR);
  });

  test("naming another survey's private segment does not write it", async () => {
    const w = await loadSurvey(ids.W);
    const segmentR = await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentR } });

    await updateSurvey(
      { ...w, segment: { ...segmentR, description: "", filters: EMAIL_FILTER, surveys: [] } as never },
      { targetingActor: member() }
    );

    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentR } })).filters).toEqual([]);
    expect(await segmentIdOf(ids.R)).toBe(ids.segmentR);
    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
  });

  test("a survey cannot link itself to another survey's private segment", async () => {
    const w = await loadSurvey(ids.W);
    const segmentR = await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentR } });

    await expect(
      updateSurvey(
        { ...w, segment: { ...segmentR, description: "", filters: EMAIL_FILTER, surveys: [ids.W] } as never },
        { targetingActor: member() }
      )
    ).rejects.toMatchObject({ name: "InvalidInputError" });

    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentR } })).filters).toEqual([]);
    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
  });

  test("leaving app targeting deletes the survey's own private segment, not the one the client names", async () => {
    const w = await loadSurvey(ids.W);
    const segmentR = await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentR } });

    await updateSurvey(
      { ...w, type: "link", segment: { ...segmentR, description: "", surveys: [] } as never },
      { targetingActor: member() }
    );

    expect(await segmentIdOf(ids.R)).toBe(ids.segmentR);
    expect(await segmentIdOf(ids.W)).toBeNull();
    expect(await prisma.segment.findUnique({ where: { id: ids.segmentW } })).toBeNull();
  });

  test("leaving app targeting keeps a shared segment for the surveys still on it", async () => {
    await prisma.survey.updateMany({
      where: { id: { in: [ids.W, ids.R] } },
      data: { segmentId: ids.shared },
    });
    const w = await loadSurvey(ids.W);

    await updateSurvey({ ...w, type: "link" }, { targetingActor: member() });

    expect(await segmentIdOf(ids.W)).toBeNull();
    expect(await segmentIdOf(ids.R)).toBe(ids.shared);
  });

  test("a save does not write the filters of a shared segment other surveys use", async () => {
    await prisma.survey.updateMany({
      where: { id: { in: [ids.W, ids.R] } },
      data: { segmentId: ids.shared },
    });
    const w = await loadSurvey(ids.W);

    await updateSurvey(
      { ...w, segment: { ...w.segment!, filters: EMAIL_FILTER } as never },
      { targetingActor: member() }
    );

    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.shared } })).filters).toEqual([]);
    expect(await segmentIdOf(ids.R)).toBe(ids.shared);
  });

  test("surveys already on the segment stay on it", async () => {
    await prisma.survey.update({ where: { id: ids.R }, data: { segmentId: ids.shared } });
    await prisma.survey.update({ where: { id: ids.W }, data: { segmentId: ids.shared } });
    const w = await loadSurvey(ids.W);
    expect(w.segment?.surveys.sort()).toEqual([ids.W, ids.R].sort());

    await updateSurvey(w, { targetingActor: member() });

    expect(await segmentIdOf(ids.W)).toBe(ids.shared);
    expect(await segmentIdOf(ids.R)).toBe(ids.shared);
  });

  // A private segment another survey also uses is not the saver's alone, so it is neither written nor
  // deleted by the saver's survey.
  test("a private segment another survey also uses is not written, and survives leaving app targeting", async () => {
    await prisma.survey.update({ where: { id: ids.R }, data: { segmentId: ids.segmentW } });
    const w = await loadSurvey(ids.W);

    await updateSurvey(
      { ...w, segment: { ...w.segment!, filters: EMAIL_FILTER } as never },
      { targetingActor: member() }
    );
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentW } })).filters).toEqual([]);

    await updateSurvey({ ...(await loadSurvey(ids.W)), type: "link" }, { targetingActor: member() });

    expect(await segmentIdOf(ids.W)).toBeNull();
    expect(await segmentIdOf(ids.R)).toBe(ids.segmentW);
    expect(await prisma.segment.findUnique({ where: { id: ids.segmentW } })).not.toBeNull();
  });

  // ADR 0069: a published survey's save lands only on the revision it read. The save's own targeting
  // write moves `updatedAt` too, and must not read as another save having won (409).
  test("a published app survey's save changes its targeting without refusing itself", async () => {
    // A live app survey needs a trigger to be saved with a non-draft status.
    const actionClass = await prisma.actionClass.create({
      data: { name: "Opened", type: "code", key: "opened", workspaceId },
      select: { id: true },
    });
    await prisma.survey.update({
      where: { id: ids.W },
      data: { status: "inProgress", triggers: { create: { actionClassId: actionClass.id } } },
    });

    // Linking a shared segment writes the survey row.
    const w = await loadSurvey(ids.W);
    await updateSurvey(
      { ...w, segment: { ...w.segment!, id: ids.shared, surveys: [ids.W] } },
      { targetingActor: member() }
    );
    expect(await segmentIdOf(ids.W)).toBe(ids.shared);

    // So does leaving app targeting.
    await updateSurvey({ ...(await loadSurvey(ids.W)), type: "link" }, { targetingActor: member() });
    expect(await segmentIdOf(ids.W)).toBeNull();
  });

  // ENG-6870 on the link path: the survey is targeted with the shared segment's stored tree, so a member
  // may not link it to a segment that reads a Restricted survey.
  test("a member cannot link their survey to a shared segment that reads a Restricted survey", async () => {
    await prisma.segment.update({
      where: { id: ids.shared },
      data: {
        filters: [
          {
            id: "clfilter00000000000006959",
            connector: null,
            resource: {
              id: "clresrc000000000000006959",
              root: { type: "surveyInteraction" },
              qualifier: { operator: "haveCompleted" },
              value: { surveyScope: "specific", surveyIds: [ids.R], within: { amount: 30, unit: "days" } },
            },
          },
        ],
      },
    });
    const w = await loadSurvey(ids.W);
    const shared = await prisma.segment.findUniqueOrThrow({ where: { id: ids.shared } });

    await expect(
      updateSurvey(
        { ...w, segment: { ...shared, description: "", filters: [], surveys: [ids.W] } as never },
        { targetingActor: member() }
      )
    ).rejects.toMatchObject({ name: "InvalidInputError" });

    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
  });

  // Load Segment (`loadNewSegmentInSurvey`) holds the same rule as the save.
  test("Load Segment refuses another survey's private segment", async () => {
    await expect(loadNewSegmentInSurvey(ids.W, ids.segmentR, member())).rejects.toMatchObject({
      name: "InvalidInputError",
    });

    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
    expect(await segmentIdOf(ids.R)).toBe(ids.segmentR);
  });

  test("Load Segment deletes the old private segment only when no survey uses it", async () => {
    await loadNewSegmentInSurvey(ids.W, ids.shared, member());
    expect(await segmentIdOf(ids.W)).toBe(ids.shared);
    expect(await prisma.segment.findUnique({ where: { id: ids.segmentW } })).toBeNull();

    // R's private segment, also used by W (only possible before this fix): R keeps it when W moves on.
    await prisma.survey.update({ where: { id: ids.W }, data: { segmentId: ids.segmentR } });
    await prisma.segment.update({ where: { id: ids.segmentR }, data: { title: ids.W } });
    await loadNewSegmentInSurvey(ids.W, ids.shared, member());

    expect(await segmentIdOf(ids.R)).toBe(ids.segmentR);
    expect(await prisma.segment.findUnique({ where: { id: ids.segmentR } })).not.toBeNull();
  });

  // ENG-7798: the route checks the caller's sight of the segment's filters before the write. A filter edit
  // landing after that check, here one that now reads R (Restricted, hidden from the member), is held off
  // by the attach's lock, or is seen by its re-check, so the attach never commits on filters it didn't check.
  test("Load Segment re-checks the segment's filters as a concurrent edit left them", async () => {
    const readsR = [
      {
        id: "clfilter00000000000007798",
        connector: null,
        resource: {
          id: "clresrc000000000000007798",
          root: { type: "surveyInteraction" },
          qualifier: { operator: "haveCompleted" },
          value: { surveyScope: "specific", surveyIds: [ids.R], within: { amount: 30, unit: "days" } },
        },
      },
    ];

    let attach: Promise<TSurvey> | undefined;
    await prisma.$transaction(
      async (tx) => {
        // As a segment edit writes: its row `FOR UPDATE`, then the new filters.
        await tx.$queryRaw`SELECT 1 FROM "Segment" WHERE "id" = ${ids.shared} FOR UPDATE`;
        await tx.segment.update({ where: { id: ids.shared }, data: { filters: readsR as never } });
        attach = loadNewSegmentInSurvey(ids.W, ids.shared, member());
        // Caught here so the rejection isn't unhandled while the edit commits; asserted below.
        attach.catch(() => undefined);
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    await expect(attach).rejects.toMatchObject({ name: "InvalidInputError" });
    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
    expect(await prisma.segment.findUnique({ where: { id: ids.segmentW } })).not.toBeNull();
  });

  test("Load Segment can re-load the survey's own private segment, which it keeps", async () => {
    await expect(loadNewSegmentInSurvey(ids.W, ids.segmentW, member())).resolves.toMatchObject({ id: ids.W });

    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
    expect(await prisma.segment.findUnique({ where: { id: ids.segmentW } })).not.toBeNull();
  });

  test("a new survey can't be created on another survey's private segment", async () => {
    const create = async (segmentId: string) => {
      const stored = await prisma.segment.findUniqueOrThrow({
        where: { id: segmentId },
        select: {
          id: true,
          title: true,
          description: true,
          isPrivate: true,
          filters: true,
          workspaceId: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      return createSurvey(
        workspaceId,
        {
          name: "New link survey",
          type: "link",
          blocks: BLOCKS as never,
          segment: { ...stored, surveys: [] } as never,
        },
        { creationFacts: { ownerId: null, visibility: "workspace" }, targetingActor: member() }
      );
    };

    await expect(create(ids.segmentR)).rejects.toMatchObject({ name: "InvalidInputError" });
    expect(await prisma.survey.count({ where: { name: "New link survey" } })).toBe(0);

    // A shared segment of the directory is still allowed.
    const created = await create(ids.shared);
    expect(await segmentIdOf(created.id)).toBe(ids.shared);
  });
});
