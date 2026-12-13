import { NextRequest } from "next/server";
import { expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { startHubIntegrationReceiver } from "@/integration/hub-receiver";
import { setHeadersInFlight } from "@/integration/next-headers";
import { createUser, signIn } from "@/integration/oauth-flow";
import { cleanups, fixture, license } from "@/integration/topic-fixture";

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

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);
vi.mock("next/server", async (original) =>
  (await import("@/integration/after")).withAfterMock(await original())
);

test("Comment Explorer reads scored pages without a Topic tree or labeling add-on, and never returns another dataset's records", async () => {
  await createUser("comment-explorer@example.com", "Correct-Horse1", "Comment reader");
  const { cookie, userId } = await signIn("comment-explorer@example.com", "Correct-Horse1");
  const f = await fixture();
  license.topics = false;
  await prisma.membership.create({
    data: { organizationId: f.organization.id, userId, role: "owner", accepted: true },
  });
  await synchronizeAuthzedIntegrationFixture();
  const otherDatasetRecordId = "b429dc46-3075-4239-bcbe-a7154096aba6";
  let hydrationStatus = 200;
  const isSearch = (call: { url: URL }) => call.url.pathname === "/v1/feedback-records/search/semantic";
  const hub = await startHubIntegrationReceiver(null, 200, (call) => {
    if (!isSearch(call)) {
      // Hydration: one record read per match. The second page's record belongs to another dataset,
      // so the route must drop it instead of returning another tenant's record.
      const id = call.url.pathname.split("/").pop();
      return {
        status: hydrationStatus,
        body: {
          id,
          tenant_id: id === otherDatasetRecordId ? "otherdataset" : f.dataset.id,
          field_label: "Experience",
          value_text: "The payment screen was confusing",
        },
      };
    }
    return {
      status: 200,
      body: {
        data:
          call.url.searchParams.get("limit") === "25"
            ? Array.from({ length: 25 }, () => ({
                feedback_record_id: crypto.randomUUID(),
                score: 0.87,
                field_label: "Experience",
                value_text: "Checkout",
              }))
            : [
                {
                  feedback_record_id: call.url.searchParams.has("cursor")
                    ? otherDatasetRecordId
                    : "15cda9e8-0eda-494d-9e3f-39be117fa378",
                  score: 0.87,
                  field_label: "Experience",
                  value_text: "The payment screen was confusing",
                },
              ],
        limit: 20,
        ...(call.url.searchParams.has("cursor") ? {} : { next_cursor: "next-search-page" }),
      },
    };
  });
  cleanups.push(hub.close);
  const { POST } = await import("./route");
  const scope = { workspaceId: f.workspace.id, datasetId: f.dataset.id };
  const send = (body: unknown) => {
    const request = new NextRequest("http://localhost:3000/api/internal/feedback-records/search", {
      method: "POST",
      headers: { cookie, ...SAME_ORIGIN_HEADERS, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    setHeadersInFlight(request.headers);
    return POST(request, { params: Promise.resolve({}) });
  };
  const first = await send({ ...scope, query: "checkout", limit: 20, minScore: 0.7 });
  expect(first.status).toBe(200);
  const page = await first.json();
  expect(page.data[0].score).toBe(0.87);
  expect(page.meta.nextCursor).toBe("next-search-page");
  expect(page.meta.datasetId).toBe(f.dataset.id);
  expect(page.data[0].record).toMatchObject({ dataset_id: f.dataset.id });
  expect(page.data[0].record).not.toHaveProperty("tenant_id");
  const second = await send({
    ...scope,
    query: "checkout",
    limit: 20,
    minScore: 0.7,
    cursor: page.meta.nextCursor,
  });
  expect(second.status).toBe(200);
  const later = await second.json();
  expect(later.meta.nextCursor).toBeNull();
  expect(later.data[0].feedback_record_id).not.toBe(page.data[0].feedback_record_id);
  expect(later.data[0].record).toBeNull();
  const searches = hub.calls.filter(isSearch);
  expect(searches).toHaveLength(2);
  expect(searches[1].url.searchParams.get("cursor")).toBe("next-search-page");
  expect(searches.every((call) => (call.body as { tenant_id: string }).tenant_id === f.dataset.id)).toBe(
    true
  );
  expect(hub.calls.filter((call) => !isSearch(call)).map((call) => call.method)).toEqual(["GET", "GET"]);
  expect((await send({ ...scope, datasetId: "unassigneddataset", query: "checkout" })).status).toBe(403);
  expect((await send({ ...scope, query: "checkout", tenant_id: "forged" })).status).toBe(400);
  expect(hub.calls).toHaveLength(4);
  expect((await send({ ...scope, query: "checkout", limit: 0 })).status).toBe(400);
  expect((await send({ ...scope, query: "checkout", limit: 26 })).status).toBe(400);
  expect(hub.calls).toHaveLength(4);
  const maximum = await send({ ...scope, query: "checkout", limit: 25 });
  expect(maximum.status).toBe(200);
  expect((await maximum.json()).data).toHaveLength(25);
  expect(hub.calls.filter((call) => !isSearch(call))).toHaveLength(27);
  hydrationStatus = 404;
  const erased = await send({ ...scope, query: "checkout", limit: 1 });
  expect(erased.status).toBe(200);
  expect((await erased.json()).data[0].record).toBeNull();
  hydrationStatus = 503;
  const unavailable = await send({ ...scope, query: "checkout", limit: 1 });
  expect(unavailable.status).toBe(503);
});
