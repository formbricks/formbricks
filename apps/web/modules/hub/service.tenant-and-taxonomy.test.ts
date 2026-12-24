import {
  NO_CONFIG_MESSAGE,
  apiError,
  client,
  getHubClient,
  resolved,
  sampleInput,
  useClient,
} from "./__mocks__/service-setup";
import { describe, expect, test, vi } from "vitest";
import { createCacheKey } from "@formbricks/cache";
import * as hub from "@formbricks/hub";
import { logger } from "@formbricks/logger";
import {
  createFeedbackRecordsBatch,
  createTaxonomyRun,
  deleteHubTenantData,
  getActiveTaxonomyTree,
  getEnrichmentStatus,
  getFeedbackRecordTenant,
  getTaxonomyRun,
  getTaxonomyTree,
  listTaxonomyFields,
  listTaxonomyNodeRecordCounts,
  listTaxonomyNodeRecords,
  listTaxonomyRuns,
  purgeHubFeedbackRecords,
  removeTaxonomyNode,
  renameTaxonomyNode,
} from "./service";

const { cache } = await import("@/lib/cache");

const taxonomyScope = {
  tenant_id: "tenant-1",
  source_type: "formbricks_survey",
  source_id: "survey-1",
  field_id: "question-1",
};

describe("hub service", () => {
  describe("deleteHubTenantData", () => {
    test("returns config error when getHubClient returns null", async () => {
      vi.mocked(getHubClient).mockReturnValue(null);

      const result = await deleteHubTenantData("tenant-1");

      expect(result.data).toBeNull();
      expect(result.error?.message).toContain("HUB_API_KEY");
    });

    test("returns mapped data when the purge resolves", async () => {
      useClient();
      vi.mocked(hub.deleteTenantData).mockResolvedValue(
        resolved({
          tenant_id: "tenant-1",
          deleted_feedback_records: 3,
          deleted_embeddings: 5,
          deleted_webhooks: 1,
        })
      );

      const result = await deleteHubTenantData("tenant-1");

      expect(hub.deleteTenantData).toHaveBeenCalledWith({
        client,
        path: { tenant_id: "tenant-1" },
        throwOnError: true,
      });
      expect(result.error).toBeNull();
      expect(result.data).toEqual({
        deletedFeedbackRecords: 3,
        deletedEmbeddings: 5,
        deletedWebhooks: 1,
      });
    });

    test("returns error when the purge throws", async () => {
      useClient();
      vi.mocked(hub.deleteTenantData).mockRejectedValue(new Error("network"));

      const result = await deleteHubTenantData("tenant-1");

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 0, message: "network" });
    });
  });

  describe("purgeHubFeedbackRecords", () => {
    test("returns config error when getHubClient returns null", async () => {
      vi.mocked(getHubClient).mockReturnValue(null);

      const result = await purgeHubFeedbackRecords("tenant-1");

      expect(result.data).toBeNull();
      expect(result.error?.message).toContain("HUB_API_KEY");
    });

    // Targets the tenant sub-resource, not the feedback-records collection: the collection prefix is
    // publicly routed by the gateway, and this must stay off it. Distinct from the offboarding purge
    // at /v1/tenants/{id}/data, which also destroys taxonomy, webhooks and settings. The path encoding
    // itself is the SDK's, pinned in `hub-client.test.ts`.
    test("targets the tenant's feedback-records sub-resource", async () => {
      useClient();
      vi.mocked(hub.purgeTenantFeedbackRecords).mockResolvedValue(
        resolved({
          tenant_id: "tenant-1",
          status: "accepted",
          message: "Feedback records purge accepted for tenant-1",
        })
      );

      const result = await purgeHubFeedbackRecords("tenant-1");

      expect(hub.purgeTenantFeedbackRecords).toHaveBeenCalledWith({
        client,
        path: { tenant_id: "tenant-1" },
        throwOnError: true,
      });
      expect(hub.deleteTenantData).not.toHaveBeenCalled();
      expect(result.error).toBeNull();
      expect(result.data).toEqual({ tenantId: "tenant-1", status: "accepted" });
    });

    test("returns error when the purge cannot be scheduled", async () => {
      useClient();
      vi.mocked(hub.purgeTenantFeedbackRecords).mockRejectedValue(new Error("network"));

      const result = await purgeHubFeedbackRecords("tenant-1");

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 0, message: "network" });
    });
  });

  describe("createFeedbackRecordsBatch", () => {
    test("returns all errors when getHubClient returns null", async () => {
      vi.mocked(getHubClient).mockReturnValue(null);

      const result = await createFeedbackRecordsBatch([sampleInput, { ...sampleInput, field_id: "el-2" }]);

      expect(result.results).toHaveLength(2);
      result.results.forEach((r) => {
        expect(r.data).toBeNull();
        expect(r.error?.message).toContain("HUB_API_KEY is not set");
      });
    });

    test("returns results per input when the creates succeed", async () => {
      useClient();
      vi.mocked(hub.createFeedbackRecord).mockImplementation(({ body }) =>
        Promise.resolve(resolved({ id: `hub-${body.field_id}`, ...body }))
      );

      const inputs = [sampleInput, { ...sampleInput, field_id: "el-2" }];
      const result = await createFeedbackRecordsBatch(inputs);

      expect(result.results).toHaveLength(2);
      expect(result.results[0].data).toMatchObject({ field_id: "el-1" });
      expect(result.results[0].error).toBeNull();
      expect(result.results[1].data).toMatchObject({ field_id: "el-2" });
      expect(result.results[1].error).toBeNull();
    });

    test("returns mixed results when some creates fail", async () => {
      useClient();
      vi.mocked(hub.createFeedbackRecord)
        .mockResolvedValueOnce(resolved({ id: "hub-1", ...sampleInput }))
        .mockRejectedValueOnce(apiError(429, { message: "Rate limited" }));

      const inputs = [sampleInput, { ...sampleInput, field_id: "el-2" }];
      const result = await createFeedbackRecordsBatch(inputs);

      expect(result.results).toHaveLength(2);
      expect(result.results[0].data).not.toBeNull();
      expect(result.results[0].error).toBeNull();
      expect(result.results[1].data).toBeNull();
      expect(result.results[1].error).toMatchObject({ status: 429, message: "429 Rate limited" });
    });

    test("keeps at most 8 Hub creates in flight and returns results in input order", async () => {
      useClient();
      let inFlight = 0;
      let maxInFlight = 0;
      vi.mocked(hub.createFeedbackRecord).mockImplementation(async ({ body }) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        // Later inputs settle sooner, so input order is not completion order.
        const index = Number(body.field_id.slice("el-".length));
        await new Promise((resolve) => setTimeout(resolve, 50 - index));
        inFlight -= 1;
        if (index % 10 === 3) {
          throw apiError(429, { message: "Rate limited" });
        }
        return resolved({ id: `hub-${body.field_id}`, ...body });
      });

      const inputs = Array.from({ length: 50 }, (_, i) => ({ ...sampleInput, field_id: `el-${i}` }));
      const result = await createFeedbackRecordsBatch(inputs);

      expect(maxInFlight).toBe(8);
      expect(hub.createFeedbackRecord).toHaveBeenCalledTimes(50);
      expect(result.results).toMatchObject(
        inputs.map(({ field_id }, i) =>
          i % 10 === 3 ? { data: null, error: { status: 429 } } : { data: { field_id }, error: null }
        )
      );
    });
  });

  describe("getFeedbackRecordTenant", () => {
    test("returns config error when getHubClient returns null", async () => {
      vi.mocked(getHubClient).mockReturnValue(null);

      const result = await getFeedbackRecordTenant("0194d8a0-3d55-7ff4-9f62-8d02c3fbcfe8");

      expect(result).toEqual({
        data: null,
        error: { status: 0, message: NO_CONFIG_MESSAGE, detail: NO_CONFIG_MESSAGE },
      });
      expect(vi.mocked(cache.withCache)).not.toHaveBeenCalled();
    });

    test("returns cached tenant data when retrieve succeeds", async () => {
      useClient();
      vi.mocked(hub.getFeedbackRecord).mockResolvedValue(
        resolved({ id: "0194d8a0-3d55-7ff4-9f62-8d02c3fbcfe8", tenant_id: "clxx1234567890123456789012" })
      );

      const result = await getFeedbackRecordTenant("0194d8a0-3d55-7ff4-9f62-8d02c3fbcfe8");

      expect(result).toEqual({ data: { tenantId: "clxx1234567890123456789012" }, error: null });
      expect(vi.mocked(cache.withCache)).toHaveBeenCalledOnce();
      expect(vi.mocked(cache.withCache)).toHaveBeenCalledWith(
        expect.any(Function),
        createCacheKey.hub.feedbackRecordTenant("0194d8a0-3d55-7ff4-9f62-8d02c3fbcfe8"),
        60_000
      );
      expect(hub.getFeedbackRecord).toHaveBeenCalledWith({
        client,
        path: { id: "0194d8a0-3d55-7ff4-9f62-8d02c3fbcfe8" },
        throwOnError: true,
      });
    });

    test("returns error result when retrieve fails", async () => {
      useClient();
      vi.mocked(hub.getFeedbackRecord).mockRejectedValue(new Error("Network error"));

      const result = await getFeedbackRecordTenant("0194d8a0-3d55-7ff4-9f62-8d02c3fbcfe8");

      expect(result).toEqual({
        data: null,
        error: { status: 0, message: "Network error", detail: "Network error" },
      });
    });

    test("keeps the status and a readable message for a Hub error", async () => {
      useClient();
      vi.mocked(hub.getFeedbackRecord).mockRejectedValue(apiError(404, { detail: "not found" }));

      const result = await getFeedbackRecordTenant("0194d8a0-3d55-7ff4-9f62-8d02c3fbcfe8");

      expect(result.error).toEqual({
        status: 404,
        message: '404 {"detail":"not found"}',
        detail: '404 {"detail":"not found"}',
      });
    });
  });

  test.each([
    {
      name: "getEnrichmentStatus",
      operation: hub.getEnrichmentStatus,
      request: () => getEnrichmentStatus("tenant-1"),
    },
    {
      name: "listTaxonomyRuns",
      operation: hub.listTaxonomyRuns,
      request: () => listTaxonomyRuns(taxonomyScope),
    },
    {
      name: "getTaxonomyRun",
      operation: hub.getTaxonomyRun,
      request: () => getTaxonomyRun("run-1", "tenant-1"),
      runId: "run-1",
    },
    {
      name: "getTaxonomyTree",
      operation: hub.getTaxonomyRunTree,
      request: () => getTaxonomyTree("run-1", "tenant-1"),
      runId: "run-1",
    },
    {
      name: "listTaxonomyNodeRecordCounts",
      operation: hub.countTaxonomyNodeRecords,
      request: () => listTaxonomyNodeRecordCounts("run-1", "tenant-1"),
      runId: "run-1",
    },
  ])(
    "$name returns the Hub problem but omits its detail from tenant warnings",
    async ({ name, operation, request, runId }) => {
      useClient();
      const detail = "private feedback text";
      vi.mocked(operation).mockRejectedValueOnce(apiError(503, { detail }));

      const result = await request();

      expect(result.error).toMatchObject({ status: 503, problemDetail: detail });
      expect(logger.warn).toHaveBeenCalledWith(
        {
          tenantId: "tenant-1",
          runId,
          status: 503,
          err: { errName: "HubApiError", errStack: expect.any(String) },
        },
        `Hub: ${name} failed`
      );
      expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(detail);
    }
  );

  describe("getEnrichmentStatus", () => {
    test("scopes the status to the tenant", async () => {
      useClient();
      vi.mocked(hub.getEnrichmentStatus).mockResolvedValue(resolved({ tenant_id: "tenant-1" }));

      const result = await getEnrichmentStatus("tenant-1");

      expect(hub.getEnrichmentStatus).toHaveBeenCalledWith({
        client,
        query: { tenant_id: "tenant-1" },
        throwOnError: true,
      });
      expect(result).toEqual({ data: { tenant_id: "tenant-1" }, error: null });
    });
  });

  describe("taxonomy wrappers", () => {
    test("returns config errors when the Hub client is disabled", async () => {
      vi.mocked(getHubClient).mockReturnValue(null);
      const disabled = { data: null, error: { message: NO_CONFIG_MESSAGE } };

      await expect(listTaxonomyFields("tenant-1")).resolves.toMatchObject(disabled);
      await expect(createTaxonomyRun({ ...taxonomyScope, actor_id: "user-1" })).resolves.toMatchObject(
        disabled
      );
      await expect(listTaxonomyRuns(taxonomyScope)).resolves.toMatchObject(disabled);
      await expect(getTaxonomyRun("run-1", "tenant-1")).resolves.toMatchObject(disabled);
      await expect(getActiveTaxonomyTree(taxonomyScope)).resolves.toMatchObject(disabled);
      await expect(getTaxonomyTree("run-1", "tenant-1")).resolves.toMatchObject(disabled);
      await expect(
        renameTaxonomyNode("node-1", { tenant_id: "tenant-1", actor_id: "user-1", label: "New" })
      ).resolves.toMatchObject(disabled);
      await expect(
        removeTaxonomyNode("node-1", { tenant_id: "tenant-1", actor_id: "user-1" })
      ).resolves.toMatchObject(disabled);
      await expect(listTaxonomyNodeRecords("node-1", { tenant_id: "tenant-1" })).resolves.toMatchObject(
        disabled
      );
      await expect(listTaxonomyNodeRecordCounts("run-1", "tenant-1")).resolves.toMatchObject(disabled);
    });

    test("calls the typed taxonomy operations with scoped arguments", async () => {
      useClient();
      for (const operation of [
        hub.listTaxonomyFields,
        hub.createTaxonomyRun,
        hub.listTaxonomyRuns,
        hub.getTaxonomyRun,
        hub.getActiveTaxonomyTree,
        hub.getTaxonomyRunTree,
        hub.renameTaxonomyNode,
        hub.removeTaxonomyNode,
        hub.listTaxonomyNodeRecords,
        hub.countTaxonomyNodeRecords,
      ]) {
        vi.mocked(operation).mockResolvedValue(resolved({}));
      }

      // The SDK owns path building and URL-encoding, so ids are passed through verbatim (note the spaces
      // in "run 1"/"node 1") instead of being pre-encoded by the service.
      await listTaxonomyFields("tenant-1");
      await createTaxonomyRun({ ...taxonomyScope, field_label: "Question?", actor_id: "user-1" });
      await listTaxonomyRuns({ ...taxonomyScope, limit: 5 });
      await getTaxonomyRun("run 1", "tenant-1");
      await getActiveTaxonomyTree(taxonomyScope);
      await getTaxonomyTree("run 1", "tenant-1");
      await renameTaxonomyNode("node 1", { tenant_id: "tenant-1", actor_id: "user-1", label: "Renamed" });
      await removeTaxonomyNode("node 1", { tenant_id: "tenant-1", actor_id: "user-1" });
      await listTaxonomyNodeRecords("node 1", { tenant_id: "tenant-1", limit: 25 });
      await listTaxonomyNodeRecordCounts("run 1", "tenant-1");

      const tenant = { tenant_id: "tenant-1" };
      expect(hub.listTaxonomyFields).toHaveBeenCalledWith({ client, query: tenant, throwOnError: true });
      expect(hub.createTaxonomyRun).toHaveBeenCalledWith({
        client,
        body: { ...taxonomyScope, field_label: "Question?", actor_id: "user-1" },
        throwOnError: true,
      });
      expect(hub.listTaxonomyRuns).toHaveBeenCalledWith({
        client,
        query: { ...taxonomyScope, limit: 5 },
        throwOnError: true,
      });
      expect(hub.getTaxonomyRun).toHaveBeenCalledWith({
        client,
        path: { run_id: "run 1" },
        query: tenant,
        throwOnError: true,
      });
      expect(hub.getActiveTaxonomyTree).toHaveBeenCalledWith({
        client,
        query: taxonomyScope,
        throwOnError: true,
      });
      expect(hub.getTaxonomyRunTree).toHaveBeenCalledWith({
        client,
        path: { run_id: "run 1" },
        query: tenant,
        throwOnError: true,
      });
      expect(hub.renameTaxonomyNode).toHaveBeenCalledWith({
        client,
        path: { node_id: "node 1" },
        body: { tenant_id: "tenant-1", actor_id: "user-1", label: "Renamed" },
        throwOnError: true,
      });
      expect(hub.removeTaxonomyNode).toHaveBeenCalledWith({
        client,
        path: { node_id: "node 1" },
        query: { tenant_id: "tenant-1", actor_id: "user-1" },
        throwOnError: true,
      });
      expect(hub.listTaxonomyNodeRecords).toHaveBeenCalledWith({
        client,
        path: { node_id: "node 1" },
        query: { tenant_id: "tenant-1", limit: 25 },
        throwOnError: true,
      });
      expect(hub.countTaxonomyNodeRecords).toHaveBeenCalledWith({
        client,
        path: { run_id: "run 1" },
        query: tenant,
        throwOnError: true,
      });
    });

    test("preserves an empty source_id in taxonomy scope (the no-source bucket)", async () => {
      useClient();
      vi.mocked(hub.getActiveTaxonomyTree).mockResolvedValue(resolved({ run: {}, root: null }));
      vi.mocked(hub.listTaxonomyRuns).mockResolvedValue(resolved({ data: [] }));

      const noSourceScope = { ...taxonomyScope, source_id: "" };
      await getActiveTaxonomyTree(noSourceScope);
      await listTaxonomyRuns({ ...noSourceScope, limit: 5 });

      // source_id="" must be forwarded (not dropped) — otherwise Hub reads it as "no source
      // filter" instead of "the unattributed bucket". See Hub PR #88; the wire side is pinned in
      // `hub-client.test.ts`.
      expect(hub.getActiveTaxonomyTree).toHaveBeenCalledWith(
        expect.objectContaining({ query: { ...taxonomyScope, source_id: "" } })
      );
      expect(hub.listTaxonomyRuns).toHaveBeenCalledWith(
        expect.objectContaining({ query: { ...taxonomyScope, source_id: "", limit: 5 } })
      );
    });

    test("maps taxonomy endpoint failures to HubResult errors", async () => {
      useClient();
      vi.mocked(hub.listTaxonomyFields).mockRejectedValue(new Error("taxonomy unavailable"));

      const result = await listTaxonomyFields("tenant-1");

      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({ status: 0, message: "taxonomy unavailable" });
    });

    test("logs a missing taxonomy run at debug, since it is polled", async () => {
      useClient();
      vi.mocked(hub.getTaxonomyRun).mockRejectedValue(apiError(404));

      const result = await getTaxonomyRun("run-1", "tenant-1");

      expect(result.error).toMatchObject({ status: 404 });
      expect(logger.debug).toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });
  });
});
