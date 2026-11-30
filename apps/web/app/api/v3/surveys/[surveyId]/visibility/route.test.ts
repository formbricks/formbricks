import { describe, expect, test, vi } from "vitest";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import "./route";

const captured = vi.hoisted(() => ({ configs: [] as Record<string, unknown>[] }));

vi.mock("server-only", () => ({}));
vi.mock("@/app/api/v3/lib/api-wrapper", () => ({
  withV3ApiWrapper: (config: Record<string, unknown>) => {
    captured.configs.push(config);
    return config;
  },
}));
vi.mock("../../visibility/operations", () => ({
  changeV3SurveyVisibility: vi.fn(),
  getV3SurveyVisibility: vi.fn(),
}));

describe("visibility route rate limiting", () => {
  // Charged by the wrapper, before parsing, so a malformed request spends it too; it replaces the general v3
  // budget. `set_survey_visibility` charges the same budget itself, since an MCP call never passes here.
  test("a change spends the visibility budget, in place of the general v3 one", () => {
    const post = captured.configs.find((config) => config.action === "visibilityChanged");

    expect(post).toMatchObject({ customRateLimitConfig: rateLimitConfigs.api.v3SurveyVisibility });
    expect(post).not.toHaveProperty("rateLimit");
  });

  test("a read keeps the wrapper's default budget", () => {
    const get = captured.configs.find((config) => config.action !== "visibilityChanged");

    expect(get).toBeDefined();
    expect(get).not.toHaveProperty("customRateLimitConfig");
    expect(get).not.toHaveProperty("rateLimit");
  });
});
