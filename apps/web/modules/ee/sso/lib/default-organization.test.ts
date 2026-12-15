import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { getHasNoOrganizations, getIsEligibleFirstOrganizationOwner } from "@/lib/instance/service";
import { createOrganization, createOrganizationIfNoneExists } from "@/lib/organization/service";
import { ensureCloudStripeSetupForOrganization } from "@/modules/ee/billing/lib/organization-billing";
import { getIsMultiOrgEnabled } from "@/modules/ee/license-check/lib/utils";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { ensureDefaultOrganization } from "./default-organization";

vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/organization/service", () => ({
  createOrganization: vi.fn(),
  createOrganizationIfNoneExists: vi.fn(),
}));
vi.mock("@/lib/instance/service", () => ({
  getHasNoOrganizations: vi.fn(),
  getIsEligibleFirstOrganizationOwner: vi.fn(),
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsMultiOrgEnabled: vi.fn() }));
vi.mock("@/modules/ee/billing/lib/organization-billing", () => ({
  ensureCloudStripeSetupForOrganization: vi.fn(),
}));
vi.mock("@/modules/workspaces/settings/lib/workspace", () => ({ createWorkspace: vi.fn() }));

const constantsOverrides = vi.hoisted(() => ({
  DEFAULT_ORGANIZATION_ID: "default-org" as string | undefined,
  DEFAULT_ORGANIZATION_ROLE: undefined as string | undefined,
  IS_FORMBRICKS_CLOUD: false as boolean,
}));
vi.mock("@/lib/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/constants")>();
  return {
    ...actual,
    get DEFAULT_ORGANIZATION_ID() {
      return constantsOverrides.DEFAULT_ORGANIZATION_ID;
    },
    get DEFAULT_ORGANIZATION_ROLE() {
      return constantsOverrides.DEFAULT_ORGANIZATION_ROLE;
    },
    get IS_FORMBRICKS_CLOUD() {
      return constantsOverrides.IS_FORMBRICKS_CLOUD;
    },
  };
});

const ADA = { userId: "user-ada", userName: "Ada" };

beforeEach(() => {
  vi.clearAllMocks();
  constantsOverrides.DEFAULT_ORGANIZATION_ID = "default-org";
  constantsOverrides.DEFAULT_ORGANIZATION_ROLE = undefined;
  constantsOverrides.IS_FORMBRICKS_CLOUD = false;
  vi.mocked(createOrganization).mockReset();
  vi.mocked(createOrganizationIfNoneExists).mockReset();
  vi.mocked(getHasNoOrganizations).mockResolvedValue(true);
  vi.mocked(getIsEligibleFirstOrganizationOwner).mockResolvedValue(true);
  vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(false);
  vi.mocked(createWorkspace).mockResolvedValue({ id: "ws-1" } as never);
});

describe("ensureDefaultOrganization — existing organization", () => {
  beforeEach(() => {
    prisma.organization.findUnique.mockResolvedValue({ id: "default-org" } as never);
  });

  test("assigns manager by default — the legacy role for an org that already existed", async () => {
    expect(await ensureDefaultOrganization(ADA)).toEqual({
      organizationId: "default-org",
      role: "manager",
    });
    expect(createOrganization).not.toHaveBeenCalled();
    expect(createWorkspace).not.toHaveBeenCalled();
  });

  test("honors DEFAULT_ORGANIZATION_ROLE when set", async () => {
    constantsOverrides.DEFAULT_ORGANIZATION_ROLE = "member";
    expect(await ensureDefaultOrganization(ADA)).toEqual({
      organizationId: "default-org",
      role: "member",
    });
  });
});

describe("ensureDefaultOrganization — creating the organization", () => {
  beforeEach(() => {
    prisma.organization.findUnique.mockResolvedValue(null);
    vi.mocked(createOrganizationIfNoneExists).mockResolvedValue({ id: "default-org" } as never);
    vi.mocked(createOrganization).mockResolvedValue({ id: "default-org" } as never);
  });

  test("creates the org under the configured id, gives it a workspace, and makes the user owner", async () => {
    expect(await ensureDefaultOrganization(ADA)).toEqual({
      organizationId: "default-org",
      role: "owner",
    });
    // Single-organization instance: claimed under the setup flow's lock, so it cannot race a setup claim.
    expect(createOrganizationIfNoneExists).toHaveBeenCalledWith({
      id: "default-org",
      name: "Ada's Organization",
    });
    expect(createOrganization).not.toHaveBeenCalled();
    expect(getIsEligibleFirstOrganizationOwner).toHaveBeenCalledWith("user-ada");
    // v5 needs a workspace: an organization without one drops the user into an unusable instance.
    expect(createWorkspace).toHaveBeenCalledWith(
      "default-org",
      { name: "My workspace" },
      { workspaceLimit: null }
    );
  });

  test("owner wins over DEFAULT_ORGANIZATION_ROLE, so the first user can administer the new org", async () => {
    constantsOverrides.DEFAULT_ORGANIZATION_ROLE = "member";
    expect(await ensureDefaultOrganization(ADA)).toMatchObject({ role: "owner" });
  });

  test("hands the creator owner and logs when setup fails after the org committed", async () => {
    // createOrganization and createWorkspace commit separately, so a workspace failure leaves the
    // organization in place. The creator must not be downgraded to the configured role: they are its
    // only member, and an owner can still create the missing workspace.
    // findUnique stays null (this describe's beforeEach): the org does not exist, so we create it and
    // only then fail. A non-null first read would return early and never reach the create at all.
    vi.mocked(createWorkspace).mockRejectedValue(new Error("workspace insert failed"));

    expect(await ensureDefaultOrganization(ADA)).toEqual({
      organizationId: "default-org",
      role: "owner",
    });
    expect(logger.error).toHaveBeenCalled();
  });

  test("on a multi-organization instance, creates it next to the other organizations", async () => {
    vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(true);
    expect(await ensureDefaultOrganization(ADA)).toEqual({
      organizationId: "default-org",
      role: "owner",
    });
    expect(createOrganization).toHaveBeenCalledWith({ id: "default-org", name: "Ada's Organization" });
    expect(createOrganizationIfNoneExists).not.toHaveBeenCalled();
  });

  test("skips Stripe setup when not on Formbricks Cloud", async () => {
    await ensureDefaultOrganization(ADA);
    expect(ensureCloudStripeSetupForOrganization).not.toHaveBeenCalled();
  });

  test("runs Stripe setup on Formbricks Cloud", async () => {
    constantsOverrides.IS_FORMBRICKS_CLOUD = true;
    vi.mocked(ensureCloudStripeSetupForOrganization).mockResolvedValue(undefined);
    await ensureDefaultOrganization(ADA);
    expect(ensureCloudStripeSetupForOrganization).toHaveBeenCalledWith("default-org");
  });

  test("a failing Stripe setup is logged, not fatal — the user still gets the org", async () => {
    constantsOverrides.IS_FORMBRICKS_CLOUD = true;
    vi.mocked(ensureCloudStripeSetupForOrganization).mockRejectedValue(new Error("stripe down"));
    expect(await ensureDefaultOrganization(ADA)).toEqual({
      organizationId: "default-org",
      role: "owner",
    });
    // The rejection is handled off the await path, so let its `.catch` run before asserting.
    await vi.waitFor(() => expect(logger.error).toHaveBeenCalled());
  });
});

describe("ensureDefaultOrganization — a sign-up that may not create the organization (ENG-7530)", () => {
  beforeEach(() => {
    prisma.organization.findUnique.mockResolvedValue(null);
    vi.mocked(createOrganizationIfNoneExists).mockResolvedValue({ id: "default-org" } as never);
    vi.mocked(createOrganization).mockResolvedValue({ id: "default-org" } as never);
  });

  test("a user who is not the first-organization owner neither re-creates the org nor owns it", async () => {
    // A set-up instance whose default organization was deleted: the bootstrap administrator exists and
    // is someone else, so this sign-up must not claim the instance's organization as its owner.
    vi.mocked(getIsEligibleFirstOrganizationOwner).mockResolvedValue(false);

    expect(await ensureDefaultOrganization(ADA)).toBeNull();
    expect(createOrganizationIfNoneExists).not.toHaveBeenCalled();
    expect(createOrganization).not.toHaveBeenCalled();
    expect(createWorkspace).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  test("the same holds on a multi-organization instance", async () => {
    vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(true);
    vi.mocked(getIsEligibleFirstOrganizationOwner).mockResolvedValue(false);

    expect(await ensureDefaultOrganization(ADA)).toBeNull();
    expect(createOrganization).not.toHaveBeenCalled();
  });

  test("a single-organization instance that already has another organization gets no second one", async () => {
    vi.mocked(getHasNoOrganizations).mockResolvedValue(false);

    expect(await ensureDefaultOrganization(ADA)).toBeNull();
    expect(createOrganizationIfNoneExists).not.toHaveBeenCalled();
    expect(createOrganization).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  test("nor when another organization is created between the check and the locked insert", async () => {
    vi.mocked(createOrganizationIfNoneExists).mockResolvedValue(null);

    expect(await ensureDefaultOrganization(ADA)).toBeNull();
    expect(createOrganization).not.toHaveBeenCalled();
    expect(createWorkspace).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  test("joins with the configured role when a concurrent sign-up created the org under the lock", async () => {
    prisma.organization.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "default-org" } as never);
    vi.mocked(createOrganizationIfNoneExists).mockResolvedValue(null);

    expect(await ensureDefaultOrganization(ADA)).toEqual({
      organizationId: "default-org",
      role: "manager",
    });
    expect(createWorkspace).not.toHaveBeenCalled();
  });
});

describe("ensureDefaultOrganization — nothing to assign", () => {
  test("returns null when DEFAULT_ORGANIZATION_ID is unset, without touching the database", async () => {
    constantsOverrides.DEFAULT_ORGANIZATION_ID = undefined;
    expect(await ensureDefaultOrganization(ADA)).toBeNull();
    expect(prisma.organization.findUnique).not.toHaveBeenCalled();
  });

  test("returns null and logs when the organization cannot be created at all", async () => {
    prisma.organization.findUnique.mockResolvedValue(null);
    vi.mocked(createOrganizationIfNoneExists).mockRejectedValue(new Error("Invalid organization id"));
    expect(await ensureDefaultOrganization(ADA)).toBeNull();
    expect(logger.error).toHaveBeenCalled();
  });

  test("never throws — the SSO user is already committed by the time this runs", async () => {
    prisma.organization.findUnique.mockRejectedValue(new Error("db down"));
    await expect(ensureDefaultOrganization(ADA)).resolves.toBeNull();
  });
});

describe("ensureDefaultOrganization — concurrent first sign-up", () => {
  test("re-reads and assigns to the org the racing sign-up created, instead of giving up", async () => {
    prisma.organization.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "default-org" } as never);
    vi.mocked(createOrganizationIfNoneExists).mockRejectedValue(new Error("Unique constraint failed"));

    expect(await ensureDefaultOrganization(ADA)).toEqual({
      organizationId: "default-org",
      role: "manager",
    });
    expect(logger.error).not.toHaveBeenCalled();
  });
});
