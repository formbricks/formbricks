import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { webhookHandler } from "@/modules/ee/billing/api/lib/stripe-webhook";
import { POST } from "./route";

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ "stripe-signature": "t=1,v1=signature" })),
}));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock("@/modules/ee/billing/api/lib/stripe-webhook", () => ({ webhookHandler: vi.fn() }));

const post = () =>
  POST(new Request("https://app.formbricks.test/api/billing/stripe-webhook", { method: "POST", body: "{}" }));

describe("Stripe webhook route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("answers a failed handler's message with its status, and logs it", async () => {
    vi.mocked(webhookHandler).mockResolvedValue({ status: 400, message: "Webhook Error: bad signature" });

    const response = await post();

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: "Webhook Error: bad signature" });
    expect(logger.error).toHaveBeenCalledWith(
      "Webhook handler failed with status 400: Webhook Error: bad signature"
    );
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
  });
});
