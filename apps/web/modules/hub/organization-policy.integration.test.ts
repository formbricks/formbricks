import { expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { fixture, license } from "@/integration/topic-fixture";
import { getTopicOrganizationPolicy } from "./organization-policy";

vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  IS_FORMBRICKS_CLOUD: true,
}));
vi.mock("@/modules/entitlements/lib/provider", async () => ({
  getOrganizationEntitlementsContext: (await import("@/integration/topic-fixture")).topicEntitlements,
}));
vi.mock("@/modules/ee/license-check/lib/license", async () => ({
  getEnterpriseLicense: (await import("@/integration/topic-fixture")).topicEnterpriseLicense,
}));

test("the machine policy authenticates, follows current org opt-in and Topic entitlement, and refuses unknown datasets", async () => {
  const f = await fixture();
  const token = "synthetic-organization-policy-only";
  const request = (tenant = f.dataset.id, authorization = `Bearer ${token}`) =>
    new Request(`http://localhost/api/v1/hub/taxonomy-policy?tenant_id=${encodeURIComponent(tenant)}`, {
      headers: { Authorization: authorization },
    });
  const read = () => getTopicOrganizationPolicy(request(), token);
  expect((await getTopicOrganizationPolicy(request(), undefined)).status).toBe(503);
  expect((await getTopicOrganizationPolicy(request(f.dataset.id, "Bearer wrong"), token)).status).toBe(401);
  const first = await read();
  expect(first.status).toBe(200);
  expect(first.headers.get("cache-control")).toBe("no-store");
  expect(await first.json()).toEqual({ tenant_id: f.dataset.id, enabled: true });
  await prisma.organization.update({
    where: { id: f.organization.id },
    data: { isAISmartToolsEnabled: false },
  });
  expect(await (await read()).json()).toEqual({ tenant_id: f.dataset.id, enabled: false });
  await prisma.organization.update({
    where: { id: f.organization.id },
    data: { isAISmartToolsEnabled: true },
  });
  expect(await (await read()).json()).toEqual({ tenant_id: f.dataset.id, enabled: true });
  await prisma.feedbackDirectory.update({ where: { id: f.dataset.id }, data: { isArchived: true } });
  expect(await (await read()).json()).toEqual({ tenant_id: f.dataset.id, enabled: false });
  await prisma.feedbackDirectory.update({ where: { id: f.dataset.id }, data: { isArchived: false } });
  license.topics = false;
  expect(await (await read()).json()).toEqual({ tenant_id: f.dataset.id, enabled: false });
  expect((await getTopicOrganizationPolicy(request("invalid/dataset"), token)).status).toBe(400);
  const missing = "cmissing00000000000000000";
  expect(await (await getTopicOrganizationPolicy(request(missing), token)).json()).toEqual({
    tenant_id: missing,
    enabled: false,
  });
});
