import { afterEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createStripeClient: vi.fn(),
}));

vi.mock("@/modules/ee/billing/lib/stripe-client", () => ({
  createStripeClient: mocks.createStripeClient,
}));

describe("getStripeClient", () => {
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  test("throws when no Stripe secret key is configured", async () => {
    vi.doMock("@/lib/env", () => ({ env: { STRIPE_SECRET_KEY: "" } }));

    const { getStripeClient } = await import("./stripe-client");

    expect(() => getStripeClient()).toThrow("Stripe is not enabled; STRIPE_SECRET_KEY is not set.");
    expect(mocks.createStripeClient).not.toHaveBeenCalled();
  });

  test("builds the client with the shared bounded factory", async () => {
    vi.doMock("@/lib/env", () => ({ env: { STRIPE_SECRET_KEY: "sk_test_123" } }));
    const client = { id: "bounded-client" };
    mocks.createStripeClient.mockReturnValue(client);

    const { getStripeClient } = await import("./stripe-client");

    expect(getStripeClient()).toBe(client);
    expect(mocks.createStripeClient).toHaveBeenCalledWith("sk_test_123");
  });
});
