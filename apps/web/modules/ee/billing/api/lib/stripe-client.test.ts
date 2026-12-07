import Stripe from "stripe";
import { afterEach, describe, expect, test, vi } from "vitest";

// The SDK reads its request settings through these methods; its type declarations leave them out.
type TStripeRequestSettings = {
  getApiField: (key: "timeout") => number;
  getMaxNetworkRetries: () => number;
};

const mockEnv = (env: { STRIPE_SECRET_KEY?: string; STRIPE_WEBHOOK_SECRET?: string }) => {
  vi.doMock("@/lib/env", () => ({ env }));
};

describe("getStripeClient", () => {
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  test("throws when no Stripe secret key is configured", async () => {
    mockEnv({ STRIPE_SECRET_KEY: "" });

    const { getStripeClient } = await import("./stripe-client");

    expect(() => getStripeClient()).toThrow("Stripe is not enabled; STRIPE_SECRET_KEY is not set.");
  });

  test("returns a client whose requests time out and retry like the shared billing client", async () => {
    mockEnv({ STRIPE_SECRET_KEY: "sk_test_123" });

    const { getStripeClient } = await import("./stripe-client");
    const client = getStripeClient();
    const settings = client as unknown as TStripeRequestSettings;

    expect(client).toBeInstanceOf(Stripe);
    expect(settings.getApiField("timeout")).toBe(15_000);
    expect(settings.getMaxNetworkRetries()).toBe(1);
  });
});
