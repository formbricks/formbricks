import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { createApiKey, getApiKeysWithEnvironmentPermissions } from "./api-key";

beforeEach(async () => {
  await resetDb();
});

test("ordinary API-key creation writes only its declared permission fields", async () => {
  const organization = await prisma.organization.create({ data: { name: "Declared key fields" } });
  const user = await prisma.user.create({ data: { name: "Issuer", email: "issuer@credential.test" } });
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id, name: "Private" },
  });
  const input = {
    label: "Ordinary key",
    organizationAccess: { accessControl: { read: false, write: false } },
    apiKeyWorkspaces: { create: { workspaceId: workspace.id, permission: "manage" } },
  };
  const key = await createApiKey(organization.id, user.id, input);
  const keys = await getApiKeysWithEnvironmentPermissions(organization.id);
  expect(keys.find(({ id }) => id === key.id)).toMatchObject({ apiKeyWorkspaces: [] });
});
