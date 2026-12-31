import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ok } from "@formbricks/types/error-handlers";
import { resolveClientApiIds } from "@/lib/utils/resolve-client-id";
import { checkRateLimit } from "@/modules/core/rate-limit/rate-limit";
import { POST as postDisplay } from "./displays/route";
import { POST as postResponse } from "./responses/route";

const flags = vi.hoisted(() => ({ envoy: false }));

vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  get ENVOY_RATE_LIMITING_ENABLED() {
    return flags.envoy;
  },
}));
vi.mock("@/lib/utils/resolve-client-id", () => ({ resolveClientApiIds: vi.fn() }));
vi.mock("@/modules/core/rate-limit/rate-limit", () => ({ checkRateLimit: vi.fn() }));

describe.each([
  { resource: "responses", post: postResponse },
  { resource: "displays", post: postDisplay },
])("POST /api/v2/client/[workspaceId]/$resource", ({ resource, post }) => {
  const workspaceId = "lygo31gfsexlr4lh6rq8dxyl";
  const submit = () =>
    post(new NextRequest(`https://api.test/api/v2/client/${workspaceId}/${resource}`, { method: "POST" }), {
      params: Promise.resolve({ workspaceId }),
    });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(resolveClientApiIds).mockResolvedValue(null);
    vi.mocked(checkRateLimit).mockResolvedValue(ok({ allowed: false, retryAfter: 12 }));
  });

  test("returns 429 before workspace lookup when the shared client IP budget is exhausted", async () => {
    flags.envoy = false;
    const response = await submit();

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("12");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(await response.json()).toMatchObject({ code: "too_many_requests" });
    expect(checkRateLimit).toHaveBeenCalledWith(
      { namespace: "api:client", interval: 60, allowedPerInterval: 100 },
      expect.any(String)
    );
    expect(resolveClientApiIds).not.toHaveBeenCalled();
  });

  test("reaches the workspace lookup without counting a POST covered by Envoy", async () => {
    flags.envoy = true;
    const response = await submit();

    expect(response.status).toBe(404);
    expect(checkRateLimit).not.toHaveBeenCalled();
  });
});
