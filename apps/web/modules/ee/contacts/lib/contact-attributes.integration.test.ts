import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import { getDistinctAttributeValues } from "@/modules/ee/contacts/lib/contact-attributes";

/**
 * ENG-7983: the segment editor's value autocomplete reads the distinct values of one attribute key with
 * one `SELECT DISTINCT … ORDER BY value LIMIT n` query. Only a real database shows which rows the
 * directory filter, the empty-value filter, the de-duplication and the limit leave.
 */

beforeEach(async () => {
  await resetDb();
});

const seedKeyWithValues = async (
  organizationId: string,
  name: string,
  values: string[]
): Promise<{ attributeKeyId: string; directoryId: string }> => {
  const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(organizationId, name);
  const key = await prisma.contactAttributeKey.create({
    data: { key: "plan", name: "Plan", type: "custom", directoryId },
    select: { id: true },
  });
  for (const value of values) {
    await prisma.contact.create({
      data: { workspaceId, directoryId, attributes: { create: [{ attributeKeyId: key.id, value }] } },
    });
  }
  return { attributeKeyId: key.id, directoryId };
};

describe("getDistinctAttributeValues (ENG-7983)", () => {
  test("returns each non-empty value once, in value order, up to the limit", async () => {
    const organization = await prisma.organization.create({ data: { name: "Autocomplete org" } });
    const { attributeKeyId, directoryId } = await seedKeyWithValues(organization.id, "Own", [
      "pro",
      "free",
      "",
      "enterprise",
      "pro",
      "free",
      "team",
    ]);

    await expect(getDistinctAttributeValues(attributeKeyId, directoryId, 10)).resolves.toEqual([
      "enterprise",
      "free",
      "pro",
      "team",
    ]);
    await expect(getDistinctAttributeValues(attributeKeyId, directoryId, 2)).resolves.toEqual([
      "enterprise",
      "free",
    ]);
  });

  test("returns nothing for a key of another directory", async () => {
    const organization = await prisma.organization.create({ data: { name: "Autocomplete org" } });
    const own = await seedKeyWithValues(organization.id, "Own", ["free"]);
    const other = await seedKeyWithValues(organization.id, "Other", ["secret-plan"]);

    await expect(getDistinctAttributeValues(other.attributeKeyId, own.directoryId)).resolves.toEqual([]);
    await expect(getDistinctAttributeValues(other.attributeKeyId, other.directoryId)).resolves.toEqual([
      "secret-plan",
    ]);
  });
});
