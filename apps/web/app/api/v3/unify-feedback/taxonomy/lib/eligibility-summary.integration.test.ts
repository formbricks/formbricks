import { expect, test, vi } from "vitest";
import { startHubIntegrationReceiver } from "@/integration/hub-receiver";
import { cleanups, fixture } from "@/integration/topic-fixture";

vi.mock("@/lib/constants", async (original) => ({
  ...(await original<typeof import("@/lib/constants")>()),
  IS_FORMBRICKS_CLOUD: true,
}));
vi.mock("@/modules/entitlements/lib/provider", async () => ({
  getOrganizationEntitlementsContext: (await import("@/integration/topic-fixture")).topicEntitlements,
}));
vi.mock("@/modules/ee/license-check/lib/license", async () => ({
  getEnterpriseLicense: (await import("@/integration/topic-fixture")).topicEnterpriseLicense,
}));

test("pre-generation eligibility reports excluded history separately from the 199 eligible originals", async () => {
  const f = await fixture();
  const hub = await startHubIntegrationReceiver({
    data: [
      {
        tenant_id: f.dataset.id,
        source_type: "csv",
        source_id: "source",
        source_name: "Import",
        field_id: "feedback",
        field_label: "Feedback",
        record_count: 199,
        embedding_count: 0,
        embedding_failed_count: 0,
        embedding_failed_terminal_count: 0,
      },
    ],
    excluded_record_count: 100,
  });
  cleanups.push(hub.close);
  const { listV3TaxonomyFields } = await import("./operations");
  const response = await listV3TaxonomyFields({ ...f.params, directoryId: f.dataset.id });
  expect(response.status).toBe(200);
  const { data } = await response.json();
  expect(data.excludedCount).toBe(100);
  expect(data.fields[0].record_count).toBe(199);
  expect(hub.calls).toHaveLength(1);
  expect(hub.calls[0].url.searchParams.get("tenant_id")).toBe(f.dataset.id);
});
