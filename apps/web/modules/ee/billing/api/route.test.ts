import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { webhookHandler } from "@/modules/ee/billing/api/lib/stripe-webhook";
import { POST } from "./route";

vi.mock("next/headers", () => ({
  // The route runs inside the scope of its request, so the host's ambient headers must not be read.
  headers: vi.fn(() => Promise.resolve(new Headers({ "stripe-signature": "t=1,v1=host-ambient" }))),
}));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock("@/modules/ee/billing/api/lib/stripe-webhook", () => ({ webhookHandler: vi.fn() }));

const post = () =>
  POST(
    new Request("https://app.formbricks.test/api/billing/stripe-webhook", {
      method: "POST",
      body: "{}",
      headers: { "stripe-signature": "t=1,v1=signature" },
    })
  );

describe("Stripe webhook route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("answers a failed handler's message with its status and only logs the status", async () => {
    vi.mocked(webhookHandler).mockResolvedValue({ status: 400, message: "Webhook Error: bad signature" });

    const response = await post();

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: "Webhook Error: bad signature" });
    expect(logger.error).toHaveBeenCalledExactlyOnceWith({ status: 400 }, "Stripe webhook handler failed");
  });

  test("falls back to a generic message when a failed handler answers no text", async () => {
    vi.mocked(webhookHandler).mockResolvedValue({ status: 500, message: "" });

    const response = await post();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "Webhook processing error" });
  });

  test("answers a successful handler's payload", async () => {
    vi.mocked(webhookHandler).mockResolvedValue({ status: 200, message: { received: true } });

    const response = await post();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
    // The signature is the one this request sent, not the host's ambient one.
    expect(webhookHandler).toHaveBeenCalledWith("{}", "t=1,v1=signature");
  });
});
