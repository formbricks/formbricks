import { beforeEach, describe, expect, test, vi } from "vitest";
import { getPostHogFeatureFlag } from "@/lib/posthog/get-feature-flag";
import { getFeaturedTemplatesVariant } from "./featured-templates-variant";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/posthog/get-feature-flag", () => ({ getPostHogFeatureFlag: vi.fn() }));

describe("getFeaturedTemplatesVariant", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("reads the survey-list experiment flag through the cache", async () => {
    vi.mocked(getPostHogFeatureFlag).mockResolvedValue("test");

    await expect(getFeaturedTemplatesVariant("user123")).resolves.toBe("test");

    expect(getPostHogFeatureFlag).toHaveBeenCalledWith(
      "user123",
      "a-b_surveys_featured-templates-create-with-ai",
      undefined,
      { cache: true }
    );
  });
});
