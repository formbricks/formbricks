import { QueryClient } from "@tanstack/react-query";
import { describe, expect, test } from "vitest";
import { type TTwoFactorStatus, twoFactorKeys, updateTwoFactorStatus } from "./query";

describe("twoFactorKeys", () => {
  test("the status lives under the module's prefix", () => {
    expect(twoFactorKeys.status()).toEqual(["two-factor", "status"]);
  });
});

describe("updateTwoFactorStatus", () => {
  test("sets the fields a response proved and keeps the others", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData<TTwoFactorStatus>(twoFactorKeys.status(), {
      enabled: false,
      hasPendingSetup: true,
    });

    updateTwoFactorStatus(queryClient, { enabled: true });

    expect(queryClient.getQueryData(twoFactorKeys.status())).toEqual({
      enabled: true,
      hasPendingSetup: true,
    });
  });

  test("writes nothing when the page never seeded the status", () => {
    const queryClient = new QueryClient();

    updateTwoFactorStatus(queryClient, { enabled: true });

    expect(queryClient.getQueryData(twoFactorKeys.status())).toBeUndefined();
  });
});
