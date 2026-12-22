import { baseConfig, createMintingFetch, getInit, tokenResponse } from "./__mocks__/oauth-token-fixtures";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AIOAuthTokenError } from "./errors";
import { type OAuthTokenSource, createOAuthFetch, createOAuthTokenSource } from "./oauth-token";

describe("createOAuthFetch", () => {
  const MODEL_URL = "https://gateway.example.internal/v1/chat/completions";
  let modelFetch: ReturnType<
    typeof vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>
  >;

  const authorizationOf = (call: number): string | null =>
    new Headers(modelFetch.mock.calls[call][1]?.headers).get("Authorization");

  beforeEach(() => {
    modelFetch = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
    vi.stubGlobal("fetch", modelFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const createSource = (): {
    source: OAuthTokenSource;
    tokenFetch: ReturnType<typeof createMintingFetch>;
  } => {
    const tokenFetch = createMintingFetch();
    return { source: createOAuthTokenSource(baseConfig, { fetch: tokenFetch }), tokenFetch };
  };

  test("uses the injected model transport for both attempts without changing token fetches", async () => {
    const { source, tokenFetch } = createSource();
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response("ok"));
    const signal = new AbortController().signal;
    await createOAuthFetch(source, transport)(MODEL_URL, { signal });
    expect(transport).toHaveBeenCalledTimes(2);
    expect(tokenFetch).toHaveBeenCalledTimes(2);
    expect(modelFetch).not.toHaveBeenCalled();
    expect(transport.mock.calls.every(([, init]) => init?.signal === signal)).toBe(true);
    expect(getInit(tokenFetch).signal).not.toBe(signal);
    expect(getInit(tokenFetch).signal?.aborted).toBe(false);
  });

  test("adds the bearer token and keeps the caller's headers and signal", async () => {
    const { source } = createSource();
    modelFetch.mockResolvedValue(new Response("ok"));
    const controller = new AbortController();

    await createOAuthFetch(source)(MODEL_URL, {
      method: "POST",
      body: "{}",
      headers: { "X-Tenant": "t1" },
      signal: controller.signal,
    });

    const init = modelFetch.mock.calls[0][1];
    expect(new Headers(init?.headers).get("X-Tenant")).toBe("t1");
    expect(authorizationOf(0)).toBe("Bearer tok-1");
    expect(init?.signal).toBe(controller.signal);
  });

  test("does not hand the caller's signal to the token request", async () => {
    const { source, tokenFetch } = createSource();
    modelFetch.mockResolvedValue(new Response("ok"));
    const controller = new AbortController();

    await createOAuthFetch(source)(MODEL_URL, { body: "{}", signal: controller.signal });
    controller.abort();

    expect(getInit(tokenFetch).signal).not.toBe(controller.signal);
    expect(getInit(tokenFetch).signal?.aborted).toBe(false);
  });

  test("releases an aborted caller at once while the shared token request keeps running", async () => {
    let resolveToken!: (response: Response) => void;
    const tokenFetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveToken = resolve;
        })
    );
    const source = createOAuthTokenSource(baseConfig, { fetch: tokenFetch });
    modelFetch.mockResolvedValue(new Response("ok"));
    const oauthFetch = createOAuthFetch(source);
    const controller = new AbortController();

    const aborted = oauthFetch(MODEL_URL, { body: "{}", signal: controller.signal });
    const other = oauthFetch(MODEL_URL, { body: "{}" });
    controller.abort(new DOMException("stopped", "AbortError"));

    await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
    expect(modelFetch).not.toHaveBeenCalled();

    resolveToken(tokenResponse("tok-1"));
    expect((await other).status).toBe(200);
    expect(tokenFetch).toHaveBeenCalledTimes(1);
    expect(getInit(tokenFetch).signal?.aborted).toBe(false);
  });

  test("does not start a token request for an already-aborted caller", async () => {
    const { source, tokenFetch } = createSource();
    const controller = new AbortController();
    controller.abort(new DOMException("stopped", "AbortError"));

    await expect(
      createOAuthFetch(source)(MODEL_URL, { body: "{}", signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(tokenFetch).not.toHaveBeenCalled();
  });

  test("refreshes the token and retries once on a 401", async () => {
    const { source, tokenFetch } = createSource();
    modelFetch
      .mockResolvedValueOnce(new Response("expired", { status: 401 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));

    const response = await createOAuthFetch(source)(MODEL_URL, { body: "{}" });

    expect(response.status).toBe(200);
    expect(tokenFetch).toHaveBeenCalledTimes(2);
    expect(authorizationOf(0)).toBe("Bearer tok-1");
    expect(authorizationOf(1)).toBe("Bearer tok-2");
  });

  test("returns the second 401 without looping", async () => {
    const { source, tokenFetch } = createSource();
    modelFetch.mockImplementation(() => Promise.resolve(new Response("nope", { status: 401 })));

    const response = await createOAuthFetch(source)(MODEL_URL, { body: "{}" });

    expect(response.status).toBe(401);
    expect(modelFetch).toHaveBeenCalledTimes(2);
    expect(tokenFetch).toHaveBeenCalledTimes(2);
  });

  test("does not retry or invalidate on a 403", async () => {
    const { source, tokenFetch } = createSource();
    modelFetch.mockResolvedValue(new Response("forbidden", { status: 403 }));
    const oauthFetch = createOAuthFetch(source);

    expect((await oauthFetch(MODEL_URL, { body: "{}" })).status).toBe(403);
    await oauthFetch(MODEL_URL, { body: "{}" });

    expect(modelFetch).toHaveBeenCalledTimes(2);
    expect(tokenFetch).toHaveBeenCalledTimes(1);
  });

  test("does not replay a stream body after a 401", async () => {
    const { source, tokenFetch } = createSource();
    modelFetch.mockResolvedValue(new Response("expired", { status: 401 }));

    const response = await createOAuthFetch(source)(MODEL_URL, { body: new ReadableStream() });

    expect(response.status).toBe(401);
    expect(modelFetch).toHaveBeenCalledTimes(1);
    expect(tokenFetch).toHaveBeenCalledTimes(1);
  });

  test("propagates a token failure without calling the model", async () => {
    const source = createOAuthTokenSource(baseConfig, {
      fetch: () => Promise.resolve(new Response("", { status: 401 })),
    });

    await expect(createOAuthFetch(source)(MODEL_URL, { body: "{}" })).rejects.toBeInstanceOf(
      AIOAuthTokenError
    );
    expect(modelFetch).not.toHaveBeenCalled();
  });

  test("uses a globalThis.fetch swapped in after creation", async () => {
    const { source } = createSource();
    const oauthFetch = createOAuthFetch(source);
    const swapped = vi.fn(() => Promise.resolve(new Response("swapped")));
    vi.stubGlobal("fetch", swapped);

    await oauthFetch(MODEL_URL, { body: "{}" });

    expect(swapped).toHaveBeenCalledTimes(1);
    expect(modelFetch).not.toHaveBeenCalled();
  });
});
