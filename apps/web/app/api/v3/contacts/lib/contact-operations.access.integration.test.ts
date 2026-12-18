import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  context,
  create,
  dataOf,
  keyAuth,
  layout,
  patch,
  seed,
  uniqueEmail,
} from "@/app/api/v3/contacts/lib/__fixtures__/contact-operations-integration";
import { deleteV3Contact, getV3Contact } from "@/app/api/v3/contacts/lib/contact-operations";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";

/** Who may read and write a contact directory's contacts through the v3 operations (ENG-7746). */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("who writes a contact directory's contacts", () => {
  test.each([
    ["an API key with write on A", "writeA"],
    ["an API key with write on B only, the directory's other workspace", "writeB"],
  ] as const)("%s creates, reads and updates a contact", async (_label, key) => {
    const created = await create(keyAuth(key), layout.directoryD, { email: uniqueEmail() });
    expect(created.status).toBe(201);
    const { id } = await dataOf(created);

    expect(
      (await getV3Contact({ contactDirectoryId: layout.directoryD, contactId: id, ...context(keyAuth(key)) }))
        .status
    ).toBe(200);
    expect((await patch(keyAuth(key), layout.directoryD, id, { attributes: { plan: "pro" } })).status).toBe(
      200
    );
  });

  test("an Owner session writes", async () => {
    const created = await create(sessionOf(layout.owner), layout.directoryD, { email: uniqueEmail() });
    expect(created.status).toBe(201);
  });

  test("a read-only API key reads a contact but every write answers 403", async () => {
    const { id } = await dataOf(await create(keyAuth("writeA"), layout.directoryD, { email: uniqueEmail() }));
    const reader = keyAuth("readA");

    expect(
      (await getV3Contact({ contactDirectoryId: layout.directoryD, contactId: id, ...context(reader) }))
        .status
    ).toBe(200);
    expect(await outcomeOf(await create(reader, layout.directoryD, { email: uniqueEmail() }))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(
      await outcomeOf(await patch(reader, layout.directoryD, id, { attributes: { plan: "x" } }))
    ).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(
      await outcomeOf(
        await deleteV3Contact({ contactDirectoryId: layout.directoryD, contactId: id, ...context(reader) })
      )
    ).toEqual({ status: 403, code: "forbidden" });
  });

  test.each([
    ["an API key on another directory's workspace", "writeC"],
    ["an API key of another organization", "foreign"],
  ] as const)("%s gets 403 on every operation", async (_label, key) => {
    const { id } = await dataOf(await create(keyAuth("writeA"), layout.directoryD, { email: uniqueEmail() }));
    const auth = keyAuth(key);
    const address = { contactDirectoryId: layout.directoryD, contactId: id };

    const outcomes = await Promise.all([
      create(auth, layout.directoryD, { email: uniqueEmail() }).then(outcomeOf),
      getV3Contact({ ...address, ...context(auth) }).then(outcomeOf),
      patch(auth, layout.directoryD, id, { attributes: { plan: "x" } }).then(outcomeOf),
      deleteV3Contact({ ...address, ...context(auth) }).then(outcomeOf),
    ]);
    expect(outcomes).toEqual(Array.from({ length: 4 }, () => ({ status: 403, code: "forbidden" })));
  });

  test("a contact of another directory answers 403 through a directory the caller reaches", async () => {
    const { id } = await dataOf(await create(keyAuth("writeC"), layout.directoryF, { email: uniqueEmail() }));
    const auth = keyAuth("writeA");
    const address = { contactDirectoryId: layout.directoryD, contactId: id };

    expect((await getV3Contact({ ...address, ...context(auth) })).status).toBe(403);
    expect((await patch(auth, layout.directoryD, id, { attributes: { plan: "x" } })).status).toBe(403);
    expect((await deleteV3Contact({ ...address, ...context(auth) })).status).toBe(403);
    expect(await prisma.contact.findUnique({ where: { id } })).not.toBeNull();
  });

  test("an unknown contact answers 403", async () => {
    const response = await getV3Contact({
      contactDirectoryId: layout.directoryD,
      contactId: "clunknown0000000000000000",
      ...context(keyAuth("writeA")),
    });
    expect(response.status).toBe(403);
  });

  test("without Contacts on the plan, a writer gets 403 and nothing is written", async () => {
    entitlement.contacts = false;
    const email = uniqueEmail();
    const response = await create(keyAuth("writeA"), layout.directoryD, { email });

    expect(response.status).toBe(403);
    expect(
      await prisma.contactAttribute.count({ where: { value: email, attributeKey: { key: "email" } } })
    ).toBe(0);
  });
});
