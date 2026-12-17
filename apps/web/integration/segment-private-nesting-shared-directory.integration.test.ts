import { createId } from "@paralleldrive/cuid2";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TBaseFilters } from "@formbricks/types/segment";
import {
  copySegmentOperation,
  createSegmentOperation,
  updateSegmentOperation,
} from "@/app/api/internal/segments/lib/operations";
import { ZSegmentCreateBody, ZSegmentUpdateBody } from "@/app/api/internal/segments/schemas";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import {
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { sessionOf } from "@/integration/dashboards-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import { getWorkspaceContactDirectoryId } from "@/modules/ee/contacts/lib/contact-directory";
import {
  PRIVATE_SEGMENT_NESTED_MESSAGE,
  assertNoAddedPrivateSegmentReferences,
  lockSegmentNestingInDirectory,
} from "@/modules/ee/contacts/segments/lib/helper";
import { createSegment } from "@/modules/ee/contacts/segments/lib/segments";

/**
 * ENG-7756 against real Postgres and SpiceDB: workspaces A and B share contact directory D, and C, in the
 * same organization, has no directory yet (a previous-release pod made it); each has an app survey with its
 * own private targeting segment. A writer of A alone may not nest B's private segment in a segment through
 * the internal segment routes (create, update, copy), as it may not nest A's own, nor C's, which joins D
 * with its id when C does; the refusal is the same either way. A tree that already holds such a reference
 * stays saveable. In a file of its own, not `segment-shared-directory`: it drives the route operations, so
 * it needs a writer's session and SpiceDB.
 */

vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(async () => true),
}));

const ids = {
  organization: "",
  workspaceA: "",
  workspaceC: "",
  directory: "",
  writerA: "",
  surveyA: "",
  privateA: "",
  privateB: "",
  privateC: "",
};

const attribute = (value: string): TBaseFilters => [
  {
    id: createId(),
    connector: null,
    resource: {
      id: createId(),
      root: { type: "attribute", contactAttributeKey: "plan" },
      qualifier: { operator: "equals" },
      value,
    },
  },
];

const nesting = (segmentId: string): TBaseFilters => [
  {
    id: createId(),
    connector: null,
    resource: {
      id: createId(),
      root: { type: "segment", segmentId },
      qualifier: { operator: "userIsIn" },
      value: segmentId,
    },
  },
];

const context = () => ({
  authentication: sessionOf(ids.writerA),
  requestId: "req",
  instance: "/api/internal/segments",
});

const createShared = (filters: TBaseFilters) =>
  createSegmentOperation({
    body: ZSegmentCreateBody.parse({
      workspaceId: ids.workspaceA,
      title: `Shared ${createId()}`,
      isPrivate: false,
      filters,
    }),
    ...context(),
  });

const updateFilters = (segmentId: string, filters: TBaseFilters) =>
  updateSegmentOperation({
    segmentId,
    workspaceId: ids.workspaceA,
    body: ZSegmentUpdateBody.parse({ filters }),
    ...context(),
  });

/** A shared segment of A, written straight to the database (data from before the rule, for the copy). */
const insertSharedSegment = async (filters: TBaseFilters): Promise<string> =>
  (
    await prisma.segment.create({
      data: {
        title: `Stored ${createId()}`,
        isPrivate: false,
        filters,
        workspaceId: ids.workspaceA,
        directoryId: ids.directory,
      },
      select: { id: true },
    })
  ).id;

const storedFilters = async (segmentId: string) =>
  JSON.stringify((await prisma.segment.findUniqueOrThrow({ where: { id: segmentId } })).filters);

/** An app survey of the workspace with its own private targeting segment, titled with the survey's id. */
const surveyWithPrivateSegment = async (workspaceId: string) => {
  // The save holds the keys its filters name (ENG-7746), so the workspace's directory needs `plan`.
  const directoryId = await getWorkspaceContactDirectoryId(workspaceId);
  if (directoryId) {
    await prisma.contactAttributeKey.upsert({
      where: { directoryId_key: { directoryId, key: "plan" } },
      create: { key: "plan", name: "plan", dataType: "string", directoryId, workspaceId },
      update: {},
    });
  }
  const survey = await prisma.survey.create({
    data: { name: "Survey", type: "app", status: "inProgress", workspaceId },
    select: { id: true },
  });
  const segment = await createSegment(
    { workspaceId, title: survey.id, isPrivate: true, filters: attribute("pro"), surveyId: survey.id },
    // No guard checks this fixture's filters; the directory it writes into is the workspace's own.
    { expectedDirectoryId: directoryId }
  );
  return { surveyId: survey.id, segmentId: segment.id };
};

const expectRefusal = async (response: Response) => {
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ detail: PRIVATE_SEGMENT_NESTED_MESSAGE });
};

beforeEach(async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "ENG-7756 Org" } });
  ids.organization = organization.id;
  const a = await createWorkspaceWithContactDirectory(organization.id, "A");
  ids.workspaceA = a.workspaceId;
  ids.directory = a.directoryId;
  const workspaceB = await createWorkspaceOnContactDirectory(organization.id, a.directoryId, "B");
  ids.workspaceC = (
    await prisma.workspace.create({
      data: { name: "C", organizationId: organization.id },
      select: { id: true },
    })
  ).id;
  await prisma.contactAttributeKey.create({
    data: {
      key: "plan",
      name: "plan",
      dataType: "string",
      directoryId: a.directoryId,
      workspaceId: a.workspaceId,
    },
  });

  // An organization member whose only access is a team with read & write on A.
  const writer = await prisma.user.create({ data: { email: "writer-a@eng7756.test", name: "Writer A" } });
  ids.writerA = writer.id;
  await prisma.membership.create({
    data: { accepted: true, organizationId: organization.id, role: "member", userId: writer.id },
  });
  const team = await prisma.team.create({ data: { name: "Team A", organizationId: organization.id } });
  await prisma.teamUser.create({ data: { role: "contributor", teamId: team.id, userId: writer.id } });
  await prisma.workspaceTeam.create({
    data: { permission: "readWrite", teamId: team.id, workspaceId: a.workspaceId },
  });

  ({ surveyId: ids.surveyA, segmentId: ids.privateA } = await surveyWithPrivateSegment(ids.workspaceA));
  ({ segmentId: ids.privateB } = await surveyWithPrivateSegment(workspaceB));
  ({ segmentId: ids.privateC } = await surveyWithPrivateSegment(ids.workspaceC));

  await synchronizeAuthzedIntegrationFixture();
}, 120_000);

describe("ENG-7756: nesting another workspace's private segment through the internal segment routes", () => {
  test("create refuses B's private segment as it refuses A's own, and stores nothing", async () => {
    await expectRefusal(await createShared(nesting(ids.privateA)));
    await expectRefusal(await createShared(nesting(ids.privateB)));

    expect(await prisma.segment.count({ where: { isPrivate: false } })).toBe(0);
  });

  test("create refuses the private segment of a workspace with no directory yet", async () => {
    // C's private segment has no directory now, and joins D with its id when C joins D.
    expect(await prisma.segment.findUniqueOrThrow({ where: { id: ids.privateC } })).toMatchObject({
      isPrivate: true,
      directoryId: null,
    });

    await expectRefusal(await createShared(nesting(ids.privateC)));
  });

  test("update refuses adding B's private segment, and keeps the stored filters", async () => {
    const created = await createShared(attribute("team"));
    expect(created.status).toBe(201);
    const { data } = (await created.json()) as { data: { id: string } };

    await expectRefusal(await updateFilters(data.id, nesting(ids.privateB)));

    expect(await storedFilters(data.id)).not.toContain(ids.privateB);
  });

  test("copy refuses a segment whose filters nest B's private segment, and creates no copy", async () => {
    const source = await insertSharedSegment(nesting(ids.privateB));

    await expectRefusal(
      await copySegmentOperation({ segmentId: source, surveyId: ids.surveyA, ...context() })
    );

    expect(await prisma.segment.count({ where: { title: { startsWith: "Copy of" } } })).toBe(0);
  });

  /** A private create: an upsert of the survey's own private segment, titled with the survey's id. */
  const createPrivate = (filters: TBaseFilters) =>
    createSegmentOperation({
      body: ZSegmentCreateBody.parse({
        workspaceId: ids.workspaceA,
        title: ids.surveyA,
        isPrivate: true,
        surveyId: ids.surveyA,
        filters,
      }),
      ...context(),
    });

  test("a private create resending a tree that already nests B's private segment stays saveable", async () => {
    // The survey's own private segment as a save before the rule left it. A create titled with the survey's
    // id upserts it, so the stored tree is what its references are compared against.
    const stored = nesting(ids.privateB);
    await prisma.segment.update({ where: { id: ids.privateA }, data: { filters: stored } });

    const response = await createPrivate(stored);

    expect(response.status).toBe(201);
    // The upsert hit the stored row rather than creating one: that row is the baseline it was checked against.
    expect(((await response.json()) as { data: { id: string } }).data.id).toBe(ids.privateA);
  });

  test("a private create with a stored baseline still refuses a private reference it adds", async () => {
    // Non-empty baseline, with C (no directory yet, in the organization) reachable in D: only the added
    // reference is checked, and it must still be refused.
    const stored = nesting(ids.privateB);
    await prisma.segment.update({ where: { id: ids.privateA }, data: { filters: stored } });

    await expectRefusal(await createPrivate([...stored, ...nesting(ids.privateC)]));

    expect(JSON.parse(await storedFilters(ids.privateA))).toEqual(stored);
  });

  test("a tree that already nests B's private segment stays saveable", async () => {
    const stored = nesting(ids.privateB);
    const segmentId = await insertSharedSegment(stored);

    const response = await updateFilters(segmentId, [
      ...stored,
      { ...attribute("team")[0], connector: "and" },
    ]);

    expect(response.status).toBe(200);
    expect(await storedFilters(segmentId)).toContain(ids.privateB);
  });
});

describe("ENG-7756: which private segments the guard counts", () => {
  // `directoryId` is the one the write lands in: D for a workspace on it, none for C.
  const expectNestingRefused = (segmentId: string, workspaceId: string, directoryId: string | null) =>
    expect(
      assertNoAddedPrivateSegmentReferences(nesting(segmentId), [], workspaceId, directoryId)
    ).rejects.toThrow(PRIVATE_SEGMENT_NESTED_MESSAGE);

  test("a workspace with no directory may not nest a private segment of a directory", async () => {
    // It would bring the nesting segment into D with its id on joining D.
    await expectNestingRefused(ids.privateB, ids.workspaceC, null);
  });

  test("a private segment left in the directory with no workspace of origin still counts", async () => {
    // As a deleted workspace, or one that left the directory, leaves its rows.
    const orphan = await prisma.segment.create({
      data: {
        title: createId(),
        isPrivate: true,
        filters: attribute("pro"),
        workspaceId: null,
        directoryId: ids.directory,
      },
      select: { id: true },
    });

    await expectNestingRefused(orphan.id, ids.workspaceA, ids.directory);
  });

  test("a private segment of another directory is accepted, as it can never reach D", async () => {
    // Survey copy carries such references across directories; nothing moves a segment between directories.
    const { workspaceId: workspaceE } = await createWorkspaceWithContactDirectory(ids.organization, "E");
    const { segmentId: privateE } = await surveyWithPrivateSegment(workspaceE);

    await expect(
      assertNoAddedPrivateSegmentReferences(nesting(privateE), [], ids.workspaceA, ids.directory)
    ).resolves.toBeUndefined();
  });

  test("another organization's private segment is accepted as an unknown id", async () => {
    const other = await prisma.organization.create({ data: { name: "Other Org" } });
    const { workspaceId: otherWorkspace } = await createWorkspaceWithContactDirectory(other.id, "Other");
    const { segmentId: otherPrivate } = await surveyWithPrivateSegment(otherWorkspace);

    await expect(
      assertNoAddedPrivateSegmentReferences(nesting(otherPrivate), [], ids.workspaceA, ids.directory)
    ).resolves.toBeUndefined();
    await expect(
      assertNoAddedPrivateSegmentReferences(nesting(createId()), [], ids.workspaceA, ids.directory)
    ).resolves.toBeUndefined();
    // Nor from a workspace with no directory: it only ever joins a directory of its own organization.
    await expect(
      assertNoAddedPrivateSegmentReferences(nesting(otherPrivate), [], ids.workspaceC, null)
    ).resolves.toBeUndefined();
  });

  test("another organization's directoryless private segment is accepted as an unknown id", async () => {
    const other = await prisma.organization.create({ data: { name: "Other Org" } });
    const otherWorkspace = (
      await prisma.workspace.create({
        data: { name: "Other", organizationId: other.id },
        select: { id: true },
      })
    ).id;
    const { segmentId: otherPrivate } = await surveyWithPrivateSegment(otherWorkspace);

    await expect(
      assertNoAddedPrivateSegmentReferences(nesting(otherPrivate), [], ids.workspaceA, ids.directory)
    ).resolves.toBeUndefined();
  });
});

describe("an app edit and a v3 edit that would nest each other (ENG-7746)", () => {
  const nests = (segmentId: string) =>
    [
      {
        id: createId(),
        connector: null,
        resource: {
          id: createId(),
          root: { type: "segment", segmentId },
          value: segmentId,
          qualifier: { operator: "userIsIn" },
        },
      },
    ] as TBaseFilters;

  test("the app edit waits on the segment a v3 edit holds, then refuses the cycle", async () => {
    const first = await insertSharedSegment([]);
    const second = await insertSharedSegment([]);
    let edit: Promise<Response> | undefined;

    // A v3 edit of `second` nesting `first`: it holds `second` FOR UPDATE until it commits. The app edit of
    // `first` nesting `second` read `second` without that filter, so only a check under its locks sees it.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Segment" WHERE "id" = ${second} FOR UPDATE`;
        await tx.segment.update({ where: { id: second }, data: { filters: nests(first) } });
        edit = updateFilters(first, nests(second));
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    const response = await edit!;
    expect(await response.json()).toMatchObject({
      detail: expect.stringContaining("Recursive segment filter"),
    });
    expect(response.status).toBe(422);
    expect((await prisma.segment.findUnique({ where: { id: first } }))?.filters).toEqual([]);
  });

  test("edits closing a four-segment cycle through disjoint rows never both commit", async () => {
    // S2 nests S3 and S4 nests S1 already. One edit makes S1 nest S2, the other S3 nest S4: they lock no
    // common row, so only the directory's nesting lock orders them and lets the second check see the cycle.
    const s1 = await insertSharedSegment([]);
    const s3 = await insertSharedSegment([]);
    const s2 = await insertSharedSegment(nests(s3));
    const s4 = await insertSharedSegment(nests(s1));
    let edit: Promise<Response> | undefined;

    await prisma.$transaction(
      async (tx) => {
        await lockSegmentNestingInDirectory(tx, ids.directory, nests(s2));
        await tx.segment.update({ where: { id: s1 }, data: { filters: nests(s2) } });
        edit = updateFilters(s3, nests(s4));
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    const response = await edit!;
    expect(await response.json()).toMatchObject({
      detail: expect.stringContaining("Recursive segment filter"),
    });
    expect(response.status).toBe(422);
    expect((await prisma.segment.findUnique({ where: { id: s3 } }))?.filters).toEqual([]);
  });
});
