import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  context,
  create,
  dataOf,
  keyAuth,
  layout,
  patch,
  problemOf,
  seed,
  uniqueEmail,
} from "@/app/api/v3/contacts/lib/__fixtures__/contact-operations-integration";
import { deleteV3Contact, getV3Contact } from "@/app/api/v3/contacts/lib/contact-operations";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { outcomeOf } from "@/integration/dashboards-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";

/** Updating and deleting a contact through the v3 operations (ENG-7746). */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("updating a contact", () => {
  const seedContact = async (attributes: Record<string, string | number> = {}) =>
    dataOf(await create(keyAuth("writeA"), layout.directoryD, { email: uniqueEmail(), ...attributes }));

  test("merges: sent keys are set, null removes, others stay, and updatedAt moves", async () => {
    const before = await seedContact({ firstName: "Ada", plan: "free" });

    const response = await patch(keyAuth("writeA"), layout.directoryD, before.id, {
      attributes: { plan: "pro", firstName: null, seats: 5 },
    });

    expect(response.status).toBe(200);
    const after = await dataOf(response);
    expect(after.email).toBe(before.email);
    expect(after.firstName).toBeNull();
    expect(after.attributes.map(({ key, value }) => [key, value])).toEqual([
      ["email", before.email],
      ["plan", "pro"],
      ["seats", "5"],
    ]);
    expect(new Date(after.updatedAt).getTime()).toBeGreaterThan(new Date(before.updatedAt).getTime());
  });

  test.each(["userId", "email"] as const)(
    "keeps a legacy %s intact and rejects a change past the cap",
    async (key) => {
      const contact = await seedContact({ userId: `legacy-${key}`, plan: "free" });
      const row = () =>
        prisma.contactAttribute.findFirstOrThrow({ where: { contactId: contact.id, attributeKey: { key } } });
      const value = "x".repeat(501);
      const original = await prisma.contactAttribute.update({
        where: { id: (await row()).id },
        data: { value },
      });

      const updated = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
        attributes: { [key]: value, plan: "paid" },
      });
      expect(updated.status).toBe(200);
      expect((await dataOf(updated)).attributes).toContainEqual(
        expect.objectContaining({ key: "plan", value: "paid" })
      );
      expect(await row()).toEqual(original);

      const changed = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
        attributes: { [key]: value + "y", plan: "other" },
      });
      expect(changed.status).toBe(400);
      expect((await problemOf(changed)).invalid_params).toMatchObject([
        { name: `attributes.${key}`, reason: `${key} must be at most 500 characters` },
      ]);
      expect(await row()).toEqual(original);
      expect(
        await prisma.contactAttribute.findFirstOrThrow({
          where: { contactId: contact.id, attributeKey: { key: "plan" } },
        })
      ).toMatchObject({ value: "paid" });
    }
  );

  test("keeps a restated legacy custom value intact and caps a changed value", async () => {
    const contact = await seedContact({ plan: "free" });
    const plan = () =>
      prisma.contactAttribute.findFirstOrThrow({
        where: { contactId: contact.id, attributeKey: { key: "plan" } },
      });
    const value = "x".repeat(501);
    const original = await prisma.contactAttribute.update({
      where: { id: (await plan()).id },
      data: { value },
    });

    const updated = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
      attributes: { plan: value, seats: 5 },
    });
    expect(updated.status).toBe(200);
    expect((await dataOf(updated)).attributes).toContainEqual(
      expect.objectContaining({ key: "seats", value: "5" })
    );
    expect(await plan()).toEqual(original);

    const changed = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
      attributes: { plan: "y".repeat(501) },
    });
    expect(changed.status).toBe(200);
    expect((await plan()).value).toBe("y".repeat(500));
  });

  test("stores each value in its key's columns, keeping the id and createdAt of a row it changes", async () => {
    const contact = await seedContact({ plan: "free" });
    const rowOf = (key: string) =>
      prisma.contactAttribute.findFirstOrThrow({
        where: { contactId: contact.id, attributeKey: { key } },
        select: { id: true, createdAt: true, updatedAt: true, value: true, valueNumber: true },
      });
    const planBefore = await rowOf("plan");

    const response = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
      attributes: { plan: "pro", seats: 7 },
    });

    expect(response.status).toBe(200);
    const planAfter = await rowOf("plan");
    expect(planAfter).toMatchObject({ id: planBefore.id, createdAt: planBefore.createdAt, value: "pro" });
    expect(planAfter.updatedAt.getTime()).toBeGreaterThan(planBefore.updatedAt.getTime());
    expect(await rowOf("seats")).toMatchObject({ value: "7", valueNumber: 7 });
  });

  test("removing or emptying the matching key's value answers 422 and changes nothing", async () => {
    const contact = await seedContact();

    for (const email of [null, ""]) {
      const response = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
        attributes: { email },
      });
      expect(response.status).toBe(422);
    }
    expect(
      (
        await getV3Contact({
          contactDirectoryId: layout.directoryD,
          contactId: contact.id,
          ...context(keyAuth("readA")),
        }).then(dataOf)
      ).email
    ).toBe(contact.email);
  });

  test("another contact's email answers 409 naming it; its own email is not a conflict", async () => {
    const holder = await seedContact();
    const contact = await seedContact();

    const taken = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
      attributes: { email: holder.email! },
    });
    expect(taken.status).toBe(409);
    expect(await problemOf(taken)).toMatchObject({
      code: "contact_attribute_value_taken",
      details: { attribute: "email" },
    });

    const own = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
      attributes: { email: contact.email! },
    });
    expect(own.status).toBe(200);
  });

  test("a stale expectedUpdatedAt answers 409 with both timestamps; the current one goes through", async () => {
    const contact = await seedContact();
    const moved = await dataOf(
      await patch(keyAuth("writeA"), layout.directoryD, contact.id, { attributes: { plan: "a" } })
    );

    const stale = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
      attributes: { plan: "b" },
      expectedUpdatedAt: contact.updatedAt,
    });
    expect(stale.status).toBe(409);
    expect(await problemOf(stale)).toMatchObject({
      code: "conflict",
      details: { expectedUpdatedAt: contact.updatedAt, currentUpdatedAt: moved.updatedAt },
    });

    const current = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
      attributes: { plan: "b" },
      expectedUpdatedAt: moved.updatedAt,
    });
    expect(current.status).toBe(200);
  });

  test("an unknown key answers 422", async () => {
    const contact = await seedContact();
    const response = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
      attributes: { favouriteColour: "blue" },
    });
    expect(response.status).toBe(422);
  });

  test("is audited with the contact before and after", async () => {
    const contact = await seedContact({ plan: "free" });
    const auditLog = {} as TV3AuditLog;

    await patch(keyAuth("writeA"), layout.directoryD, contact.id, { attributes: { plan: "pro" } }, auditLog);

    expect(auditLog).toMatchObject({
      targetId: contact.id,
      oldObject: expect.objectContaining({
        attributes: expect.arrayContaining([expect.objectContaining({ key: "plan", value: "free" })]),
      }),
      newObject: expect.objectContaining({
        attributes: expect.arrayContaining([expect.objectContaining({ key: "plan", value: "pro" })]),
      }),
    });
  });
});

describe("deleting a contact", () => {
  test("in a directory only one workspace uses: 204, audited, gone", async () => {
    const { id } = await dataOf(await create(keyAuth("writeC"), layout.directoryF, { email: uniqueEmail() }));
    const auditLog = {} as TV3AuditLog;

    const response = await deleteV3Contact({
      contactDirectoryId: layout.directoryF,
      contactId: id,
      ...context(keyAuth("writeC"), auditLog),
    });

    expect(response.status).toBe(204);
    expect(auditLog).toMatchObject({ targetId: id, oldObject: expect.objectContaining({ id }) });
    expect(await prisma.contact.findUnique({ where: { id } })).toBeNull();
  });

  test("is audited with the contact as the delete found it under its lock", async () => {
    const { id } = await dataOf(
      await create(keyAuth("writeC"), layout.directoryF, { email: uniqueEmail(), seats: 1 })
    );
    const auditLog = {} as TV3AuditLog;
    let deletion: Promise<Response> | undefined;

    // A write holding the contact changes it; the delete, started meanwhile, must audit what it removed.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Contact" WHERE "id" = ${id} FOR UPDATE`;
        await tx.contactAttribute.updateMany({
          where: { contactId: id, attributeKey: { key: "seats" } },
          data: { value: "2", valueNumber: 2 },
        });
        deletion = deleteV3Contact({
          contactDirectoryId: layout.directoryF,
          contactId: id,
          ...context(keyAuth("writeC"), auditLog),
        });
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    expect((await deletion)?.status).toBe(204);
    expect(auditLog.oldObject).toMatchObject({
      attributes: expect.arrayContaining([expect.objectContaining({ key: "seats", value: "2" })]),
    });
  });

  test("in a directory another workspace uses: 409 contact_in_shared_directory, kept", async () => {
    const { id } = await dataOf(await create(keyAuth("writeA"), layout.directoryD, { email: uniqueEmail() }));

    const response = await deleteV3Contact({
      contactDirectoryId: layout.directoryD,
      contactId: id,
      ...context(keyAuth("writeA")),
    });

    expect(await outcomeOf(response)).toEqual({ status: 409, code: "contact_in_shared_directory" });
    expect(await prisma.contact.findUnique({ where: { id } })).not.toBeNull();
  });
});
