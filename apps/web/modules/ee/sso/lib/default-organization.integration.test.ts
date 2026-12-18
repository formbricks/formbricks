import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { BootstrapAdminMarker } from "@formbricks/database/prisma";
import { resetDb } from "@/integration/reset-db";
import { ensureDefaultOrganization } from "@/modules/ee/sso/lib/default-organization";

/**
 * ENG-7530, against real Postgres: whether a missing `DEFAULT_ORGANIZATION_ID` organization is re-created,
 * and who owns it, is decided by the users and organizations already in the database, which a mock
 * cannot stand in for.
 */
// Hoisted with the mock below, which reads it.
const DEFAULT_ORGANIZATION_ID = vi.hoisted(() => "clq5yv3wl0000a8t1ghzk2e7d");

vi.mock("@/lib/constants", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    DEFAULT_ORGANIZATION_ID,
    DEFAULT_ORGANIZATION_ROLE: undefined,
    IS_FORMBRICKS_CLOUD: false,
  };
});
// Single-organization instance: the case the first-organization rule (ENG-7313) protects.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getIsMultiOrgEnabled: vi.fn().mockResolvedValue(false) };
});

const createUser = (id: string, isBootstrapAdmin?: BootstrapAdminMarker) =>
  prisma.user.create({ data: { id, name: id, email: `${id}@example.com`, isBootstrapAdmin } });

beforeEach(async () => {
  await resetDb();
});

describe("ensureDefaultOrganization (real Postgres, ENG-7530)", () => {
  test("a later SSO user does not re-create the deleted default organization as its owner", async () => {
    // A set-up instance: the bootstrap administrator exists, and the default organization was deleted.
    await createUser("admin", BootstrapAdminMarker.bootstrapAdmin);
    await createUser("late");

    expect(await ensureDefaultOrganization({ userId: "late", userName: "Late" })).toBeNull();
    expect(await prisma.organization.count()).toBe(0);
  });

  test("no second organization next to the instance's own, even for the first-organization owner", async () => {
    await createUser("admin", BootstrapAdminMarker.bootstrapAdmin);
    await prisma.organization.create({ data: { name: "Setup org" } });

    expect(await ensureDefaultOrganization({ userId: "admin", userName: "Admin" })).toBeNull();
    expect(await prisma.organization.count()).toBe(1);
    expect(await prisma.organization.findUnique({ where: { id: DEFAULT_ORGANIZATION_ID } })).toBeNull();
  });

  test("the first-organization owner creates it on an instance without organizations, as owner", async () => {
    await createUser("admin", BootstrapAdminMarker.bootstrapAdmin);

    expect(await ensureDefaultOrganization({ userId: "admin", userName: "Admin" })).toEqual({
      organizationId: DEFAULT_ORGANIZATION_ID,
      role: "owner",
    });
    expect(await prisma.organization.count()).toBe(1);
  });

  test("an existing default organization is joined with the configured role", async () => {
    await createUser("admin", BootstrapAdminMarker.bootstrapAdmin);
    await createUser("late");
    await prisma.organization.create({ data: { id: DEFAULT_ORGANIZATION_ID, name: "Default" } });

    expect(await ensureDefaultOrganization({ userId: "late", userName: "Late" })).toEqual({
      organizationId: DEFAULT_ORGANIZATION_ID,
      role: "manager",
    });
  });
});
