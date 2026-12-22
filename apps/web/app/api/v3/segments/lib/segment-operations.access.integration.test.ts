import { createId } from "@paralleldrive/cuid2";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  attributeFilter,
  create,
  dataOf,
  get,
  insertSegment,
  keyAuth,
  layout,
  patch,
  remove,
  seed,
  uniqueTitle,
} from "@/app/api/v3/segments/lib/__fixtures__/segment-operations-integration";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";

/**
 * Who reads and writes a directory's segments through the v3 single-segment operations (ENG-7746, ADR 0096), against real PostgreSQL and SpiceDB.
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

describe("who reads and writes a directory's segments", () => {
  test.each([
    ["an API key with write on A", "writeA"],
    ["an API key with write on B only, the directory's other workspace", "writeB"],
  ] as const)("%s creates, reads, updates and deletes a shared segment", async (_label, key) => {
    const auth = keyAuth(key);
    const created = await create(auth, layout.directoryD, {
      title: uniqueTitle(),
      filters: [attributeFilter("plan", "pro")],
    });
    expect(created.status).toBe(201);
    const { id } = await dataOf(created);

    expect((await get(auth, layout.directoryD, id)).status).toBe(200);
    expect((await patch(auth, layout.directoryD, id, { description: "Pro users" })).status).toBe(200);
    expect((await remove(auth, layout.directoryD, id)).status).toBe(204);
    expect(await prisma.segment.findUnique({ where: { id } })).toBeNull();
  });

  test("a writer in B edits a segment made in A (decision 24)", async () => {
    const { id } = await dataOf(
      await create(keyAuth("writeA"), layout.directoryD, {
        title: uniqueTitle(),
        filters: [attributeFilter("plan", "pro")],
      })
    );

    const response = await patch(keyAuth("writeB"), layout.directoryD, id, { title: uniqueTitle() });

    expect(response.status).toBe(200);
  });

  test("an Owner session creates", async () => {
    const response = await create(sessionOf(layout.owner), layout.directoryD, {
      title: uniqueTitle(),
      filters: [attributeFilter("plan", "pro")],
    });
    expect(response.status).toBe(201);
  });

  test("a read-only API key reads a segment but every write answers 403", async () => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")]);
    const reader = keyAuth("readA");

    expect((await get(reader, layout.directoryD, id)).status).toBe(200);
    const outcomes = await Promise.all([
      create(reader, layout.directoryD, {
        title: uniqueTitle(),
        filters: [attributeFilter("plan", "x")],
      }).then(outcomeOf),
      patch(reader, layout.directoryD, id, { title: uniqueTitle() }).then(outcomeOf),
      remove(reader, layout.directoryD, id).then(outcomeOf),
    ]);
    expect(outcomes).toEqual(Array.from({ length: 3 }, () => ({ status: 403, code: "forbidden" })));
  });

  test.each([
    ["an API key on another directory's workspace", "writeC"],
    ["an API key of another organization", "foreign"],
  ] as const)("%s gets 403 on every operation", async (_label, key) => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")]);
    const auth = keyAuth(key);

    const outcomes = await Promise.all([
      create(auth, layout.directoryD, { title: uniqueTitle(), filters: [attributeFilter("plan", "x")] }).then(
        outcomeOf
      ),
      get(auth, layout.directoryD, id).then(outcomeOf),
      patch(auth, layout.directoryD, id, { title: uniqueTitle() }).then(outcomeOf),
      remove(auth, layout.directoryD, id).then(outcomeOf),
    ]);
    expect(outcomes).toEqual(Array.from({ length: 4 }, () => ({ status: 403, code: "forbidden" })));
    expect(await prisma.segment.findUnique({ where: { id } })).not.toBeNull();
  });

  test("a segment of another directory answers 403 through a directory the caller reaches", async () => {
    const id = await insertSegment(layout.directoryF, layout.workspaceC, [attributeFilter("plan", "pro")]);
    const auth = keyAuth("writeA");

    expect((await get(auth, layout.directoryD, id)).status).toBe(403);
    expect((await patch(auth, layout.directoryD, id, { title: uniqueTitle() })).status).toBe(403);
    expect((await remove(auth, layout.directoryD, id)).status).toBe(403);
    expect(await prisma.segment.findUnique({ where: { id } })).not.toBeNull();
  });

  test("a survey's own private segment answers 403 on every single-segment operation", async () => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")], {
      isPrivate: true,
      title: layout.surveyA,
    });
    const auth = keyAuth("writeA");

    expect((await get(auth, layout.directoryD, id)).status).toBe(403);
    expect((await patch(auth, layout.directoryD, id, { description: "x" })).status).toBe(403);
    expect((await remove(auth, layout.directoryD, id)).status).toBe(403);
    expect(await prisma.segment.findUnique({ where: { id } })).not.toBeNull();
  });

  test("an unknown segment answers 403", async () => {
    expect((await get(keyAuth("writeA"), layout.directoryD, createId())).status).toBe(403);
  });

  test("without the advanced-targeting licence, reads and writes answer 403 and nothing is written", async () => {
    const id = await insertSegment(layout.directoryD, layout.workspaceA, [attributeFilter("plan", "pro")]);
    entitlement.contacts = false;
    const title = uniqueTitle();
    const auth = keyAuth("writeA");

    const outcomes = await Promise.all([
      create(auth, layout.directoryD, { title, filters: [attributeFilter("plan", "pro")] }).then(outcomeOf),
      get(auth, layout.directoryD, id).then(outcomeOf),
      patch(auth, layout.directoryD, id, { title: uniqueTitle() }).then(outcomeOf),
      remove(auth, layout.directoryD, id).then(outcomeOf),
    ]);
    expect(outcomes.map(({ status }) => status)).toEqual([403, 403, 403, 403]);
    expect(await prisma.segment.count({ where: { title } })).toBe(0);
    expect(await prisma.segment.findUnique({ where: { id } })).not.toBeNull();
  });
});
