import { expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { getTopicOrganizationPolicy } from "./organization-policy";

// Backport the machine-policy integration scenario, retaining the 6.2 Topics license contract.
const license = vi.hoisted(() => ({ active: true, features: { feedbackDirectories: true } }));
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  IS_FORMBRICKS_CLOUD: false,
}));
vi.mock("@/modules/ee/license-check/lib/license", () => ({
  getEnterpriseLicense: async () => license,
}));

test("the machine policy authenticates and follows current 6.2 organization opt-in and entitlement", async () => {
  const organization = await prisma.organization.create({
    data: { name: "Synthetic taxonomy policy", isAISmartToolsEnabled: true },
    select: { id: true },
  });
  try {
    const dataset = await prisma.feedbackDirectory.create({
      data: { name: "Synthetic policy dataset", organizationId: organization.id },
      select: { id: true },
    });
    const token = "synthetic-organization-policy-only";
    const request = (tenant = dataset.id, authorization = `Bearer ${token}`) =>
      new Request(`http://localhost/api/v1/hub/taxonomy-policy?tenant_id=${encodeURIComponent(tenant)}`, {
        headers: { Authorization: authorization },
      });
    const read = () => getTopicOrganizationPolicy(request(), token);
    expect((await getTopicOrganizationPolicy(request(), undefined)).status).toBe(503);
    expect((await getTopicOrganizationPolicy(request(dataset.id, "Bearer wrong"), token)).status).toBe(401);
    const first = await read();
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(first.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await first.json()).toEqual({ tenant_id: dataset.id, enabled: true });
    await prisma.organization.update({
      where: { id: organization.id },
      data: { isAISmartToolsEnabled: false },
    });
    expect(await (await read()).json()).toEqual({ tenant_id: dataset.id, enabled: false });
    await prisma.organization.update({
      where: { id: organization.id },
      data: { isAISmartToolsEnabled: true },
    });
    await prisma.feedbackDirectory.update({ where: { id: dataset.id }, data: { isArchived: true } });
    expect(await (await read()).json()).toEqual({ tenant_id: dataset.id, enabled: false });
    await prisma.feedbackDirectory.update({ where: { id: dataset.id }, data: { isArchived: false } });
    license.features.feedbackDirectories = false;
    expect(await (await read()).json()).toEqual({ tenant_id: dataset.id, enabled: false });
    license.features.feedbackDirectories = true;
    license.active = false;
    expect(await (await read()).json()).toEqual({ tenant_id: dataset.id, enabled: false });
    expect((await getTopicOrganizationPolicy(request("invalid/dataset"), token)).status).toBe(400);
    const extra = new Request(`${request().url}&unknown=value`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect((await getTopicOrganizationPolicy(extra, token)).status).toBe(400);
    const missing = "cmissing00000000000000000";
    expect(await (await getTopicOrganizationPolicy(request(missing), token)).json()).toEqual({
      tenant_id: missing,
      enabled: false,
    });
  } finally {
    await prisma.organization.delete({ where: { id: organization.id } });
  }
});
