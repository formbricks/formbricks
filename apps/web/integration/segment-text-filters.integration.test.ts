import { createId } from "@paralleldrive/cuid2";
import { assert, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TBaseFilters } from "@formbricks/types/segment";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import { segmentFilterToPrismaQuery } from "@/modules/ee/contacts/segments/lib/filter/prisma-query";

test.each([
  ["equals", "a_b%", "A_B%", "axbanything"],
  ["equals", "a_b%", "A_B%", "a_bextra"],
  ["equals", "first_last@example.com", "First_Last@example.com", "firstXlast@example.com"],
  ["equals", "a\\b", "A\\B", "ab"],
  ["notEquals", "a_b%", "axbanything", "A_B%"],
  ["notEquals", "a\\b", "ab", "A\\B"],
  ["contains", "a_b%", "preA_B%post", "preaxbanything"],
  ["doesNotContain", "a_b%", "preaxbanything", "preA_B%post"],
  ["startsWith", "a_b%", "A_B%post", "axbanything"],
  ["endsWith", "a_b%", "preA_B%", "preaxbanything"],
] as const)("%s treats %s literally, matching only %s over %s", async (operator, value, match, other) => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Segment filters" } });
  const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(organization.id);
  const key = await prisma.contactAttributeKey.create({ data: { key: "code", workspaceId, directoryId } });
  const contactWith = (code: string) =>
    prisma.contact.create({
      data: { workspaceId, directoryId, attributes: { create: { attributeKeyId: key.id, value: code } } },
      select: { id: true },
    });
  const expected = await contactWith(match);
  await contactWith(other);

  const filters: TBaseFilters = [
    {
      id: createId(),
      connector: null,
      resource: {
        id: createId(),
        root: { type: "attribute", contactAttributeKey: key.key },
        qualifier: { operator },
        value,
      },
    },
  ];
  const query = await segmentFilterToPrismaQuery(createId(), filters, directoryId, workspaceId);
  assert.isTrue(query.ok);
  const members = await prisma.contact.findMany({ where: query.data.whereClause, select: { id: true } });
  expect(members).toEqual([expected]);
});
