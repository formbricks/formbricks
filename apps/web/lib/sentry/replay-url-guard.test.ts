import type { Event } from "@sentry/nextjs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createReplayUrlGuard, isReplayableUrl } from "./replay-url-guard";

const TOKEN = "q8Zk3vT1xN2yR5wP7mC4bA";
const ORIGIN = "https://app.example.com";
const APP_PAGE = `${ORIGIN}/workspaces/cm9zr4t2b000208l8h2m1aq3c/surveys`;
const CREDENTIAL_PAGE = `${ORIGIN}/invite?token=${TOKEN}`;

describe("isReplayableUrl", () => {
  test.each([
    APP_PAGE,
    `${APP_PAGE}?status=draft#top`,
    `${ORIGIN}/base/path/organizations/cm9zr4t2b000208l8h2m1aq3c/settings?tab=teams`,
    `${ORIGIN}/auth/login`,
    `${ORIGIN}/s/cm9zr4t2b000208l8h2m1aq3c`,
  ])("allows %s", (href) => {
    expect(isReplayableUrl(href)).toBe(true);
  });

  test.each([
    CREDENTIAL_PAGE,
    `${ORIGIN}/c/${TOKEN}`,
    `${ORIGIN}/base/i/${TOKEN}`,
    `${ORIGIN}/auth/login#${TOKEN}`,
    `${ORIGIN}/auth/login?callbackUrl=/workspaces/x/`,
    "not a url",
  ])("refuses %s", (href) => {
    expect(isReplayableUrl(href)).toBe(false);
  });
});

describe("createReplayUrlGuard", () => {
  const segment = (...urls: string[]) => ({ type: "replay_event", urls }) as unknown as Event;
  const guardOn = (href: string) => {
    vi.stubGlobal("location", { href });
    const onBlocked = vi.fn();
    return { onBlocked, guard: createReplayUrlGuard(onBlocked) };
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("passes a segment recorded on app pages", () => {
    const { guard, onBlocked } = guardOn(APP_PAGE);

    expect(guard(segment(APP_PAGE), {})).toEqual(segment(APP_PAGE));
    expect(onBlocked).not.toHaveBeenCalled();
  });

  test("drops a segment that visited a credential page and came back", () => {
    const { guard, onBlocked } = guardOn(APP_PAGE);

    expect(guard(segment(APP_PAGE, CREDENTIAL_PAGE, APP_PAGE), {})).toBeNull();
    expect(onBlocked).toHaveBeenCalledTimes(1);
  });

  test("drops a segment sent from a credential page it does not list", () => {
    const { guard, onBlocked } = guardOn(CREDENTIAL_PAGE);

    expect(guard(segment(), {})).toBeNull();
    expect(onBlocked).toHaveBeenCalledTimes(1);
  });

  test("keeps dropping after a block, and reports it once", () => {
    const { guard, onBlocked } = guardOn(APP_PAGE);
    guard(segment(CREDENTIAL_PAGE), {});

    expect(guard(segment(APP_PAGE), {})).toBeNull();
    expect(onBlocked).toHaveBeenCalledTimes(1);
  });

  test("leaves errors to beforeSend", () => {
    const { guard } = guardOn(CREDENTIAL_PAGE);
    const error = { message: "boom" } as Event;

    expect(guard(error, {})).toBe(error);
  });
});
