import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { generateStandardWebhookSignature } from "@/lib/crypto";
import {
  createPinnedDispatcher,
  validateAndResolveWebhookUrl,
  validateWebhookUrl,
} from "@/lib/utils/validate-webhook-url";
import { getTranslate } from "@/lingodotdev/server";
import { isDiscordWebhook } from "@/modules/integrations/webhooks/lib/utils";
import { getWebhooks, testEndpoint, updateWebhook } from "./webhook";

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    webhook: {
      create: vi.fn(),
      delete: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
  },
}));

const constantsMock = vi.hoisted(() => ({ dangerouslyAllow: false }));

vi.mock("@/lib/constants", () => ({
  get DANGEROUSLY_ALLOW_WEBHOOK_INTERNAL_URLS() {
    return constantsMock.dangerouslyAllow;
  },
  WEBHOOK_DELIVERY_TIMEOUT_MS: 5000,
}));

vi.mock("@/lib/crypto", () => ({
  generateStandardWebhookSignature: vi.fn(() => "signed-payload"),
  generateWebhookSecret: vi.fn(() => "generated-secret"),
}));

vi.mock("@/lib/utils/validate-webhook-url", () => ({
  validateWebhookUrl: vi.fn(() => Promise.resolve(undefined)),
  validateAndResolveWebhookUrl: vi.fn(() => Promise.resolve({ ip: "93.184.216.34", family: 4 })),
  createPinnedDispatcher: vi.fn(() => ({
    __pinned: true,
    close: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock("@/lingodotdev/server", () => ({
  getTranslate: vi.fn(() => Promise.resolve((key: string) => key)),
}));

vi.mock("@/modules/integrations/webhooks/lib/utils", () => ({
  isDiscordWebhook: vi.fn(() => false),
}));

vi.mock("uuid", () => ({
  v7: vi.fn(() => "webhook-message-id"),
}));

describe("testEndpoint", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    constantsMock.dangerouslyAllow = false;
    vi.mocked(generateStandardWebhookSignature).mockReturnValue("signed-payload");
    vi.mocked(validateWebhookUrl).mockResolvedValue(undefined);
    vi.mocked(validateAndResolveWebhookUrl).mockResolvedValue({ ip: "93.184.216.34", family: 4 });
    vi.mocked(createPinnedDispatcher).mockReturnValue({
      __pinned: true,
      close: vi.fn().mockResolvedValue(undefined),
      destroy: vi.fn().mockResolvedValue(undefined),
    } as never);
    vi.mocked(getTranslate).mockResolvedValue(
      ((key: string) => key) as Awaited<ReturnType<typeof getTranslate>>
    );
    vi.mocked(isDiscordWebhook).mockReturnValue(false);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test.each([
    [500, "workspace.integrations.webhooks.endpoint_internal_server_error"],
    [404, "workspace.integrations.webhooks.endpoint_not_found_error"],
    [405, "workspace.integrations.webhooks.endpoint_method_not_allowed_error"],
    [502, "workspace.integrations.webhooks.endpoint_bad_gateway_error"],
    [503, "workspace.integrations.webhooks.endpoint_service_unavailable_error"],
    [504, "workspace.integrations.webhooks.endpoint_gateway_timeout_error"],
  ])("throws a translated InvalidInputError for blocked status %s", async (statusCode, messageKey) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        status: statusCode,
      })
    );

    await expect(testEndpoint("https://example.com/webhook", "secret")).rejects.toThrow(
      new InvalidInputError(messageKey)
    );

    expect(validateAndResolveWebhookUrl).toHaveBeenCalledWith("https://example.com/webhook");
    expect(generateStandardWebhookSignature).toHaveBeenCalled();
    expect(getTranslate).toHaveBeenCalled();
  });

  test.each([301, 302, 303, 307, 308])(
    "rejects %s redirects to prevent SSRF via redirect",
    async (statusCode) => {
      const fetchMock = vi.fn().mockResolvedValue({ status: statusCode });
      vi.stubGlobal("fetch", fetchMock);

      await expect(testEndpoint("https://example.com/webhook")).rejects.toThrow(
        "Webhook endpoint returned a redirect, which is not allowed"
      );

      expect(fetchMock).toHaveBeenCalledWith(
        "https://example.com/webhook",
        expect.objectContaining({ redirect: "manual" })
      );
    }
  );

  test("follows redirects when DANGEROUSLY_ALLOW_WEBHOOK_INTERNAL_URLS is enabled", async () => {
    constantsMock.dangerouslyAllow = true;
    const fetchMock = vi.fn().mockResolvedValue({ status: 200 });
    vi.stubGlobal("fetch", fetchMock);

    await expect(testEndpoint("https://example.com/webhook")).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.com/webhook",
      expect.objectContaining({ redirect: "follow" })
    );
  });

  test("allows non-blocked non-2xx statuses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        status: 418,
      })
    );

    await expect(testEndpoint("https://example.com/webhook")).resolves.toBe(true);
    expect(getTranslate).not.toHaveBeenCalled();
  });

  test("rejects Discord webhooks before sending the request", async () => {
    vi.mocked(isDiscordWebhook).mockReturnValue(true);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(testEndpoint("https://discord.com/api/webhooks/123")).rejects.toThrow(
      "Discord webhooks are currently not supported."
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("throws a timeout error when the request is aborted", async () => {
    vi.useFakeTimers();

    vi.stubGlobal(
      "fetch",
      vi.fn((_url, init) => {
        const signal = init?.signal as AbortSignal;

        return new Promise((_, reject) => {
          signal.addEventListener("abort", () => {
            const abortError = new Error("The operation was aborted");
            abortError.name = "AbortError";
            reject(abortError);
          });
        });
      })
    );

    const requestPromise = testEndpoint("https://example.com/webhook");
    // eslint-disable-next-line vitest/valid-expect -- awaited below, once the fake timers have fired the rejection
    const assertion = expect(requestPromise).rejects.toThrow("Request timed out after 5 seconds");

    await vi.advanceTimersByTimeAsync(5000);

    await assertion;
  });

  test("wraps unexpected fetch errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("socket hang up")))
    );

    await expect(testEndpoint("https://example.com/webhook")).rejects.toThrow(
      "Error while fetching the URL: socket hang up"
    );
  });
});

describe("getWebhooks", () => {
  test("never returns the signing secret, only whether one is set", async () => {
    vi.mocked(prisma.webhook.findMany).mockResolvedValue([
      { id: "w1", name: "a", secret: "whsec_top_secret" },
      { id: "w2", name: "b", secret: null },
    ] as never);

    const result = await getWebhooks("cjld2cjxh0000qzrmn831i7rn");

    expect(JSON.stringify(result)).not.toContain("whsec_top_secret");
    expect(result.map((w) => "secret" in w)).toEqual([false, false]);
    expect(result.map((w) => w.hasSecret)).toEqual([true, false]);
  });
});

describe("updateWebhook (ENG-7147)", () => {
  const tx = { $queryRaw: vi.fn(), webhook: { update: vi.fn() } };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(prisma.$transaction).mockImplementation((async (run: (t: typeof tx) => Promise<unknown>) =>
      run(tx)) as never);
  });

  test("hands the guard the row read under the lock, then writes through the same transaction", async () => {
    tx.$queryRaw.mockResolvedValue([{ workspaceId: "ws1", surveyIds: ["kept"] }]);
    const guard = vi.fn().mockResolvedValue(undefined);

    await expect(updateWebhook("wh1", { surveyIds: ["kept", "added"] }, guard)).resolves.toBe(true);

    expect(guard).toHaveBeenCalledWith(tx, { workspaceId: "ws1", surveyIds: ["kept"] });
    expect(tx.webhook.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "wh1" },
        data: expect.objectContaining({ surveyIds: ["kept", "added"] }),
      })
    );
    expect(prisma.webhook.update).not.toHaveBeenCalled();
  });

  test("writes nothing when the guard refuses", async () => {
    tx.$queryRaw.mockResolvedValue([{ workspaceId: "ws1", surveyIds: [] }]);
    const refusal = new ResourceNotFoundError("Survey", null);

    await expect(
      updateWebhook("wh1", { surveyIds: ["foreign"] }, async () => Promise.reject(refusal))
    ).rejects.toBe(refusal);
    expect(tx.webhook.update).not.toHaveBeenCalled();
  });

  test("answers a webhook deleted before the lock as not found, without writing", async () => {
    tx.$queryRaw.mockResolvedValue([]);
    const guard = vi.fn();

    await expect(updateWebhook("wh1", { surveyIds: [] }, guard)).rejects.toBeInstanceOf(
      ResourceNotFoundError
    );
    expect(guard).not.toHaveBeenCalled();
    expect(tx.webhook.update).not.toHaveBeenCalled();
  });
});
