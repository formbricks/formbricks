import { createServer } from "node:http";
import { afterAll, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { createHubClient } from "@formbricks/hub";
import { resetDb } from "@/integration/reset-db";
import { fetchHubWithContextLimit } from "@/modules/hub/context-response-limit";
import { drainTaxonomyContextDeliveries } from "./context-delivery";

afterAll(resetDb);
test.each([
  ["non HTTP future date", "2099-12-31"],
  ["ISO future instant", "2099-01-01T00:00:00Z"],
  ["impossible future date", "Fri, 31 Feb 2099 00:00:00 GMT"],
  ["date outside PostgreSQL's past range", "-010000-01-01T00:00:00.000Z"],
])("invalid Retry-After %s remains absent consistently with the real SDK", async (_label, header) => {
  await resetDb();
  const org = await prisma.organization.create({ data: { name: "Retry sibling boundary" } });
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: org.id, name: "Dataset" },
  });
  let requests = 0;
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) {
      /* consume the dispatched request */
    }
    requests++;
    response.writeHead(503, { "Content-Type": "application/json", "Retry-After": header });
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing receiver address");
  const client = createHubClient({
    apiKey: "native-sibling-key",
    baseUrl: `http://127.0.0.1:${address.port}`,
    maxRetries: 1,
    fetch: fetchHubWithContextLimit,
  });
  try {
    const before = Date.now();
    await expect(drainTaxonomyContextDeliveries({ client })).resolves.toEqual({ delivered: 0, failed: 1 });
    // The SDK ignored the invalid hint and retried its idempotent request normally.
    expect(requests).toBe(2);
    const state = await prisma.taxonomyContextDelivery.findUniqueOrThrow({
      where: { feedbackDirectoryId: dataset.id },
    });
    expect(state.nextAttemptAt.getTime() - before).toBeGreaterThanOrEqual(59_000);
    expect(state.nextAttemptAt.getTime() - Date.now()).toBeLessThanOrEqual(60_001);
    expect(state).toMatchObject({ attempts: 1, leaseToken: null });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  }
});
