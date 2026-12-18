import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TBaseFilter } from "@formbricks/types/segment";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { deleteV3Segment } from "@/app/api/v3/segments/lib/segment-operations";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import { clearProjectionScopeReady, setProjectionScopeReady } from "@/lib/authzed/scope-readiness";
import {
  OWN_SEGMENT_TAKEN_IN_DIRECTORY_MESSAGE,
  lockV3SurveySegmentTarget,
} from "../saved-segment-targeting";
import { resolveV3SurveyTargetingActor } from "../visibility-context";
import { createV3SurveyResponseFromRawInput, getV3Survey, patchV3SurveyResponse } from "./operations";

/**
 * ENG-7746 ticket 09: a survey PATCH targets a saved segment of the contact directory its workspace
 * uses, through the real v3 operations against PostgreSQL and SpiceDB, called the way the route and
 * the MCP tool call them.
 *
 * Layout: workspace A on directory D (shared segment S, another survey's private segment P); workspace
 * C on directory F (shared segment SF); workspace N with no directory. The owner holds every
 * permission; the member has no team, so survey.write on nothing.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

const instance = "/api/v3/surveys";
const ids = {
  organization: "",
  workspaceA: "",
  workspaceN: "",
  directoryD: "",
  owner: "",
  member: "",
  apiKey: "",
  segmentS: "",
  segmentSF: "",
  segmentP: "",
};

const writeKeyOnA = (): TV3Authentication =>
  ({
    type: "apiKey",
    apiKeyId: ids.apiKey,
    organizationId: ids.organization,
    organizationAccess: { accessControl: { read: false, write: false } },
    workspacePermissions: [{ workspaceId: ids.workspaceA, workspaceName: "A", permission: "write" }],
  }) as never;

const segmentIdOf = async (surveyId: string) =>
  (await prisma.survey.findUniqueOrThrow({ where: { id: surveyId }, select: { segmentId: true } })).segmentId;

const planIsPro = {
  id: "clfilterplan0000000000001",
  connector: null,
  resource: {
    id: "clresrcplan00000000000001",
    root: { type: "attribute", contactAttributeKey: "plan" },
    qualifier: { operator: "equals" },
    value: "pro",
  },
} satisfies TBaseFilter;

const block = {
  id: "blockmain",
  name: "Main",
  elements: [{ id: "q1", type: "openText", headline: { "en-US": "Anything?" }, required: false }],
};

const createAppSurvey = async (workspaceId: string): Promise<string> => {
  const created = await createV3SurveyResponseFromRawInput({
    body: { workspaceId, name: "App survey", type: "app", blocks: [block] },
    authentication: sessionOf(ids.owner),
    requestId: "req",
    instance,
  });
  expect(created.status).toBe(201);
  return ((await created.json()) as { data: { id: string } }).data.id;
};

/** v3 create gives every app survey a private segment of its own, which carries its filters. */
const createSurveyOnOwnSegment = async (
  workspaceId = ids.workspaceA
): Promise<{ surveyId: string; ownSegmentId: string }> => {
  const surveyId = await createAppSurvey(workspaceId);
  const ownSegmentId = await segmentIdOf(surveyId);
  expect(ownSegmentId).not.toBeNull();
  return { surveyId, ownSegmentId: ownSegmentId! };
};

const target = (surveyId: string, targeting: unknown, authentication = sessionOf(ids.owner)) =>
  patchV3SurveyResponse({ surveyId, body: { targeting }, authentication, requestId: "req", instance });

const invalidParamsOf = async (response: Response): Promise<string[]> =>
  ((await response.clone().json()) as { invalid_params?: { name: string }[] }).invalid_params?.map(
    ({ name }) => name
  ) ?? [];

beforeAll(async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Segment targeting" } });
  ids.organization = organization.id;
  const a = await createWorkspaceWithContactDirectory(organization.id, "A");
  const c = await createWorkspaceWithContactDirectory(organization.id, "C");
  ids.workspaceA = a.workspaceId;
  ids.directoryD = a.directoryId;
  ids.workspaceN = (
    await prisma.workspace.create({
      data: { name: "N", organizationId: organization.id },
      select: { id: true },
    })
  ).id;

  const owner = await prisma.user.create({ data: { email: "owner@segment-targeting.test", name: "Owner" } });
  const member = await prisma.user.create({
    data: { email: "member@segment-targeting.test", name: "Member" },
  });
  await prisma.membership.createMany({
    data: [
      { accepted: true, organizationId: organization.id, role: "owner", userId: owner.id },
      { accepted: true, organizationId: organization.id, role: "member", userId: member.id },
    ],
  });
  ids.owner = owner.id;
  ids.member = member.id;

  const key = await prisma.apiKey.create({
    data: {
      hashedKey: "segment-targeting-hash",
      label: "write-a",
      organizationId: organization.id,
      organizationAccess: { accessControl: { read: false, write: false } },
    },
  });
  await prisma.apiKeyWorkspace.create({
    data: { apiKeyId: key.id, permission: "write", workspaceId: a.workspaceId },
  });
  ids.apiKey = key.id;

  const segment = (workspaceId: string, directoryId: string, title: string, isPrivate = false) =>
    prisma.segment
      .create({ data: { title, isPrivate, workspaceId, directoryId, filters: [] }, select: { id: true } })
      .then(({ id }) => id);
  ids.segmentS = await segment(a.workspaceId, a.directoryId, "Shared in D");
  ids.segmentSF = await segment(c.workspaceId, c.directoryId, "Shared in F");
  ids.segmentP = await segment(a.workspaceId, a.directoryId, "Private in D", true);
  await prisma.contactAttributeKey.create({
    data: { key: "plan", name: "Plan", directoryId: a.directoryId, workspaceId: a.workspaceId },
  });

  await synchronizeAuthzedIntegrationFixture();
  await setProjectionScopeReady("survey", "integration");
}, 120_000);

afterAll(async () => {
  await clearProjectionScopeReady("survey");
});

beforeEach(() => {
  entitlement.contacts = true;
});

describe("PATCH targeting.segmentId (ENG-7746)", () => {
  test("attaches the shared segment, deletes the survey's old private segment, and GET names it", async () => {
    const { surveyId, ownSegmentId } = await createSurveyOnOwnSegment();

    const patched = await target(surveyId, { segmentId: ids.segmentS });
    expect(await outcomeOf(patched)).toEqual({ status: 200 });
    expect(((await patched.json()) as { data: { targeting: unknown } }).data.targeting).toEqual({
      segmentId: ids.segmentS,
    });

    expect(await segmentIdOf(surveyId)).toBe(ids.segmentS);
    expect(await prisma.segment.findUnique({ where: { id: ownSegmentId } })).toBeNull();

    const read = await getV3Survey({
      surveyId,
      authentication: sessionOf(ids.owner),
      requestId: "req",
      instance,
    });
    expect(((await read.json()) as { data: { targeting: unknown } }).data.targeting).toEqual({
      segmentId: ids.segmentS,
    });

    // Sending back what GET returned is a no-op.
    expect(await outcomeOf(await target(surveyId, { segmentId: ids.segmentS }))).toEqual({ status: 200 });
    expect(await segmentIdOf(surveyId)).toBe(ids.segmentS);
  });

  test("an API key with write on the workspace attaches it too", async () => {
    const { surveyId } = await createSurveyOnOwnSegment();
    expect(await outcomeOf(await target(surveyId, { segmentId: ids.segmentS }, writeKeyOnA()))).toEqual({
      status: 200,
    });
    expect(await segmentIdOf(surveyId)).toBe(ids.segmentS);
  });

  test("filters and segmentId together are a 422 on targeting", async () => {
    const { surveyId, ownSegmentId } = await createSurveyOnOwnSegment();
    const response = await target(surveyId, { filters: [], segmentId: ids.segmentS });
    expect(response.status).toBe(422);
    expect(await invalidParamsOf(response)).toContain("targeting");
    expect(await segmentIdOf(surveyId)).toBe(ownSegmentId);
  });

  test("a segment of another directory is a 422 on targeting.segmentId", async () => {
    const { surveyId, ownSegmentId } = await createSurveyOnOwnSegment();
    const response = await target(surveyId, { segmentId: ids.segmentSF });
    expect(response.status).toBe(422);
    expect(await invalidParamsOf(response)).toEqual(["targeting.segmentId"]);
    expect(await segmentIdOf(surveyId)).toBe(ownSegmentId);
  });

  test("another survey's private segment is a 422 on targeting.segmentId", async () => {
    const { surveyId, ownSegmentId } = await createSurveyOnOwnSegment();
    const response = await target(surveyId, { segmentId: ids.segmentP });
    expect(response.status).toBe(422);
    expect(await invalidParamsOf(response)).toEqual(["targeting.segmentId"]);
    expect(await segmentIdOf(surveyId)).toBe(ownSegmentId);
  });

  test("a survey whose workspace has no directory is refused", async () => {
    const { surveyId, ownSegmentId } = await createSurveyOnOwnSegment(ids.workspaceN);
    expect((await target(surveyId, { segmentId: ids.segmentS })).status).toBe(403);
    expect(await segmentIdOf(surveyId)).toBe(ownSegmentId);
  });

  test("without the contacts licence it is refused", async () => {
    const { surveyId, ownSegmentId } = await createSurveyOnOwnSegment();
    entitlement.contacts = false;
    expect((await target(surveyId, { segmentId: ids.segmentS })).status).toBe(403);
    expect(await segmentIdOf(surveyId)).toBe(ownSegmentId);
  });

  test("a user without survey.write on the survey is refused", async () => {
    const { surveyId, ownSegmentId } = await createSurveyOnOwnSegment();
    const response = await target(surveyId, { segmentId: ids.segmentS }, sessionOf(ids.member));
    expect(response.status).toBe(403);
    expect(await segmentIdOf(surveyId)).toBe(ownSegmentId);
  });

  test("filters on a survey on a shared segment detach it onto its own segment; the shared one is untouched", async () => {
    const { surveyId } = await createSurveyOnOwnSegment();
    expect((await target(surveyId, { segmentId: ids.segmentS })).status).toBe(200);
    const sharedBefore = await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentS } });

    const response = await target(surveyId, { filters: [planIsPro] });
    expect(await outcomeOf(response)).toEqual({ status: 200 });
    expect(((await response.json()) as { data: { targeting: unknown } }).data.targeting).toEqual({
      filters: [planIsPro],
    });

    const ownSegmentId = await segmentIdOf(surveyId);
    expect(ownSegmentId).not.toBe(ids.segmentS);
    expect(
      await prisma.segment.findUniqueOrThrow({
        where: { id: ownSegmentId! },
        select: { title: true, isPrivate: true, filters: true, workspaceId: true, directoryId: true },
      })
    ).toEqual({
      title: surveyId,
      isPrivate: true,
      filters: [planIsPro],
      workspaceId: ids.workspaceA,
      directoryId: ids.directoryD,
    });
    expect(await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentS } })).toEqual(sharedBefore);

    const read = await getV3Survey({
      surveyId,
      authentication: sessionOf(ids.owner),
      requestId: "req",
      instance,
    });
    expect(((await read.json()) as { data: { targeting: unknown } }).data.targeting).toEqual({
      filters: [planIsPro],
    });
  });

  test("empty filters detach too, and an API key with write on the workspace may do it", async () => {
    const { surveyId } = await createSurveyOnOwnSegment();
    expect((await target(surveyId, { segmentId: ids.segmentS }, writeKeyOnA())).status).toBe(200);

    expect(await outcomeOf(await target(surveyId, { filters: [] }, writeKeyOnA()))).toEqual({ status: 200 });
    const ownSegment = await prisma.segment.findUniqueOrThrow({
      where: { id: (await segmentIdOf(surveyId))! },
      select: { title: true, isPrivate: true, filters: true },
    });
    expect(ownSegment).toEqual({ title: surveyId, isPrivate: true, filters: [] });
  });

  test("a detach is refused like any other targeting change without the licence or survey.write", async () => {
    const { surveyId } = await createSurveyOnOwnSegment();
    expect((await target(surveyId, { segmentId: ids.segmentS })).status).toBe(200);

    expect((await target(surveyId, { filters: [] }, sessionOf(ids.member))).status).toBe(403);
    entitlement.contacts = false;
    expect((await target(surveyId, { filters: [] })).status).toBe(403);
    expect(await segmentIdOf(surveyId)).toBe(ids.segmentS);
  });

  test("a detach refuses new filters that name an unknown attribute key, writing nothing", async () => {
    const { surveyId } = await createSurveyOnOwnSegment();
    expect((await target(surveyId, { segmentId: ids.segmentS })).status).toBe(200);
    const unknownKey = {
      ...planIsPro,
      resource: { ...planIsPro.resource, root: { type: "attribute", contactAttributeKey: "nope" } },
    };

    expect((await target(surveyId, { filters: [unknownKey] })).status).toBe(422);
    expect(await segmentIdOf(surveyId)).toBe(ids.segmentS);
    expect(await prisma.segment.findFirst({ where: { title: surveyId } })).toBeNull();
  });

  test("two concurrent detaches leave the survey on one own segment and never a server error", async () => {
    const { surveyId } = await createSurveyOnOwnSegment();
    expect((await target(surveyId, { segmentId: ids.segmentS })).status).toBe(200);

    const responses = await Promise.all([
      target(surveyId, { filters: [planIsPro] }),
      target(surveyId, { filters: [] }),
    ]);
    const statuses = responses.map(({ status }) => status).sort((a, b) => a - b);
    expect([
      [200, 409],
      [200, 200],
    ]).toContainEqual(statuses);
    const own = await prisma.segment.findMany({ where: { title: surveyId }, select: { id: true } });
    expect(own).toHaveLength(1);
    expect(await segmentIdOf(surveyId)).toBe(own[0].id);
  });

  test("two concurrent attaches leave one consistent segment and never a server error", async () => {
    const { surveyId, ownSegmentId } = await createSurveyOnOwnSegment();
    const other = await prisma.segment.create({
      data: { title: "Second shared", isPrivate: false, workspaceId: ids.workspaceA, filters: [] },
      select: { id: true },
    });

    const responses = await Promise.all([
      target(surveyId, { segmentId: ids.segmentS }),
      target(surveyId, { segmentId: other.id }),
    ]);
    const statuses = responses.map(({ status }) => status).sort((a, b) => a - b);
    // Whichever loses the compare-and-set on segmentId gets a 409; if they serialize, both win in turn.
    expect([
      [200, 409],
      [200, 200],
    ]).toContainEqual(statuses);
    expect([ids.segmentS, other.id]).toContain(await segmentIdOf(surveyId));
    expect(await prisma.segment.findUnique({ where: { id: ownSegmentId } })).toBeNull();
  });
});

describe("an attach holds the saved segment and what it nests until it commits (ENG-7746)", () => {
  const sharedSegmentInD = (filters: unknown[] = []) =>
    prisma.segment
      .create({
        data: {
          title: `Held ${Math.random().toString(36).slice(2)}`,
          isPrivate: false,
          workspaceId: ids.workspaceA,
          directoryId: ids.directoryD,
          filters: filters as never,
        },
        select: { id: true },
      })
      .then(({ id }) => id);

  test("a segment delete waits for an attach holding the segment, then answers 409 segment_in_use", async () => {
    const { surveyId } = await createSurveyOnOwnSegment();
    const segmentId = await sharedSegmentInD();
    const actor = await resolveV3SurveyTargetingActor(sessionOf(ids.owner), ids.organization);
    let deletion: Promise<Response> | undefined;

    // The attach's write step, held: the locks, then the connect, uncommitted.
    await prisma.$transaction(
      async (tx) => {
        await lockV3SurveySegmentTarget(tx, {
          workspaceId: ids.workspaceA,
          segmentId,
          directoryId: ids.directoryD,
          actor,
        });
        await tx.survey.update({ where: { id: surveyId }, data: { segmentId } });
        deletion = deleteV3Segment({
          contactDirectoryId: ids.directoryD,
          segmentId,
          authentication: sessionOf(ids.owner),
          requestId: "req",
          instance,
        });
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    expect(await outcomeOf(await (deletion as Promise<Response>))).toEqual({
      status: 409,
      code: "segment_in_use",
    });
    expect(await prisma.segment.findUnique({ where: { id: segmentId } })).not.toBeNull();
    expect(await segmentIdOf(surveyId)).toBe(segmentId);
  });

  test("a filter edit committed after the checks, reading a survey hidden from the caller, refuses the attach", async () => {
    const { surveyId, ownSegmentId } = await createSurveyOnOwnSegment();
    const segmentId = await sharedSegmentInD();
    // An API key can't see a restricted survey, so may not target with filters that read it (ENG-6870).
    const hidden = await prisma.survey.create({
      data: {
        name: "Hidden",
        type: "app",
        status: "inProgress",
        workspaceId: ids.workspaceA,
        visibility: "restricted",
        ownerId: ids.owner,
      },
      select: { id: true },
    });
    const readsHidden = [
      {
        id: "clfilterhidden00000000001",
        connector: null,
        resource: {
          id: "clresrchidden000000000001",
          root: { type: "surveyInteraction" },
          qualifier: { operator: "haveSeen" },
          value: { surveyScope: "specific", surveyIds: [hidden.id], within: { amount: 30, unit: "days" } },
        },
      },
    ];
    let attach: Promise<Response> | undefined;

    // A segment edit holding the row: its new filters are uncommitted while the attach checks the old ones,
    // then the attach's lock waits for it and re-checks what it committed.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Segment" WHERE "id" = ${segmentId} FOR UPDATE`;
        await tx.segment.update({ where: { id: segmentId }, data: { filters: readsHidden as never } });
        attach = target(surveyId, { segmentId }, writeKeyOnA());
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    const response = await (attach as Promise<Response>);
    expect(response.status).toBe(422);
    expect(await invalidParamsOf(response)).toEqual(["targeting.segmentId"]);
    expect(await segmentIdOf(surveyId)).toBe(ownSegmentId);
    await prisma.survey.delete({ where: { id: hidden.id } });
  });
});

describe("filters on a survey whose own segment is in the directory its workspace left (ENG-7746)", () => {
  /** A workspace on directory D1, whose survey's own segment stays in D1 when the workspace moves on. */
  const surveyLeftBehind = async (name: string) => {
    const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(ids.organization, name);
    await synchronizeAuthzedIntegrationFixture();
    const { surveyId, ownSegmentId } = await createSurveyOnOwnSegment(workspaceId);
    // Targeted in D1, so empty filters are a change.
    await prisma.segment.update({ where: { id: ownSegmentId }, data: { filters: [planIsPro] } });
    return { workspaceId, leftDirectoryId: directoryId, surveyId, ownSegmentId };
  };

  test("moves the own segment into the workspace's new directory with the filters", async () => {
    const { workspaceId, leftDirectoryId, surveyId, ownSegmentId } = await surveyLeftBehind("Moved");
    // Unlinked with `keep`, then linked to another directory: the survey keeps its segment in D1.
    const next = await prisma.contactDirectory.create({
      data: { organizationId: ids.organization, name: "Next", matchingKey: "email" },
      select: { id: true },
    });
    await prisma.contactAttributeKey.create({ data: { key: "plan", name: "Plan", directoryId: next.id } });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { contactDirectoryId: next.id } });

    const planIsTeam = { ...planIsPro, resource: { ...planIsPro.resource, value: "team" } };
    const response = await target(surveyId, { filters: [planIsTeam] });

    expect(await outcomeOf(response)).toEqual({ status: 200 });
    expect(await segmentIdOf(surveyId)).toBe(ownSegmentId);
    expect(
      await prisma.segment.findMany({
        where: { title: surveyId },
        select: { id: true, directoryId: true, filters: true },
      })
    ).toEqual([{ id: ownSegmentId, directoryId: next.id, filters: [planIsTeam] }]);
    expect(await prisma.segment.count({ where: { directoryId: leftDirectoryId } })).toBe(0);
  });

  test("on a workspace left with no directory, never rewrites the segment inside the directory it left", async () => {
    const { workspaceId, leftDirectoryId, surveyId, ownSegmentId } = await surveyLeftBehind("Unlinked");
    await prisma.workspace.update({ where: { id: workspaceId }, data: { contactDirectoryId: null } });

    const response = await target(surveyId, { filters: [] });

    expect(await outcomeOf(response)).toEqual({ status: 200 });
    expect(await segmentIdOf(surveyId)).toBe(ownSegmentId);
    expect(
      await prisma.segment.findUniqueOrThrow({ where: { id: ownSegmentId }, select: { directoryId: true } })
    ).toEqual({ directoryId: null });
    expect(await prisma.segment.count({ where: { directoryId: leftDirectoryId } })).toBe(0);
  });

  test("refuses while a segment of the directory it left nests it, changing nothing", async () => {
    const { workspaceId, leftDirectoryId, surveyId, ownSegmentId } = await surveyLeftBehind("Nested");
    const nestedBy = await prisma.segment.create({
      data: {
        title: "Nests the own segment",
        workspaceId,
        directoryId: leftDirectoryId,
        filters: [
          {
            id: "clfilternest000000000001",
            connector: null,
            resource: {
              id: "clresrcnest0000000000001",
              root: { type: "segment", segmentId: ownSegmentId },
              qualifier: { operator: "userIsIn" },
              value: ownSegmentId,
            },
          },
        ],
      },
      select: { id: true },
    });
    const next = await prisma.contactDirectory.create({
      data: { organizationId: ids.organization, name: "Next nested", matchingKey: "email" },
      select: { id: true },
    });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { contactDirectoryId: next.id } });

    const response = await target(surveyId, { filters: [] });

    expect(response.status).toBe(422);
    expect(
      await prisma.segment.findUniqueOrThrow({ where: { id: ownSegmentId }, select: { directoryId: true } })
    ).toEqual({ directoryId: leftDirectoryId });
    await prisma.segment.delete({ where: { id: nestedBy.id } });
  });

  test("refuses with a lasting 422 when the new directory already holds a segment titled for the survey", async () => {
    const { workspaceId, leftDirectoryId, surveyId, ownSegmentId } = await surveyLeftBehind("Taken");
    const next = await prisma.contactDirectory.create({
      data: { organizationId: ids.organization, name: "Next taken", matchingKey: "email" },
      select: { id: true },
    });
    const other = await prisma.workspace.create({
      data: { name: "Other on next", organizationId: ids.organization, contactDirectoryId: next.id },
      select: { id: true },
    });
    // A stale private segment keyed by the survey's id, already in the directory the survey moves to.
    await prisma.segment.create({
      data: { title: surveyId, isPrivate: true, filters: [], workspaceId: other.id, directoryId: next.id },
    });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { contactDirectoryId: next.id } });

    const response = await target(surveyId, { filters: [] });

    expect(response.status).toBe(422);
    expect(JSON.stringify(await response.json())).toContain(OWN_SEGMENT_TAKEN_IN_DIRECTORY_MESSAGE);
    expect(
      await prisma.segment.findUniqueOrThrow({ where: { id: ownSegmentId }, select: { directoryId: true } })
    ).toEqual({ directoryId: leftDirectoryId });
  });
});
