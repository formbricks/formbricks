import { createId } from "@paralleldrive/cuid2";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  create,
  dataOf,
  get,
  insertKey,
  keyAuth,
  layout,
  patch,
  remove,
  seed,
  uniqueKey,
} from "@/app/api/v3/contact-attribute-keys/lib/__fixtures__/key-operations-integration";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";

/** Who may read and write a contact directory's attribute keys through the v3 operations (ENG-7746). */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("who writes a contact directory's attribute keys", () => {
  test.each([
    ["an API key with write on A", "writeA"],
    ["an API key with write on B only, the directory's other workspace", "writeB"],
  ] as const)("%s creates, reads, updates and deletes a key", async (_label, name) => {
    const auth = keyAuth(name);
    const created = await create(auth, layout.directoryD, { key: uniqueKey(), name: "Plan" });
    expect(created.status).toBe(201);
    const { id } = await dataOf(created);
    expect(created.headers.get("Location")).toBe(
      `/api/v3/contact-directories/${layout.directoryD}/contact-attribute-keys/${id}`
    );

    expect((await get(auth, layout.directoryD, id)).status).toBe(200);
    expect((await patch(auth, layout.directoryD, id, { name: "Plan tier" })).status).toBe(200);
    expect((await remove(auth, layout.directoryD, id)).status).toBe(204);
    expect(await prisma.contactAttributeKey.findUnique({ where: { id } })).toBeNull();
  });

  test("an Owner session creates", async () => {
    const response = await create(sessionOf(layout.owner), layout.directoryD, { key: uniqueKey() });
    expect(response.status).toBe(201);
    expect((await dataOf(response)).dataType).toBe("string");
  });

  test("a read-only API key reads a key but every write answers 403", async () => {
    const key = await insertKey();
    const reader = keyAuth("readA");

    expect((await get(reader, layout.directoryD, key.id)).status).toBe(200);
    const outcomes = await Promise.all([
      create(reader, layout.directoryD, { key: uniqueKey() }).then(outcomeOf),
      patch(reader, layout.directoryD, key.id, { name: "x" }).then(outcomeOf),
      remove(reader, layout.directoryD, key.id).then(outcomeOf),
    ]);
    expect(outcomes).toEqual(Array.from({ length: 3 }, () => ({ status: 403, code: "forbidden" })));
  });

  test.each([
    ["an API key on another directory's workspace", "writeC"],
    ["an API key of another organization", "foreign"],
  ] as const)("%s gets 403 on every operation", async (_label, name) => {
    const key = await insertKey();
    const auth = keyAuth(name);

    const outcomes = await Promise.all([
      create(auth, layout.directoryD, { key: uniqueKey() }).then(outcomeOf),
      get(auth, layout.directoryD, key.id).then(outcomeOf),
      patch(auth, layout.directoryD, key.id, { name: "x" }).then(outcomeOf),
      remove(auth, layout.directoryD, key.id).then(outcomeOf),
    ]);
    expect(outcomes).toEqual(Array.from({ length: 4 }, () => ({ status: 403, code: "forbidden" })));
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: key.id } })).not.toBeNull();
  });

  test("a key of another directory answers 403 through a directory the caller reaches", async () => {
    const key = await insertKey(layout.directoryF, layout.workspaceC);
    const auth = keyAuth("writeA");

    const outcomes = await Promise.all([
      get(auth, layout.directoryD, key.id).then(outcomeOf),
      patch(auth, layout.directoryD, key.id, { name: "x" }).then(outcomeOf),
      remove(auth, layout.directoryD, key.id).then(outcomeOf),
    ]);
    expect(outcomes).toEqual(Array.from({ length: 3 }, () => ({ status: 403, code: "forbidden" })));
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: key.id } })).not.toBeNull();
  });

  test("an unknown key answers 403", async () => {
    expect(await outcomeOf(await get(keyAuth("writeA"), layout.directoryD, createId()))).toEqual({
      status: 403,
      code: "forbidden",
    });
  });

  test("without the Contacts licence every operation answers 403", async () => {
    const key = await insertKey();
    entitlement.contacts = false;
    const auth = keyAuth("writeA");

    const outcomes = await Promise.all([
      create(auth, layout.directoryD, { key: uniqueKey() }).then(outcomeOf),
      get(auth, layout.directoryD, key.id).then(outcomeOf),
      patch(auth, layout.directoryD, key.id, { name: "x" }).then(outcomeOf),
      remove(auth, layout.directoryD, key.id).then(outcomeOf),
    ]);
    expect(outcomes.map(({ status }) => status)).toEqual([403, 403, 403, 403]);
  });
});
