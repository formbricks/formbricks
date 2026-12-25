import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { createApiKey, getApiKeysWithEnvironmentPermissions } from "./api-key";

/** ENG-7393: who created each key, as the settings list reads it, against the real schema. */

const ORGANIZATION_ACCESS = { accessControl: { read: false, write: false } };

beforeEach(async () => {
  await resetDb();
});

const createOrganization = (name: string) => prisma.organization.create({ data: { name } });

const createUser = (name: string) =>
  prisma.user.create({ data: { name, email: `${name.toLowerCase()}@key-list.test` } });

const listedCreator = async (organizationId: string, apiKeyId: string) => {
  const keys = await getApiKeysWithEnvironmentPermissions(organizationId);
  return keys.find(({ id }) => id === apiKeyId)?.creator;
};

test("a creator who is still a member is listed with their membership", async () => {
  const organization = await createOrganization("Keeps its admin");
  const creator = await createUser("Ada");
  await prisma.membership.create({
    data: { organizationId: organization.id, userId: creator.id, role: "owner", accepted: true },
  });
  const key = await createApiKey(organization.id, creator.id, {
    label: "Sync",
    organizationAccess: ORGANIZATION_ACCESS,
  });

  expect(await listedCreator(organization.id, key.id)).toEqual({
    name: "Ada",
    memberships: [{ userId: creator.id }],
  });
});

test("a creator's membership of another organization does not count as membership of this one", async () => {
  const organization = await createOrganization("Lost its admin");
  const elsewhere = await createOrganization("Where the admin went");
  const creator = await createUser("Grace");
  await prisma.membership.create({
    data: { organizationId: elsewhere.id, userId: creator.id, role: "owner", accepted: true },
  });
  const key = await createApiKey(organization.id, creator.id, {
    label: "Export",
    organizationAccess: ORGANIZATION_ACCESS,
  });

  expect(await listedCreator(organization.id, key.id)).toEqual({ name: "Grace", memberships: [] });
});

test("deleting the creator's account keeps the key and clears its creator", async () => {
  const organization = await createOrganization("Outlives its admin");
  const creator = await createUser("Linus");
  const key = await createApiKey(organization.id, creator.id, {
    label: "Pipeline",
    organizationAccess: ORGANIZATION_ACCESS,
  });

  await prisma.user.delete({ where: { id: creator.id } });

  const keys = await getApiKeysWithEnvironmentPermissions(organization.id);
  expect(keys.map(({ id, creator: listed }) => ({ id, creator: listed }))).toEqual([
    { id: key.id, creator: null },
  ]);
});
