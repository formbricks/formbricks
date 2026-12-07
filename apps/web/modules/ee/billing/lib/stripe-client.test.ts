import Stripe from "stripe";
import { afterEach, describe, expect, test, vi } from "vitest";

// The SDK reads its request settings through these methods; its type declarations leave them out.
type TStripeRequestSettings = {
  getApiField: (key: "timeout") => number;
  getMaxNetworkRetries: () => number;
};

const readRequestSettings = (client: Stripe) => {
  const settings = client as unknown as TStripeRequestSettings;
  return { timeout: settings.getApiField("timeout"), maxNetworkRetries: settings.getMaxNetworkRetries() };
};

describe("stripe-client", () => {
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  test("returns null when no Stripe secret key is configured", async () => {
    vi.doMock("@/lib/constants", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/lib/constants")>();
      return actual;
    });
    vi.doMock("@/lib/env", () => ({
      env: {
        STRIPE_SECRET_KEY: "",
      },
    }));

    const { stripeClient } = await import("./stripe-client");

    expect(stripeClient).toBeNull();
  });

  test("creates a Stripe client when secret key exists", async () => {
    vi.doMock("@/lib/constants", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/lib/constants")>();
      return actual;
    });
    vi.doMock("@/lib/env", () => ({
      env: {
        STRIPE_SECRET_KEY: "sk_test_123",
      },
    }));

    const { stripeClient } = await import("./stripe-client");

    expect(stripeClient).toBeInstanceOf(Stripe);
  });

  test("bounds every request so a slow Stripe cannot hold a billing path for minutes", async () => {
    vi.doMock("@/lib/constants", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/lib/constants")>();
      return actual;
    });
    vi.doMock("@/lib/env", () => ({
      env: {
        STRIPE_SECRET_KEY: "sk_test_123",
      },
    }));

    const { stripeClient, createStripeClient, STRIPE_REQUEST_TIMEOUT_MS, STRIPE_MAX_NETWORK_RETRIES } =
      await import("./stripe-client");

    expect(STRIPE_REQUEST_TIMEOUT_MS).toBe(15_000);
    expect(STRIPE_MAX_NETWORK_RETRIES).toBe(1);
    // The SDK defaults are an 80 s timeout and 2 retries: up to four minutes for one call.
    expect(readRequestSettings(stripeClient!)).toEqual({ timeout: 15_000, maxNetworkRetries: 1 });
    expect(readRequestSettings(createStripeClient("sk_test_456"))).toEqual({
      timeout: 15_000,
      maxNetworkRetries: 1,
    });
  });
});
