import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import {
  attributeFilter,
  create,
  dataOf,
  insertSegment,
  interactionFilter,
  keyAuth,
  layout,
  nestedFilter,
  problemOf,
  seed,
  uniqueTitle,
} from "@/app/api/v3/segments/lib/__fixtures__/segment-operations-integration";
import { outcomeOf } from "@/integration/dashboards-fixture";

/**
 * Creating a segment through the v3 single-segment operations (ENG-7746, ADR 0096), against real PostgreSQL and SpiceDB.
 * Seeding and helpers: `__fixtures__/segment-operations-integration.ts`.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("creating a segment", () => {
  test("stores a shared segment of the directory and answers it with a Location, audited", async () => {
    const auditLog = {} as TV3AuditLog;
    const title = uniqueTitle();
    const response = await create(
      keyAuth("writeB"),
      layout.directoryD,
      { title, description: "Pro plan", filters: [attributeFilter("plan", "pro")] },
      auditLog
    );

    expect(response.status).toBe(201);
    const segment = await dataOf(response);
    expect(response.headers.get("Location")).toBe(
      `/api/v3/contact-directories/${layout.directoryD}/segments/${segment.id}`
    );
    expect(segment).toMatchObject({ title, description: "Pro plan" });
    expect(await prisma.segment.findUniqueOrThrow({ where: { id: segment.id } })).toMatchObject({
      directoryId: layout.directoryD,
      workspaceId: layout.workspaceB,
      isPrivate: false,
    });
    expect(auditLog).toMatchObject({
      organizationId: layout.organizationId,
      targetId: segment.id,
      newObject: expect.objectContaining({ id: segment.id, title }),
    });
  });

  test("a title another segment of the directory holds is a 409 segment_title_taken, even from the other workspace", async () => {
    const title = uniqueTitle();
    await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")], { title });

    const response = await create(keyAuth("writeB"), layout.directoryD, {
      title,
      filters: [attributeFilter("plan", "pro")],
    });

    expect(await outcomeOf(response)).toEqual({ status: 409, code: "segment_title_taken" });
    expect(await prisma.segment.count({ where: { title } })).toBe(1);
  });

  test("the same title in another directory is fine", async () => {
    const title = uniqueTitle();
    await insertSegment(layout.directoryF, layout.workspaceC, [attributeFilter("plan", "pro")], { title });

    expect(
      (
        await create(keyAuth("writeA"), layout.directoryD, {
          title,
          filters: [attributeFilter("plan", "pro")],
        })
      ).status
    ).toBe(201);
  });

  test("attribute keys and nested segments the directory doesn't have are 422 invalid_reference, each named", async () => {
    const otherDirectorySegment = await insertSegment(layout.directoryF, layout.workspaceC, [
      attributeFilter("plan", "pro"),
    ]);
    const privateSegment = await insertSegment(
      layout.directoryD,
      layout.workspaceB,
      [attributeFilter("plan", "pro")],
      { isPrivate: true, title: layout.surveyB }
    );
    const title = uniqueTitle();

    const response = await create(keyAuth("writeA"), layout.directoryD, {
      title,
      filters: [
        attributeFilter("missingKey", "x"),
        { ...nestedFilter(otherDirectorySegment), connector: "and" },
        { ...nestedFilter(privateSegment), connector: "and" },
      ],
    });

    expect(response.status).toBe(422);
    const problem = await problemOf(response);
    expect(problem.invalid_params).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "invalid_reference", identifier: "missingKey" }),
        expect.objectContaining({ code: "invalid_reference", identifier: otherDirectorySegment }),
        expect.objectContaining({ code: "invalid_reference", identifier: privateSegment }),
      ])
    );
    expect(problem.invalid_params?.every(({ name }) => name.startsWith("filters"))).toBe(true);
    expect(await prisma.segment.count({ where: { title } })).toBe(0);
  });

  test("an attribute key only another directory has is a 422 invalid_reference", async () => {
    // `plan` exists in both directories; this key exists only in F, so only the directory scope refuses it.
    const key = "onlyInDirectoryF";
    await prisma.contactAttributeKey.create({
      data: {
        key,
        name: key,
        dataType: "string",
        directoryId: layout.directoryF,
        workspaceId: layout.workspaceC,
      },
    });
    const title = uniqueTitle();

    const response = await create(keyAuth("writeA"), layout.directoryD, {
      title,
      filters: [attributeFilter(key, "x")],
    });

    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params).toEqual([
      expect.objectContaining({
        name: "filters.0.resource.root.contactAttributeKey",
        code: "invalid_reference",
        identifier: key,
      }),
    ]);
    expect(await prisma.segment.count({ where: { title } })).toBe(0);
  });

  test("a shared segment of the directory may be nested", async () => {
    const shared = await insertSegment(layout.directoryD, layout.workspaceB, [
      attributeFilter("plan", "pro"),
    ]);

    expect(
      (
        await create(keyAuth("writeA"), layout.directoryD, {
          title: uniqueTitle(),
          filters: [nestedFilter(shared)],
        })
      ).status
    ).toBe(201);
  });

  test("survey ids must be surveys of a writable linked workspace the caller sees", async () => {
    const auth = keyAuth("writeA");
    const outcomes = await Promise.all(
      [layout.surveyARestricted, layout.surveyB, layout.surveyC].map((surveyId) =>
        create(auth, layout.directoryD, {
          title: uniqueTitle(),
          filters: [interactionFilter([surveyId])],
        }).then((response) => response.status)
      )
    );

    expect(outcomes).toEqual([422, 422, 422]);
    expect(
      (
        await create(auth, layout.directoryD, {
          title: uniqueTitle(),
          filters: [interactionFilter([layout.surveyA])],
        })
      ).status
    ).toBe(201);
  });
});
