// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { isRequestAllowedForDomain } from "./domain-routing";
import * as domainUtils from "./domain-utils";

const mockEnv = vi.hoisted(() => ({ PUBLIC_URL: undefined as string | undefined }));
vi.mock("@/lib/env", () => ({ env: mockEnv }));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn() } }));

const from = (host: string) => ({ headers: new Headers({ host }) });

describe("the domain gate of both fronts", () => {
  beforeEach(() => {
    mockEnv.PUBLIC_URL = "https://surveys.example.com";
    vi.restoreAllMocks();
  });

  test("allows every route when no public domain is configured", () => {
    mockEnv.PUBLIC_URL = undefined;

    expect(isRequestAllowedForDomain("/api/v3/surveys", from("surveys.example.com"))).toBe(true);
  });

  test("keeps management routes off the public domain and serves them on the admin domain", () => {
    expect(isRequestAllowedForDomain("/api/v3/surveys", from("surveys.example.com"))).toBe(false);
    expect(isRequestAllowedForDomain("/api/v3/surveys", from("app.example.com"))).toBe(true);
    expect(isRequestAllowedForDomain("/api/v1/client/ws/environment", from("surveys.example.com"))).toBe(
      true
    );
  });

  test("refuses the request and logs when the check itself fails", () => {
    vi.spyOn(domainUtils, "isRequestFromPublicDomain").mockImplementation(() => {
      throw new Error("bad host");
    });

    expect(isRequestAllowedForDomain("/api/v1/client/ws/environment", from("surveys.example.com"))).toBe(
      false
    );
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
