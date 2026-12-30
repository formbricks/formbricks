import { beforeEach, describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";

// ReDoS hardening (ENG-8667): the unauthenticated creative-events handler must run the IP rate limit
// before it hands the attacker-controlled User-Agent to ua-parser-js' isBot(). These tests pin that
// order so the parse can never be reached ahead of the rate limit again.

const isBot = vi.fn<(ua: string) => boolean>();
const applyIPRateLimit = vi.fn<() => Promise<void>>();
const parseJsonBodyWithLimit = vi.fn();
const incrementCreativeCounters = vi.fn();

vi.mock("ua-parser-js/bot-detection", () => ({ isBot }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyIPRateLimit }));
vi.mock("@/modules/core/rate-limit/rate-limit-configs", () => ({
  rateLimitConfigs: {
    api: {
      clientCreativeEvents: { identifier: "test", namespace: "test", windowSize: 60, maxRequests: 100 },
    },
  },
}));
vi.mock("@/app/lib/api/request-body", () => ({ parseJsonBodyWithLimit }));
vi.mock("./counters", () => ({ incrementCreativeCounters }));
vi.mock("@/lib/cache", () => ({ cache: { withCache: vi.fn((fn: () => unknown) => fn()) } }));
vi.mock("@formbricks/cache", () => ({
  createCacheKey: { workspace: { creativeIds: () => "key" } },
}));
vi.mock("@/lib/utils/resolve-client-id", () => ({ findWorkspaceByIdOrLegacyEnvId: vi.fn() }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsCreativesEnabled: vi.fn() }));
vi.mock("@formbricks/database", () => ({ prisma: { creative: { findMany: vi.fn() } } }));

const { countCreativeEvents } = await import("./client-events");

const VALID_WORKSPACE_ID = "clseedworkspace000000000";
const BENIGN_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36";

const makeRequest = (ua: string | null): Request =>
  new Request("http://localhost/api/v2/client/ws/creatives/events", {
    method: "POST",
    headers: ua === null ? {} : { "user-agent": ua },
    body: "{}",
  });

describe("countCreativeEvents – ReDoS hardening (User-Agent parsed after the rate limit)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    applyIPRateLimit.mockResolvedValue(undefined);
    isBot.mockReturnValue(false);
    parseJsonBodyWithLimit.mockResolvedValue(null); // handler drops a non-matching body after the gate
  });

  test("does not parse the User-Agent when the IP rate limit rejects the request", async () => {
    applyIPRateLimit.mockRejectedValueOnce(new TooManyRequestsError("rate limited"));

    await expect(countCreativeEvents(makeRequest(BENIGN_UA), VALID_WORKSPACE_ID)).resolves.toBeUndefined();

    expect(applyIPRateLimit).toHaveBeenCalledTimes(1);
    expect(isBot).not.toHaveBeenCalled(); // the ReDoS-prone parse is never reached for a throttled flood
  });

  test("applies the IP rate limit before calling isBot()", async () => {
    isBot.mockReturnValue(true); // treat as a bot so the handler returns right after the parse

    await countCreativeEvents(makeRequest(BENIGN_UA), VALID_WORKSPACE_ID);

    expect(applyIPRateLimit).toHaveBeenCalledTimes(1);
    expect(isBot).toHaveBeenCalledTimes(1);
    expect(applyIPRateLimit.mock.invocationCallOrder[0]).toBeLessThan(isBot.mock.invocationCallOrder[0]);
  });

  test("still drops bots (now inside the rate limit) without counting", async () => {
    isBot.mockReturnValue(true);

    await countCreativeEvents(
      makeRequest("Googlebot/2.1 (+http://www.google.com/bot.html)"),
      VALID_WORKSPACE_ID
    );

    expect(isBot).toHaveBeenCalledTimes(1);
    expect(parseJsonBodyWithLimit).not.toHaveBeenCalled();
    expect(incrementCreativeCounters).not.toHaveBeenCalled();
  });

  test("skips a request with no User-Agent before touching the rate limit or the parser", async () => {
    await countCreativeEvents(makeRequest(null), VALID_WORKSPACE_ID);

    expect(applyIPRateLimit).not.toHaveBeenCalled();
    expect(isBot).not.toHaveBeenCalled();
  });

  test("rejects an invalid workspace id before the rate limit and the parser", async () => {
    await countCreativeEvents(makeRequest(BENIGN_UA), "not a cuid");

    expect(applyIPRateLimit).not.toHaveBeenCalled();
    expect(isBot).not.toHaveBeenCalled();
  });
});
