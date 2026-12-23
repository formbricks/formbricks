import type { ErrorEvent, EventHint } from "@sentry/nextjs";
import { beforeEach, describe, expect, test, vi } from "vitest";

const { init } = vi.hoisted(() => ({ init: vi.fn() }));

vi.mock("@sentry/nextjs", () => ({ init, nativeNodeFetchIntegration: vi.fn() }));
vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/constants", () => ({
  SENTRY_DSN: "http://abc@127.0.0.1:1/1",
  SENTRY_ENVIRONMENT: "test",
  SENTRY_RELEASE: "test",
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
});

type TSend = (event: ErrorEvent, hint: EventHint) => ErrorEvent | null;

describe.each([
  ["server", () => import("@/sentry.server.config")],
  ["edge", () => import("@/sentry.edge.config")],
])("the %s config", (_runtime, loadConfig) => {
  test.each(["beforeSend", "beforeSendTransaction"] as const)(
    "%s sends no setup proof or token",
    async (hook) => {
      await loadConfig();
      const options = init.mock.calls[0][0] as Record<typeof hook, TSend>;

      const sent = options[hook](
        {
          message: "failed",
          request: {
            headers: { cookie: "formbricks.setup_proof=proof-value" },
            data: '{"token":"token-value"}',
          },
        } as unknown as ErrorEvent,
        {}
      );

      expect(sent?.message).toBe("failed");
      expect(JSON.stringify(sent)).not.toMatch(/proof-value|token-value/);
    }
  );
});
