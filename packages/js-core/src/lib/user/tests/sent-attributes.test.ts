import { type Mock, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Config } from "@/lib/common/config";
import { JS_LOCAL_STORAGE_KEY } from "@/lib/common/constants";
import { tearDown } from "@/lib/common/setup";
import { setAttributes } from "@/lib/user/attribute";
import { UpdateQueue } from "@/lib/user/update-queue";
import type { TConfig } from "@/types/config";

// ENG-7954: the SDK remembers what it last sent and skips values that have not changed. These tests run
// the real queue, config and send path against an in-memory localStorage and a fetch spy, so "a page
// load" is a fresh Config and UpdateQueue reading the config the previous page stored.

vi.mock("@/lib/survey/prefetch", () => ({ prefetchSurveysScriptIfEligible: vi.fn() }));
vi.mock("@/lib/survey/no-code-action", () => ({ resetPageUrlCheck: vi.fn() }));
vi.mock("@/lib/survey/widget", () => ({ closeSurvey: vi.fn() }));

const APP_URL = "https://app.formbricks.test";
const WORKSPACE_ID = "ws_sent_attributes";
const USER_ID = "user_1";

const storage = new Map<string, string>();

const userState = (userId: string | null): TConfig["user"] => ({
  expiresAt: null,
  data: { userId, contactId: null, segments: [], displays: [], responses: [], lastDisplayAt: null },
});

const storedConfig = (userId: string | null): TConfig => ({
  workspaceId: WORKSPACE_ID,
  appUrl: APP_URL,
  workspace: {
    expiresAt: new Date(Date.now() + 60_000),
    data: {
      surveys: [],
      actionClasses: [],
      settings: {} as TConfig["workspace"]["data"]["settings"],
    },
  },
  user: userState(userId),
  filteredSurveys: [],
  status: { value: "success", expiresAt: null },
});

const okResponse = (userId: string): Response =>
  ({
    ok: true,
    json: () => Promise.resolve({ data: { state: userState(userId) } }),
  }) as unknown as Response;

const failedResponse = (): Response =>
  ({
    ok: false,
    status: 500,
    json: () => Promise.resolve({ code: "internal_server_error", message: "boom" }),
  }) as unknown as Response;

const fetchMock = vi.fn<typeof fetch>();

/** A new page: fresh singletons that read the config the previous page stored. */
const loadPage = (): void => {
  (Config as unknown as { instance: null }).instance = null;
  (UpdateQueue as unknown as { instance: null }).instance = null;
};

/** Calls `setAttributes` and lets the debounced send finish. */
const setAndFlush = async (attributes: Record<string, string | number | Date>): Promise<void> => {
  await setAttributes(attributes);
  await vi.runAllTimersAsync();
};

const sentPayloads = (): unknown[] =>
  fetchMock.mock.calls.map(([, init]) => JSON.parse((init?.body as string | undefined) ?? "null") as unknown);

describe("sending only changed attributes (ENG-7954)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    storage.clear();
    (localStorage.getItem as Mock).mockImplementation((key: string) => storage.get(key) ?? null);
    (localStorage.setItem as Mock).mockImplementation((key: string, value: string) => {
      storage.set(key, value);
    });
    (localStorage.removeItem as Mock).mockImplementation((key: string) => {
      storage.delete(key);
    });
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(okResponse(USER_ID));
    vi.stubGlobal("fetch", fetchMock);
    storage.set(JS_LOCAL_STORAGE_KEY, JSON.stringify(storedConfig(USER_ID)));
    loadPage();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("makes no request when the values equal the last successful send", async () => {
    await setAndFlush({ plan: "pro", seats: 5 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await setAndFlush({ plan: "pro", seats: 5 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("sends only the keys whose values changed", async () => {
    await setAndFlush({ plan: "pro", seats: 5, signupDate: new Date("2026-01-01T00:00:00.000Z") });
    await setAndFlush({ plan: "enterprise", seats: 5, signupDate: new Date("2026-01-01T00:00:00.000Z") });

    expect(sentPayloads()).toEqual([
      { userId: USER_ID, attributes: { plan: "pro", seats: 5, signupDate: "2026-01-01T00:00:00.000Z" } },
      { userId: USER_ID, attributes: { plan: "enterprise" } },
    ]);
  });

  test("a failed send leaves the record as it was, so the next call retries", async () => {
    await setAndFlush({ plan: "pro" });
    fetchMock.mockResolvedValueOnce(failedResponse());
    await setAndFlush({ plan: "enterprise" });
    await setAndFlush({ plan: "enterprise" });

    expect(sentPayloads()).toEqual([
      { userId: USER_ID, attributes: { plan: "pro" } },
      { userId: USER_ID, attributes: { plan: "enterprise" } },
      { userId: USER_ID, attributes: { plan: "enterprise" } },
    ]);
  });

  test("a value equal to the last send still goes out when a different value is queued for the key", async () => {
    await setAndFlush({ plan: "pro" });
    await setAttributes({ plan: "enterprise" });
    await setAttributes({ plan: "pro" });
    await vi.runAllTimersAsync();

    // "pro" equals the last send, but dropping it would leave "enterprise" queued and send that, so a
    // key already queued takes the new value whatever the record says.
    expect(sentPayloads().at(-1)).toEqual({ userId: USER_ID, attributes: { plan: "pro" } });
  });

  test("a stored config without the record sends everything", async () => {
    const legacy = storedConfig(USER_ID);
    expect(legacy).not.toHaveProperty("sentAttributes");
    storage.set(JS_LOCAL_STORAGE_KEY, JSON.stringify(legacy));
    loadPage();

    await setAndFlush({ plan: "pro", seats: 5 });

    expect(sentPayloads()).toEqual([{ userId: USER_ID, attributes: { plan: "pro", seats: 5 } }]);
  });

  test("the record survives a page load", async () => {
    await setAndFlush({ plan: "pro" });
    loadPage();
    await setAndFlush({ plan: "pro" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("a record for another user id does not suppress the send", async () => {
    const other = {
      ...storedConfig("user_2"),
      sentAttributes: { userId: USER_ID, attributes: { plan: "pro" } },
    };
    storage.set(JS_LOCAL_STORAGE_KEY, JSON.stringify(other));
    loadPage();
    fetchMock.mockResolvedValue(okResponse("user_2"));
    await setAndFlush({ plan: "pro" });

    expect(sentPayloads()).toEqual([{ userId: "user_2", attributes: { plan: "pro" } }]);
  });

  test("logout and a user switch clear the record (tearDown)", async () => {
    await setAndFlush({ plan: "pro" });
    expect(Config.getInstance().get().sentAttributes).toBeDefined();

    tearDown();

    expect(Config.getInstance().get().sentAttributes).toBeUndefined();
    const stored = JSON.parse(storage.get(JS_LOCAL_STORAGE_KEY) ?? "{}") as Partial<TConfig>;
    expect(stored).not.toHaveProperty("sentAttributes");
  });

  test("setEmail, setAttribute and setLanguage values go through the same check", async () => {
    // index.ts routes all three through `setAttributes` with a one-key object.
    await setAndFlush({ email: "a@example.com" });
    await setAndFlush({ language: "de" });
    await setAndFlush({ email: "a@example.com" });
    await setAndFlush({ language: "de" });

    expect(sentPayloads()).toEqual([
      { userId: USER_ID, attributes: { email: "a@example.com" } },
      { userId: USER_ID, attributes: { language: "de" } },
    ]);
  });

  test("a host that sets the same 10 attributes on each of 3 page loads sends one request", async () => {
    const attributes = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`attr${String(i)}`, `value${String(i)}`])
    );

    for (let page = 0; page < 3; page++) {
      loadPage();
      await setAndFlush(attributes);
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
