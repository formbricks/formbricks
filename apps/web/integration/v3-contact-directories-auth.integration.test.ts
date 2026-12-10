import { beforeAll, describe, expect, test, vi } from "vitest";
import { GET as getContactDirectory } from "@/app/api/v3/contact-directories/[contactDirectoryId]/route";
import {
  POST as createContactDirectory,
  GET as listContactDirectories,
} from "@/app/api/v3/contact-directories/route";
import { GET as getWorkspace } from "@/app/api/v3/workspaces/[workspaceId]/route";
import { GET as listWorkspaces } from "@/app/api/v3/workspaces/route";
import { type TApiOwner, callRoute, seedOwner } from "@/integration/api-routes";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { createApiKey } from "@/modules/organization/settings/api-keys/lib/api-key";

/**
 * An API key whose only access is its organization's Contact directories (ENG-7746, ADR 0096): the
 * settings dialog lets an Owner mint one with no workspace permission, and the directory routes and
 * `/workspaces` must admit it. The workspace-scoped wrapper used to answer every such key with 401
 * before the route's own gate ran, so these journeys go through the exported handlers: authentication,
 * the gate and SpiceDB all run as in production (see `callRoute`).
 *
 * The key holds no workspace permission, so `GET /workspaces` legitimately lists none, and a
 * workspace-scoped route still refuses it at authentication: the opt-in is the directory tree's alone.
 */

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);
// The journey is about the credential, not the plan: the harness runs without a licence.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(async () => true),
}));

let owner: TApiOwner;
let directoryOnlyKey: string;

beforeAll(async () => {
  await resetDb();
  owner = await seedOwner("directory-key-owner");
  directoryOnlyKey = (
    await createApiKey(owner.organizationId, owner.userId, {
      label: "contact directories only",
      workspacePermissions: [],
      organizationAccess: {
        accessControl: { read: false, write: false },
        contactDirectories: { read: true, write: true },
      },
    })
  ).actualKey;
  await synchronizeAuthzedIntegrationFixture();
}, 120_000);

describe("an API key whose only access is Contact directories", () => {
  test("lists directories and no workspaces", async () => {
    const directories = await callRoute(listContactDirectories, {
      path: "/api/v3/contact-directories",
      query: { organizationId: owner.organizationId },
      apiKey: directoryOnlyKey,
    });
    const workspaces = await callRoute(listWorkspaces, {
      path: "/api/v3/workspaces",
      apiKey: directoryOnlyKey,
    });

    // The seeded workspace's own directory, and none reachable through a workspace permission.
    expect(directories.status).toBe(200);
    expect(directories.body.data).toEqual([
      expect.objectContaining({ organizationId: owner.organizationId, workspaces: [expect.anything()] }),
    ]);
    expect(workspaces.status).toBe(200);
    expect(workspaces.body.data).toEqual([]);
  });

  test("creates a directory and reads it back", async () => {
    const created = await callRoute(createContactDirectory, {
      method: "POST",
      path: "/api/v3/contact-directories",
      apiKey: directoryOnlyKey,
      body: {
        organizationId: owner.organizationId,
        name: `Directory of ${crypto.randomUUID()}`,
        matchingKey: "email",
      },
    });

    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ organizationId: owner.organizationId, isArchived: false });

    const read = await callRoute(getContactDirectory, {
      path: `/api/v3/contact-directories/${created.body.data.id}`,
      params: { contactDirectoryId: created.body.data.id },
      apiKey: directoryOnlyKey,
    });

    expect(read.status).toBe(200);
    expect(read.body.data.id).toBe(created.body.data.id);
  });

  test("a workspace-scoped route still refuses it at authentication", async () => {
    const workspace = await callRoute(getWorkspace, {
      path: `/api/v3/workspaces/${owner.workspaceId}`,
      params: { workspaceId: owner.workspaceId },
      apiKey: directoryOnlyKey,
    });

    expect(workspace.status).toBe(401);
  });
});
