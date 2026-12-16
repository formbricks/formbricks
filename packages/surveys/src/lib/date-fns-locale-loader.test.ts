import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getDateFnsLocale } from "@formbricks/survey-ui";
import {
  DATE_FNS_LOCALE_TIMEOUT_MS,
  hasDateFnsLocaleSettled,
  loadDateFnsLocale,
  setDateFnsLocaleBaseUrl,
} from "./date-fns-locale-loader";

// Only English is bundled (ENG-7994); every other date-fns locale is an ES module beside the renderer,
// imported when a survey language needs it. The registry it fills is module-global, so each test uses
// locales no other test loads.
type TLocale = ReturnType<typeof getDateFnsLocale>;
const fakeLocale = (code: string) => ({ code }) as TLocale;

const appUrl = "https://app.formbricks.com";
type TImportLocale = NonNullable<Parameters<typeof loadDateFnsLocale>[1]>;
let importLocale: ReturnType<typeof vi.fn<TImportLocale>>;

const requestedUrls = (): string[] => importLocale.mock.calls.map((call) => call[0]);

beforeEach(() => {
  setDateFnsLocaleBaseUrl(appUrl);
  importLocale = vi.fn<TImportLocale>(async (url) => {
    const key = /\/([A-Za-z]+)\.js\?v=/.exec(url)?.[1] ?? "unknown";
    return { default: fakeLocale(key) };
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("loadDateFnsLocale", () => {
  test.each([
    ["de-AT", "de"],
    ["pt-BR", "ptBR"],
    ["pt-PT", "pt"],
    ["zh-Hans", "zhCN"],
    ["zh-Hant", "zhTW"],
  ])("%s imports %s.js from the deployment's appUrl, cache-busted", async (code, key) => {
    expect(hasDateFnsLocaleSettled(code)).toBe(false);

    await loadDateFnsLocale(code, importLocale);

    expect(requestedUrls()).toHaveLength(1);
    expect(requestedUrls()[0]).toMatch(
      new RegExp(String.raw`^${appUrl}/js/date-fns-locales/${key}\.js\?v=.+`)
    );
    expect(getDateFnsLocale(code).code).toBe(key);
    expect(hasDateFnsLocaleSettled(code)).toBe(true);
  });

  test("English, its variants and unknown codes never cost a request", async () => {
    await loadDateFnsLocale("en-US", importLocale);
    await loadDateFnsLocale("en-GB", importLocale);
    await loadDateFnsLocale("xx-XX", importLocale);

    expect(importLocale).not.toHaveBeenCalled();
    expect(hasDateFnsLocaleSettled("en-GB")).toBe(true);
    expect(getDateFnsLocale("xx-XX").code).toBe("en-US");
  });

  test("concurrent and repeat asks for one locale share a single import", async () => {
    await Promise.all([loadDateFnsLocale("fr", importLocale), loadDateFnsLocale("fr-BE", importLocale)]);
    await loadDateFnsLocale("fr-FR", importLocale);

    expect(importLocale).toHaveBeenCalledTimes(1);
  });

  test("a failed import falls back to English without rejecting, and a later ask retries", async () => {
    importLocale.mockRejectedValueOnce(new Error("blocked"));

    await expect(loadDateFnsLocale("ja", importLocale)).resolves.toBeUndefined();
    expect(getDateFnsLocale("ja").code).toBe("en-US");
    // Settled: the survey renders in English instead of waiting.
    expect(hasDateFnsLocaleSettled("ja")).toBe(true);

    await loadDateFnsLocale("ja", importLocale);
    expect(importLocale).toHaveBeenCalledTimes(2);
    expect(getDateFnsLocale("ja").code).toBe("ja");
  });

  test("a file without a default export falls back to English", async () => {
    importLocale.mockResolvedValueOnce({});

    await loadDateFnsLocale("ro", importLocale);

    expect(getDateFnsLocale("ro").code).toBe("en-US");
    expect(hasDateFnsLocaleSettled("ro")).toBe(true);
  });

  // The preview and editor render on the app's own origin and pass no appUrl.
  test("without an appUrl the path stays relative to the app's own origin", async () => {
    setDateFnsLocaleBaseUrl(undefined);

    await loadDateFnsLocale("ru", importLocale);

    expect(requestedUrls()[0]).toMatch(/^\/js\/date-fns-locales\/ru\.js\?v=/);
  });

  // The survey holds its first paint on this load, so a request that never completes must not hold it
  // forever: past the deadline the survey renders, its dates in English.
  test("a stalled import settles to English at the deadline, and a late arrival still registers", async () => {
    vi.useFakeTimers();
    let arrive: (value: { default: TLocale }) => void = () => undefined;
    importLocale.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          arrive = resolve;
        })
    );

    const load = loadDateFnsLocale("hi-IN", importLocale);
    expect(hasDateFnsLocaleSettled("hi-IN")).toBe(false);

    await vi.advanceTimersByTimeAsync(DATE_FNS_LOCALE_TIMEOUT_MS);
    await expect(load).resolves.toBeUndefined();
    expect(hasDateFnsLocaleSettled("hi-IN")).toBe(true);
    expect(getDateFnsLocale("hi-IN").code).toBe("en-US");
    vi.useRealTimers();

    arrive({ default: fakeLocale("hi") });
    await vi.waitFor(() => expect(getDateFnsLocale("hi-IN").code).toBe("hi"));
  });

  test("an import within the deadline is not cut short", async () => {
    vi.useFakeTimers();
    importLocale.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve({ default: fakeLocale("nl") }), DATE_FNS_LOCALE_TIMEOUT_MS - 1);
        })
    );

    const load = loadDateFnsLocale("nl-NL", importLocale);
    await vi.advanceTimersByTimeAsync(DATE_FNS_LOCALE_TIMEOUT_MS - 1);
    await load;
    vi.useRealTimers();

    expect(getDateFnsLocale("nl-NL").code).toBe("nl");
    expect(console.warn).not.toHaveBeenCalled();
  });
});
