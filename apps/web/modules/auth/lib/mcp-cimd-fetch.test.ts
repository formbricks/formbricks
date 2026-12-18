import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  CLAUDE_CALLBACK,
  VSCODE_CALLBACK,
  authorizeAnonymously,
  reachesLogin,
} from "./mcp-cimd-flow-test-utils";
import { PLUGIN_FETCH_DEADLINE_SECONDS } from "./mcp-cimd-freshness";
import {
  CLAUDE_DOCUMENT,
  CLAUDE_DOCUMENT_URL,
  VSCODE_DOCUMENT,
  VSCODE_DOCUMENT_URL,
  createDocumentTransport,
  jsonResponse,
} from "./mcp-cimd-test-utils";
import { createAuthInstance } from "./mcp-oauth-dcr-test-utils";

const { mockLogger } = vi.hoisted(() => ({
  mockLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@formbricks/logger", () => ({ logger: mockLogger }));
vi.mock("./mcp-grant-token-claim", () => ({ mcpGrantAccessTokenClaims: vi.fn(() => Promise.resolve({})) }));
vi.mock("@/lib/env", () => ({
  env: {
    WEBAPP_URL: "http://localhost:3000",
    BETTER_AUTH_URL: undefined,
    NEXTAUTH_URL: undefined,
    PUBLIC_URL: undefined,
    MCP_DCR_ALLOWED_REDIRECT_URIS: undefined,
    MCP_CIMD_ALLOWED_CLIENT_IDS: ["https://client.example.com/oauth/client-metadata.json"],
  },
}));

/**
 * How documents are fetched, cached and revalidated.
 *
 * Client ID Metadata Documents (ENG-2395) against the REAL oauth-provider and cimd plugins on a memory
 * adapter: only the network is replaced. What is asserted is what the plugin does with the production
 * options, because the safety of this surface is the combination of the plugin's own checks and ours.
 */

beforeEach(() => {
  mockLogger.info.mockClear();
  mockLogger.warn.mockClear();
});

describe("how the document is fetched", () => {
  const authorizeWithResponse = async (response: Response | (() => Response)) => {
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: () => (typeof response === "function" ? response() : response),
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });
    const result = await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
    return { result, auth };
  };

  test("a 404 is refused", async () => {
    expect(reachesLogin((await authorizeWithResponse(new Response("nope", { status: 404 }))).result)).toBe(
      false
    );
  });

  test("a redirect is never followed: a 302 is an error, not a second fetch", async () => {
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: () =>
        new Response(null, { status: 302, headers: { location: "https://evil.example.com/doc.json" } }),
      "https://evil.example.com/doc.json": CLAUDE_DOCUMENT,
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    const result = await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

    expect(reachesLogin(result)).toBe(false);
    expect(transport.calls).toEqual([CLAUDE_DOCUMENT_URL]);
  });

  test.each([
    ["text/html", "text/html"],
    ["text/plain", "text/plain"],
    ["no content type", ""],
  ])("refuses %s even when the body is valid JSON", async (_name, contentType) => {
    const response = new Response(JSON.stringify(CLAUDE_DOCUMENT), {
      status: 200,
      headers: contentType ? { "content-type": contentType } : {},
    });
    // A bare string body gets `text/plain`; an explicit empty header needs a stream.
    const { result } = await authorizeWithResponse(
      contentType
        ? response
        : new Response(new Blob([JSON.stringify(CLAUDE_DOCUMENT)]).stream(), { status: 200 })
    );

    expect(reachesLogin(result)).toBe(false);
  });

  test("refuses a body over 5 KB, declared or streamed", async () => {
    const padded = { ...CLAUDE_DOCUMENT, software_version: "x".repeat(6000) };
    const declared = await authorizeWithResponse(
      jsonResponse(padded, { headers: { "content-length": String(JSON.stringify(padded).length) } })
    );
    expect(reachesLogin(declared.result)).toBe(false);

    // No content-length: the plugin has to stop reading by itself. The body is the valid document padded
    // with JSON whitespace, so only the size can refuse it; the same padding under 5 KB is accepted.
    const streamPaddedDocument = (paddingBytes: number) => {
      const body = `{${" ".repeat(paddingBytes)}${JSON.stringify(CLAUDE_DOCUMENT).slice(1)}`;
      const bytes = new TextEncoder().encode(body);
      return new Response(
        new ReadableStream({
          start(controller) {
            for (let offset = 0; offset < bytes.length; offset += 512) {
              controller.enqueue(bytes.slice(offset, offset + 512));
            }
            controller.close();
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };
    expect(reachesLogin((await authorizeWithResponse(streamPaddedDocument(6000))).result)).toBe(false);
    expect(reachesLogin((await authorizeWithResponse(streamPaddedDocument(4000))).result)).toBe(true);
  });

  test("refuses a body that is not JSON, or JSON that is not an object", async () => {
    for (const body of ["{not json", "[]", "null", '"text"', ""]) {
      const { result } = await authorizeWithResponse(jsonResponse(body));
      expect(reachesLogin(result), body).toBe(false);
    }
  });

  // The freshness floor counts this deadline (PLUGIN_FETCH_DEADLINE_SECONDS); a plugin bump that moves it fails here.
  test("gives up on a document that never arrives, by aborting the request at the plugin's deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      let aborted = false;
      const transport = createDocumentTransport({
        // Never answers: like the real transport, only the plugin's abort signal ends the request.
        [CLAUDE_DOCUMENT_URL]: ({ signal }) =>
          new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              aborted = true;
              reject(new Error("aborted by the plugin's deadline"));
            });
          }),
      });
      const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

      let settled = false;
      const pending = authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK).finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(PLUGIN_FETCH_DEADLINE_SECONDS * 1_000 - 100);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(aborted).toBe(true);
      expect(settled).toBe(true);
      expect(reachesLogin(await pending)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a slow body that stalls mid-stream is cut off at the same deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const transport = createDocumentTransport({
        [CLAUDE_DOCUMENT_URL]: () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{"client_id":'));
                // never enqueues the rest and never closes
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          ),
      });
      const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

      const pending = authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
      await vi.advanceTimersByTimeAsync(6_000);
      const result = await pending;

      expect(reachesLogin(result)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("caching and revalidation", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("a second authorization inside the freshness window does not fetch again", async () => {
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: () =>
        jsonResponse(CLAUDE_DOCUMENT, { headers: { "cache-control": "public, max-age=300" } }),
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
    vi.setSystemTime(new Date("2026-12-16T12:04:00Z"));
    const second = await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

    expect(reachesLogin(second)).toBe(true);
    expect(transport.calls).toHaveLength(1);
  });

  test("after max-age the plugin revalidates with the validators and keeps the client on a 304", async () => {
    const seen: Array<string | null> = [];
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: ({ headers }) => {
        seen.push(headers.get("if-none-match"));
        return headers.get("if-none-match")
          ? new Response(null, { status: 304, headers: { etag: '"v1"' } })
          : jsonResponse(CLAUDE_DOCUMENT, { headers: { "cache-control": "max-age=300", etag: '"v1"' } });
      },
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
    vi.setSystemTime(new Date("2026-12-16T12:10:00Z"));
    const second = await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

    expect(seen).toEqual([null, '"v1"']);
    expect(reachesLogin(second)).toBe(true);
  });

  test("a document that changes its redirect URIs is picked up on revalidation", async () => {
    let document: object = CLAUDE_DOCUMENT;
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: () => jsonResponse(document, { headers: { "cache-control": "max-age=300" } }),
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });
    await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

    document = { ...CLAUDE_DOCUMENT, redirect_uris: ["https://claude.ai/api/mcp/other_callback"] };
    vi.setSystemTime(new Date("2026-12-16T12:10:00Z"));

    // The removed callback stops working once the document is re-read, and the new one starts to.
    expect(reachesLogin(await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK))).toBe(false);
    expect(
      reachesLogin(
        await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, "https://claude.ai/api/mcp/other_callback")
      )
    ).toBe(true);
    expect(mockLogger.info).toHaveBeenCalledWith(
      { clientId: CLAUDE_DOCUMENT_URL },
      "An MCP client's Client ID Metadata Document changed its redirect URIs"
    );
  });

  test("a no-store document is still reused for five minutes, then read again", async () => {
    const transport = createDocumentTransport({
      [VSCODE_DOCUMENT_URL]: () =>
        jsonResponse(VSCODE_DOCUMENT, { headers: { "cache-control": "no-store,no-cache,max-age=0" } }),
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    await authorizeAnonymously(auth, VSCODE_DOCUMENT_URL, VSCODE_CALLBACK);
    vi.setSystemTime(new Date("2026-12-16T12:05:05Z"));
    await authorizeAnonymously(auth, VSCODE_DOCUMENT_URL, VSCODE_CALLBACK);
    expect(transport.calls).toHaveLength(1);

    vi.setSystemTime(new Date("2026-12-16T12:05:07Z"));
    await authorizeAnonymously(auth, VSCODE_DOCUMENT_URL, VSCODE_CALLBACK);
    expect(transport.calls).toHaveLength(2);
  });

  test.each([
    ["a shorter max-age", {}, { "cache-control": "max-age=60" }],
    [
      "no max-age, over a stored past Expires",
      { expires: "Wed, 16 Dec 2026 11:00:00 GMT" },
      { "cache-control": "public" },
    ],
    ["no Cache-Control and an Age near the stored max-age", {}, { age: "3590" }],
  ])(
    "a 304 with %s after a long-lived 200 still keeps the document for five minutes",
    async (_case, okHeaders: Record<string, string>, notModifiedHeaders: Record<string, string>) => {
      // The 200 is fresh for an hour and passed through as sent; the plugin fills any caching header a later
      // 304 leaves out from it.
      let revalidated = false;
      const transport = createDocumentTransport({
        [CLAUDE_DOCUMENT_URL]: ({ headers }) => {
          if (headers.get("if-none-match") === '"v1"') {
            revalidated = true;
            return new Response(null, {
              status: 304,
              headers: { ...notModifiedHeaders, etag: '"v1"' },
            });
          }
          return jsonResponse(CLAUDE_DOCUMENT, {
            headers: {
              "cache-control": "max-age=3600",
              etag: '"v1"',
              date: new Date().toUTCString(),
              ...okHeaders,
            },
          });
        },
      });
      const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });
      await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

      vi.setSystemTime(new Date("2026-12-16T13:01:00Z"));
      await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
      expect(revalidated).toBe(true);
      for (let second = 1; second <= 20; second++) {
        vi.setSystemTime(new Date(Date.UTC(2026, 11, 16, 13, 1, second)));
        expect(reachesLogin(await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK))).toBe(
          true
        );
      }
      vi.setSystemTime(new Date("2026-12-16T13:06:05Z"));
      await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
      expect(transport.calls).toHaveLength(2);

      // Revalidated at 13:01:00, so due after the floor's 306 seconds (five minutes plus the body-read deadline).
      vi.setSystemTime(new Date("2026-12-16T13:06:07Z"));
      await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);
      expect(transport.calls).toHaveLength(3);
    }
  );

  test("anonymous requests naming a listed no-store document can't spend its origin's fetch budget", async () => {
    const transport = createDocumentTransport({
      [VSCODE_DOCUMENT_URL]: () =>
        jsonResponse(VSCODE_DOCUMENT, { headers: { "cache-control": "no-store,no-cache,max-age=0" } }),
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    // More than the plugin's 30 fetches a minute per origin, all inside one minute.
    for (let i = 0; i < 40; i++) {
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 16, 12, 0, 0, i * 1_000)));
      await authorizeAnonymously(auth, VSCODE_DOCUMENT_URL, VSCODE_CALLBACK);
    }

    expect(transport.calls).toHaveLength(1);
    expect(reachesLogin(await authorizeAnonymously(auth, VSCODE_DOCUMENT_URL, VSCODE_CALLBACK))).toBe(true);
  });

  test("a vendor outage fails closed: nothing is served from a stale copy", async () => {
    let up = true;
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: () =>
        up
          ? jsonResponse(CLAUDE_DOCUMENT, { headers: { "cache-control": "max-age=60" } })
          : new Response("down", { status: 503 }),
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });
    await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

    up = false;
    vi.setSystemTime(new Date("2026-12-16T12:30:00Z"));

    expect(reachesLogin(await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK))).toBe(false);
  });

  test("a failing document is not hammered: the plugin paces retries per client", async () => {
    const transport = createDocumentTransport({
      [CLAUDE_DOCUMENT_URL]: () => new Response("x", { status: 500 }),
    });
    const auth = createAuthInstance({ cimdTransport: transport.fetchClientMetadataResource });

    for (let i = 0; i < 5; i++) await authorizeAnonymously(auth, CLAUDE_DOCUMENT_URL, CLAUDE_CALLBACK);

    expect(transport.calls).toHaveLength(1);
  });
});
