import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import * as Sentry from "@sentry/nextjs";
import { once } from "node:events";
import { type IncomingHttpHeaders, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, vi } from "vitest";
import { nodeAutoInstrumentationConfig } from "@/instrumentation-node-config";
import { sendWorkflowHttpRequest } from "@/modules/ee/workflows/lib/http-request/send-http-request";
import { sendSignedWebhookRequest } from "@/modules/integrations/webhooks/lib/send-signed-webhook";

vi.mock("@/lib/constants", () => ({
  ALLOW_WORKFLOW_PLAIN_HTTP: true,
  WORKFLOW_ALLOW_INTERNAL_URLS: true,
  DANGEROUSLY_ALLOW_WEBHOOK_INTERNAL_URLS: true,
  WEBHOOK_DELIVERY_TIMEOUT_MS: 5000,
  ENCRYPTION_KEY: "unused",
  SENTRY_DSN: "http://abc@127.0.0.1:1/1",
  SENTRY_ENVIRONMENT: "test",
  SENTRY_RELEASE: "test",
}));

test("workflow requests and webhook deliveries keep configured headers without propagating internal traces", async () => {
  const received: IncomingHttpHeaders[] = [];
  const server = createServer((req, res) => {
    received.push(req.headers);
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/anything`;

  vi.stubEnv("OTEL_NODE_ENABLED_INSTRUMENTATIONS", "undici");
  const sdk = new NodeSDK({
    autoDetectResources: false,
    metricReaders: [],
    logRecordProcessors: [],
    instrumentations: getNodeAutoInstrumentations(nodeAutoInstrumentationConfig),
    traceExporter: new InMemorySpanExporter(),
  });
  try {
    sdk.start();
    await import("@/sentry.server.config");
    await sendWorkflowHttpRequest(
      { method: "GET", url, headers: { "X-Probe": "configured" } },
      { retries: 0 }
    );
    await sendSignedWebhookRequest({ url, body: "{}", messageId: "delivery" });
    // A normal fetch to the same host proves that both injectors are active and still work.
    await fetch(url);

    const [step, webhook, control] = received;
    const traceHeaders = ["baggage", "sentry-trace", "traceparent"];
    expect(Object.keys(control)).toEqual(expect.arrayContaining(traceHeaders));
    expect(step["x-probe"]).toBe("configured");
    expect(webhook["webhook-id"]).toBe("delivery");
    for (const name of traceHeaders) {
      expect.soft(step).not.toHaveProperty(name);
      expect.soft(webhook).not.toHaveProperty(name);
    }
  } finally {
    server.close();
    await Sentry.close();
    await sdk.shutdown();
    vi.unstubAllEnvs();
  }
});
