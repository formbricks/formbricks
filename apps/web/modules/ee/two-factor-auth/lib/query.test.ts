import { QueryClient } from "@tanstack/react-query";
import { describe, expect, test } from "vitest";
import { type TCachedTwoFactorStatus, answeredAt, twoFactorKeys, updateTwoFactorStatus } from "./query";

describe("twoFactorKeys", () => {
  test("the status lives under the module's prefix", () => {
    expect(twoFactorKeys.status()).toEqual(["two-factor", "status"]);
  });
});

describe("updateTwoFactorStatus", () => {
  test("sets the fields a response proved and keeps the others", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData<TCachedTwoFactorStatus>(twoFactorKeys.status(), {
      enabled: false,
      hasPendingSetup: true,
      readAt: 1_000,
    });

    updateTwoFactorStatus(queryClient, { enabled: true }, 5_000);

    expect(queryClient.getQueryData(twoFactorKeys.status())).toEqual({
      enabled: true,
      hasPendingSetup: true,
      readAt: 5_000,
    });
  });

  test("writes nothing when the response is older than the entry", () => {
    const queryClient = new QueryClient();
    const newer = { enabled: false, hasPendingSetup: false, readAt: 9_000 };
    queryClient.setQueryData<TCachedTwoFactorStatus>(twoFactorKeys.status(), newer);

    updateTwoFactorStatus(queryClient, { enabled: true, hasPendingSetup: true }, 5_000);

    expect(queryClient.getQueryData(twoFactorKeys.status())).toEqual(newer);
  });

  test("applies a response answered at the entry's readAt", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData<TCachedTwoFactorStatus>(twoFactorKeys.status(), {
      enabled: false,
      hasPendingSetup: false,
      readAt: 9_000,
    });

    updateTwoFactorStatus(queryClient, { enabled: true }, 9_000);

    expect(queryClient.getQueryData(twoFactorKeys.status())).toEqual({
      enabled: true,
      hasPendingSetup: false,
      readAt: 9_000,
    });
  });

  // No Date header (a proxy dropped it): the change is the newest thing this client knows of, and readAt
  // keeps ordering page reads.
  test("applies a response whose answer time is unknown, keeping readAt", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData<TCachedTwoFactorStatus>(twoFactorKeys.status(), {
      enabled: false,
      hasPendingSetup: false,
      readAt: 9_000,
    });

    updateTwoFactorStatus(queryClient, { enabled: true }, null);

    expect(queryClient.getQueryData(twoFactorKeys.status())).toEqual({
      enabled: true,
      hasPendingSetup: false,
      readAt: 9_000,
    });
  });

  test("writes nothing when the page never seeded the status", () => {
    const queryClient = new QueryClient();

    updateTwoFactorStatus(queryClient, { enabled: true }, 5_000);

    expect(queryClient.getQueryData(twoFactorKeys.status())).toBeUndefined();
  });
});

describe("answeredAt", () => {
  test("is the last millisecond of the second the server's Date header names", () => {
    const response = new Response(null, { headers: { Date: "Tue, 01 Dec 2026 12:00:05 GMT" } });
    expect(answeredAt(response)).toBe(Date.parse("2026-12-01T12:00:05.999Z"));
  });

  test("is unknown without a readable Date header: the browser's clock never stands in", () => {
    expect(answeredAt(new Response(null))).toBeNull();
    expect(answeredAt(new Response(null, { headers: { Date: "not a date" } }))).toBeNull();
  });
});
