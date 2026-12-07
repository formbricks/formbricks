import { createServer } from "node:http";
import { afterAll, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { createHubClient } from "@formbricks/hub";
import { resetDb } from "@/integration/reset-db";
import { fetchHubWithContextLimit } from "@/modules/hub/context-response-limit";
import { drainTaxonomyContextDeliveries } from "./context-delivery";

afterAll(resetDb);
test.each([
  { label: "extended-year numeric delay", header: "300000000000", expectedAt: null },
  { label: "overflowing numeric delay", header: "99999999999999999999999999999", expectedAt: null },
  {
    label: "first extended year",
    header: String(Math.ceil((Date.UTC(10000, 0, 1) - Date.now()) / 1000)),
    expectedAt: null,
  },
  { label: "last four-digit year", header: "Fri, 31 Dec 9999 23:59:59 GMT", expectedAt: 253402300799000 },
])("Retry-After $label survives the persisted timestamp read boundary", async ({ header, expectedAt }) => {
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
    // These huge numeric hints exceed the SDK internal wait window, so it returns its first response.
    expect(requests).toBe(1);
    const state = await prisma.taxonomyContextDelivery.findUniqueOrThrow({
      where: { feedbackDirectoryId: dataset.id },
    });
    if (expectedAt === null) {
      expect(state.nextAttemptAt.getTime() - before).toBeGreaterThanOrEqual(59_000);
      expect(state.nextAttemptAt.getTime() - Date.now()).toBeLessThanOrEqual(60_001);
    } else {
      expect(state.nextAttemptAt.getTime()).toBe(expectedAt);
    }
    expect(state).toMatchObject({ attempts: 1, leaseToken: null });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  }
});
