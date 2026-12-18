import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  create,
  dataOf,
  keyAuth,
  layout,
  problemOf,
  seed,
  uniqueEmail,
} from "@/app/api/v3/contacts/lib/__fixtures__/contact-operations-integration";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { createDirectoryContact } from "@/modules/ee/contacts/lib/directory-contact-writes";

/** Creating a contact through the v3 operations (ENG-7746), and the v2 create's lenient typing. */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("creating a contact", () => {
  test("stores typed columns and answers the contact with a Location", async () => {
    const email = uniqueEmail();
    const response = await create(keyAuth("writeA"), layout.directoryD, {
      email,
      firstName: "Ada",
      seats: 3,
    });

    expect(response.status).toBe(201);
    const contact = await dataOf(response);
    expect(response.headers.get("Location")).toBe(
      `/api/v3/contact-directories/${layout.directoryD}/contacts/${contact.id}`
    );
    expect(contact).toMatchObject({ email, firstName: "Ada", userId: null });
    const seats = await prisma.contactAttribute.findFirst({
      where: { contactId: contact.id, attributeKey: { key: "seats" } },
      select: { value: true, valueNumber: true },
    });
    expect(seats).toEqual({ value: "3", valueNumber: 3 });
    const row = await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } });
    expect(row).toMatchObject({ directoryId: layout.directoryD, workspaceId: layout.workspaceA });
  });

  test("without the matching key's value answers 422 at that attribute", async () => {
    const response = await create(keyAuth("writeA"), layout.directoryD, { firstName: "Nobody" });

    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "attributes.email", code: "missing_required_field" }),
    ]);
  });

  test("a userId directory requires userId, not email", async () => {
    const missing = await create(keyAuth("writeG"), layout.directoryU, { email: uniqueEmail() });
    expect(missing.status).toBe(422);
    expect((await problemOf(missing)).invalid_params?.[0]?.name).toBe("attributes.userId");

    const created = await create(keyAuth("writeG"), layout.directoryU, { userId: "user-1" });
    expect(created.status).toBe(201);
    expect((await dataOf(created)).userId).toBe("user-1");
  });

  test("an invalid email answers 422", async () => {
    const response = await create(keyAuth("writeA"), layout.directoryD, { email: "not-an-email" });
    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params?.[0]?.name).toBe("attributes.email");
  });

  test("an unknown key answers 422 and creates neither the key nor the contact", async () => {
    const email = uniqueEmail();
    const response = await create(keyAuth("writeA"), layout.directoryD, { email, favouriteColour: "blue" });

    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "attributes.favouriteColour", code: "invalid_reference" }),
    ]);
    expect(await prisma.contactAttributeKey.count({ where: { key: "favouriteColour" } })).toBe(0);
    expect(await prisma.contactAttribute.count({ where: { value: email } })).toBe(0);
  });

  test("a value of the wrong type answers 422", async () => {
    const response = await create(keyAuth("writeA"), layout.directoryD, {
      email: uniqueEmail(),
      seats: "many",
    });
    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params?.[0]?.name).toBe("attributes.seats");
  });

  test.each([
    ["email", () => ({ email: "taken@example.com" }), () => ({ email: "taken@example.com" })],
    [
      "userId",
      () => ({ email: "first-holder@example.com", userId: "taken-user" }),
      () => ({ email: "second-holder@example.com", userId: "taken-user" }),
    ],
  ] as const)("a %s another contact holds answers 409 naming it", async (attribute, first, second) => {
    expect((await create(keyAuth("writeA"), layout.directoryD, first())).status).toBe(201);

    const response = await create(keyAuth("writeB"), layout.directoryD, second());

    expect(response.status).toBe(409);
    expect(await problemOf(response)).toMatchObject({
      code: "contact_attribute_value_taken",
      details: { attribute },
    });
  });

  test("the same email in another directory is not a conflict", async () => {
    const email = uniqueEmail();
    expect((await create(keyAuth("writeA"), layout.directoryD, { email })).status).toBe(201);
    expect((await create(keyAuth("writeC"), layout.directoryF, { email })).status).toBe(201);
  });

  test("two concurrent creates with the same email: one is created, the other answers 409", async () => {
    const email = uniqueEmail();
    const outcomes = await Promise.all([
      create(keyAuth("writeA"), layout.directoryD, { email }),
      create(keyAuth("writeB"), layout.directoryD, { email }),
    ]);

    expect(outcomes.map(({ status }) => status).sort((a, b) => a - b)).toEqual([201, 409]);
    expect(
      await prisma.contactAttribute.count({
        where: { value: email, attributeKey: { key: "email", directoryId: layout.directoryD } },
      })
    ).toBe(1);
  });

  test("is audited with the contact as stored", async () => {
    const auditLog = {} as TV3AuditLog;
    const email = uniqueEmail();
    const response = await create(keyAuth("writeA"), layout.directoryD, { email }, auditLog);
    const contact = await dataOf(response);

    expect(auditLog).toMatchObject({ targetId: contact.id, newObject: expect.objectContaining({ email }) });
    expect(auditLog.organizationId).toBeTruthy();
  });
});

describe("the v2 create's lenient typing (shared write, mode lenient)", () => {
  test("coerces a numeric string onto a number key's typed column", async () => {
    const result = await createDirectoryContact({
      directory: { id: layout.directoryF, matchingKey: "email" },
      workspaceId: layout.workspaceC,
      attributes: { email: uniqueEmail(), seats: "42" },
      mode: "lenient",
      read: (_tx, contactId) => Promise.resolve(contactId),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const seats = await prisma.contactAttribute.findFirst({
      where: { contactId: result.data, attributeKey: { key: "seats" } },
      select: { value: true, valueNumber: true },
    });
    expect(seats).toEqual({ value: "42", valueNumber: 42 });
  });
});
