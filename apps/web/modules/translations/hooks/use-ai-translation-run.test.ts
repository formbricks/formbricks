/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { toast } from "react-hot-toast";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import type { TTranslationResult, TTranslationText } from "../lib/translation-texts";
import { getLanguageRow, useAITranslationRun } from "./use-ai-translation-run";

type TRequest = { fields: { path: string }[]; targetLanguage: string };
type TAnswer = { translations: Record<string, string>; errorCode?: string };
const translateTexts = vi.hoisted(() =>
  vi.fn<(workspaceId: string, request: TRequest) => Promise<TAnswer>>()
);
vi.mock("@/modules/ee/ai-translation/lib/api-client", () => ({ translateTexts }));
vi.mock("react-hot-toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { languages?: string }) =>
      options?.languages ? `${key}: ${options.languages}` : key,
  }),
}));

const GERMAN = { code: "de-DE", name: "German" };
const FRENCH = { code: "fr-FR", name: "French" };

const text = (key: string, overrides: Partial<TTranslationText> = {}): TTranslationText => ({
  key,
  group: null,
  label: key,
  original: `${key} original`,
  isRichText: false,
  translations: {},
  ...overrides,
});

const renderRun = (texts: TTranslationText[], canApply = true) => {
  const applied: { code: string; results: TTranslationResult[] }[] = [];
  const hook = renderHook(
    (props: { canApply: boolean }) =>
      useAITranslationRun({
        workspaceId: "w1",
        defaultLanguageCode: "en-US",
        texts,
        applyTranslations: (code, results) => applied.push({ code, results }),
        ...props,
      }),
    { initialProps: { canApply } }
  );
  return { ...hook, applied };
};

const answer = ({ fields, targetLanguage }: TRequest) => ({
  translations: Object.fromEntries(fields.map(({ path }) => [path, `${path} ${targetLanguage}`])),
});

const deferred = () => {
  let resolve: (value: TAnswer) => void = () => undefined;
  const promise = new Promise<TAnswer>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

beforeEach(() => {
  vi.clearAllMocks();
  translateTexts.mockImplementation((_workspaceId: string, request: TRequest) =>
    Promise.resolve(answer(request))
  );
});

describe("useAITranslationRun", () => {
  test("asks only for the empty texts, one language after another, and applies them", async () => {
    const texts = [text("a", { translations: { "de-DE": "schon da" } }), text("b")];
    const { result, applied } = renderRun(texts);

    await act(() => result.current.translateAll([GERMAN, FRENCH]));

    const asked = translateTexts.mock.calls.map(([, request]) => [
      request.targetLanguage,
      request.fields.map(({ path }) => path),
    ]);
    expect(asked).toEqual([
      ["de-DE", ["b"]],
      ["fr-FR", ["a", "b"]],
    ]);
    expect(applied[0]).toEqual({
      code: "de-DE",
      results: [{ key: "b", original: "b original", value: "b de-DE" }],
    });
    expect(applied[1].results).toHaveLength(2);
    expect(toast.success).toHaveBeenCalledWith("workspace.surveys.edit.ai_translation_complete");
    expect(result.current.isRunning).toBe(false);
  });

  test("a failed language doesn't stop the others, is marked, and is named at the end", async () => {
    translateTexts.mockImplementation((_workspaceId: string, request: TRequest) =>
      request.targetLanguage === "de-DE"
        ? Promise.reject(new V3ApiError({ status: 502, detail: "x", code: "ai_provider_auth_failed" }))
        : Promise.resolve(answer(request))
    );
    const { result, applied } = renderRun([text("a")]);

    await act(() => result.current.translateAll([GERMAN, FRENCH]));

    expect(applied.map(({ code }) => code)).toEqual(["fr-FR"]);
    expect([...result.current.failedCodes]).toEqual(["de-DE"]);
    expect(toast.error).toHaveBeenCalledWith("workspace.translations.failed_for: German");
    act(() => result.current.clearFailure("de-DE"));
    expect(result.current.failedCodes.size).toBe(0);
    await act(() => result.current.translateAll([GERMAN, FRENCH]));
    expect([...result.current.failedCodes]).toEqual(["de-DE"]);

    // Trying again clears the mark once it works.
    translateTexts.mockImplementation((_workspaceId: string, request: TRequest) =>
      Promise.resolve(answer(request))
    );
    await act(() => result.current.translateAll([GERMAN, FRENCH]));
    expect(result.current.failedCodes.size).toBe(0);
  });

  test("keeps what translated when part of an answer failed", async () => {
    translateTexts.mockResolvedValue({ translations: { a: "A" }, errorCode: "ai_quota_exceeded" });
    const { result, applied } = renderRun([text("a"), text("b")]);

    await act(() => result.current.translateOne(GERMAN));

    expect(applied[0].results.map(({ key }) => key)).toEqual(["a"]);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(result.current.failedCodes.has("de-DE")).toBe(true);
  });

  test("leaves out an answer over the text's limit, and keys it never asked for", async () => {
    translateTexts.mockResolvedValue({ translations: { short: "far too long", other: "ok", injected: "x" } });
    const { result, applied } = renderRun([
      text("short", { exceedsLimit: (value) => value.length > 5 }),
      text("other"),
    ]);

    await act(() => result.current.translateOne(GERMAN));

    expect(applied[0].results.map(({ key }) => key)).toEqual(["other"]);
    expect(toast.error).toHaveBeenCalledWith("workspace.translations.ai_result_too_long");
  });

  test("stop drops the answer still on its way and says so", async () => {
    const pending = deferred();
    translateTexts.mockReturnValue(pending.promise);
    const { result, applied } = renderRun([text("a")]);

    let run: Promise<void> = Promise.resolve();
    act(() => {
      run = result.current.translateOne(GERMAN);
    });
    expect(result.current.runningCode).toBe("de-DE");
    expect(result.current.runningKeys.has("a")).toBe(true);

    act(() => result.current.stop());
    await act(async () => {
      pending.resolve({ translations: { a: "A" } });
      await run;
    });

    expect(applied).toEqual([]);
    expect(result.current.isRunning).toBe(false);
    expect(vi.mocked(toast.success).mock.calls).toEqual([["workspace.translations.stopped"]]);
  });

  test("leaving the page says that it stopped a run, and nothing when none was on", () => {
    renderRun([text("a")]).unmount();
    expect(toast.success).not.toHaveBeenCalled();

    translateTexts.mockReturnValue(deferred().promise);
    const { result, unmount } = renderRun([text("a")]);
    act(() => void result.current.translateOne(GERMAN));
    unmount();
    expect(toast.success).toHaveBeenCalledWith("workspace.translations.stopped");
  });

  test("shows how far a language is, and which ones wait", async () => {
    const answers = [deferred(), deferred()];
    translateTexts.mockReturnValueOnce(answers[0].promise).mockReturnValueOnce(answers[1].promise);
    // One request takes 24 texts.
    const texts = Array.from({ length: 30 }, (_, index) =>
      text(`t${index}`, { translations: { "es-ES": "listo" } })
    );
    const { result } = renderRun(texts);
    const row = (code: string) => getLanguageRow(texts, code, result.current);

    act(() => void result.current.translateAll([GERMAN, FRENCH, { code: "es-ES", name: "Spanish" }]));
    expect(row("de-DE")).toMatchObject({ status: "translating", progress: { done: 0, total: 30 } });
    expect(row("fr-FR").status).toBe("queued");
    expect(row("es-ES").status).toBeUndefined();

    await act(async () => {
      answers[0].resolve({ translations: {} });
      await answers[0].promise;
    });
    expect(row("de-DE").progress).toEqual({ done: 24, total: 30 });
    expect([...result.current.runningKeys]).toEqual(["t24", "t25", "t26", "t27", "t28", "t29"]);
  });

  test("holds an answer back until the draft can be written", async () => {
    const { result, rerender, applied } = renderRun([text("a")], false);

    let run: Promise<void> = Promise.resolve();
    await act(async () => {
      run = result.current.translateOne(GERMAN);
      await Promise.resolve();
    });
    expect(applied).toEqual([]);

    rerender({ canApply: true });
    await act(() => run);
    expect(applied).toHaveLength(1);
  });
});
