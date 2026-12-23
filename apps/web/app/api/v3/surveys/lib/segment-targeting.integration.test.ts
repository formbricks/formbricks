import {
  createSurveyOnOwnSegment,
  entitlement,
  ids,
  instance,
  invalidParamsOf,
  planIsPro,
  segmentIdOf,
  target,
  writeKeyOnA,
} from "./__mocks__/segment-targeting-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { getV3Survey } from "./operations";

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
