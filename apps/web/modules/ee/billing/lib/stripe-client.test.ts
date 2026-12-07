import Stripe from "stripe";
import { afterEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  stripeConstructor: vi.fn(),
}));

vi.mock("stripe", () => ({
  default: mocks.stripeConstructor,
}));

vi.mock("@/lib/constants", () => ({
  STRIPE_API_VERSION: "2026-02-25.clover",
}));

const mockSecretKey = (key: string) => {
  vi.doMock("@/lib/env", () => ({
    env: {
      STRIPE_SECRET_KEY: key,
    },
  }));
};

// The SDK defaults are an 80 s timeout and 2 retries: up to four minutes for one call.
const BOUNDED_CONFIG = { apiVersion: "2026-02-25.clover", timeout: 10_000, maxNetworkRetries: 1 };

describe("stripe-client", () => {
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  test("returns null when no Stripe secret key is configured", async () => {
    mockSecretKey("");

    const { stripeClient } = await import("./stripe-client");

    expect(stripeClient).toBeNull();
    expect(mocks.stripeConstructor).not.toHaveBeenCalled();
  });

  test("creates the shared client with a bounded timeout and retry count", async () => {
    mockSecretKey("sk_test_123");

    const { stripeClient } = await import("./stripe-client");

    expect(stripeClient).toBeInstanceOf(Stripe);
    expect(mocks.stripeConstructor).toHaveBeenCalledWith("sk_test_123", BOUNDED_CONFIG);
  });

  test("createStripeClient builds every client with the same bounds", async () => {
    mockSecretKey("");

    const { createStripeClient } = await import("./stripe-client");
    const client = createStripeClient("sk_test_456");

    expect(client).toBeInstanceOf(Stripe);
    expect(mocks.stripeConstructor).toHaveBeenCalledWith("sk_test_456", BOUNDED_CONFIG);
  });
});
