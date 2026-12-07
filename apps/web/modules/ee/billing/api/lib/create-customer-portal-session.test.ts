import { beforeEach, describe, expect, test, vi } from "vitest";
import { createCustomerPortalSession } from "./create-customer-portal-session";

const mocks = vi.hoisted(() => ({
  stripeConstructor: vi.fn(),
  billingPortalSessionsCreate: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  env: {
    STRIPE_SECRET_KEY: "sk_test_123",
  },
}));

vi.mock("stripe", () => ({
  default: class MockStripe {
    billingPortal = {
      sessions: {
        create: mocks.billingPortalSessionsCreate,
      },
    };

    constructor(key: string, config: unknown) {
      mocks.stripeConstructor(key, config);
    }
  },
}));

describe("createCustomerPortalSession", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.billingPortalSessionsCreate.mockResolvedValue({ url: "https://billing.stripe.test/session" });
  });

  test("returns the portal URL for the customer", async () => {
    const url = await createCustomerPortalSession("cus_1", "https://app.formbricks.com/billing");

    expect(url).toBe("https://billing.stripe.test/session");
    expect(mocks.billingPortalSessionsCreate).toHaveBeenCalledWith({
      customer: "cus_1",
      return_url: "https://app.formbricks.com/billing",
    });
  });

  test("calls Stripe with a bounded request timeout and retry count", async () => {
    await createCustomerPortalSession("cus_1", "https://app.formbricks.com/billing");

    expect(mocks.stripeConstructor).toHaveBeenCalledWith(
      "sk_test_123",
      expect.objectContaining({ timeout: 15_000, maxNetworkRetries: 1 })
    );
  });
});
