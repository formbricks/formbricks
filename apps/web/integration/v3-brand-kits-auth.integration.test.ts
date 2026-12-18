import { beforeAll, describe, expect, test, vi } from "vitest";
import { DELETE, GET, PATCH } from "@/app/api/v3/brand-kits/[brandKitId]/route";
import { POST, GET as listKits } from "@/app/api/v3/brand-kits/route";
import { callRoute, seedOwner } from "@/integration/api-routes";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import * as featureAccess from "@/modules/entitlements/lib/feature-access";
import { createApiKey } from "@/modules/organization/settings/api-keys/lib/api-key";

const path = "/api/v3/brand-kits";
let organizationId: string;
let readKey: string;
let writeKey: string;

beforeAll(async () => {
  await resetDb();
  const owner = await seedOwner();
  organizationId = owner.organizationId;
  const mintKey = (write: boolean) =>
    createApiKey(organizationId, owner.userId, {
      label: write ? "Access Control write" : "Access Control read",
      workspacePermissions: [],
      organizationAccess: { accessControl: { read: true, write } },
    });
  readKey = (await mintKey(false)).actualKey;
  writeKey = (await mintKey(true)).actualKey;
  await synchronizeAuthzedIntegrationFixture();
});

describe("brand kits with organization-only API keys", () => {
  test("Access Control read lists only the organization's kits", async () => {
    const result = await callRoute(listKits, { path, query: { organizationId }, apiKey: readKey });

    expect(result.status).toBe(200);
    expect(result.body.data).toEqual([expect.objectContaining({ organizationId })]);

    const other = await callRoute(listKits, {
      path,
      query: { organizationId: "clorg00000000000000000002" },
      apiKey: readKey,
    });
    expect(other.status).toBe(403);
  });

  test("Access Control write creates, updates and deletes a kit that a read key can only read", async () => {
    // The seeded workspace already has a kit. Enable the plan entitlement for a second one.
    vi.spyOn(featureAccess, "isFeatureOn").mockResolvedValueOnce(true);
    const created = await callRoute(POST, {
      path,
      method: "POST",
      body: { organizationId, name: "Spring" },
      apiKey: writeKey,
    });
    expect(created.status).toBe(201);

    const brandKitId: string = created.body.data.id;
    const kit = { path: `${path}/${brandKitId}`, params: { brandKitId } };
    const patch = { ...kit, method: "PATCH" as const, body: { name: "Summer" } };
    expect((await callRoute(PATCH, { ...patch, apiKey: readKey })).status).toBe(403);
    expect((await callRoute(PATCH, { ...patch, apiKey: writeKey })).status).toBe(200);

    const read = await callRoute(GET, { ...kit, apiKey: readKey });
    expect(read.status).toBe(200);
    expect(read.body.data).toMatchObject({ organizationId, name: "Summer" });

    expect((await callRoute(DELETE, { ...kit, method: "DELETE", apiKey: writeKey })).status).toBe(204);
  });
});
