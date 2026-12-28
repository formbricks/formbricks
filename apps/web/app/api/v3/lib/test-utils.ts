import { NextRequest } from "next/server";
import type { ProblemBody } from "./problem-response";

/** Read either a success or a problem. Each operation checks its own data payload. */
export const readJson = async (response: Response) => {
  const body = (await response.json()) as Partial<ProblemBody> & {
    data?: unknown;
    meta?: Record<string, unknown>;
  };
  return body;
};

/** Each handler call needs a fresh response body. */
export const okResponse = () => Promise.resolve(Response.json({ ok: true }));

/**
 * Headers a browser sends on a same-origin `fetch`. Session-authenticated and pre-login requests without
 * them are refused by the cross-origin check (`origin-check.ts`), so a route test that drives a write
 * through the real wrapper with a session has to send them, as the dashboard does.
 */
export const SAME_ORIGIN_HEADERS = { "sec-fetch-site": "same-origin" } as const;

/** The same headers, typed as a plain record: the default for a test helper whose callers pass other headers. */
export const SAME_ORIGIN_REQUEST_HEADERS: Record<string, string> = SAME_ORIGIN_HEADERS;

/**
 * A POST whose body counts how often the code under test pulls from it, with no Content-Length (a
 * chunked upload). `highWaterMark: 0` keeps the stream from pulling on its own, so `pulls()` is 0 unless
 * the body was read. A `gate` holds the first pull until it resolves, like a client sending slowly; one
 * that never resolves is a client that stalls.
 */
export const countingPost = (
  url: string,
  body: string | Uint8Array,
  { contentType, gate }: { contentType: string; gate?: Promise<void> }
) => {
  let pulls = 0;
  let cancelled = false;
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  const request = new NextRequest(url, {
    method: "POST",
    headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": contentType },
    body: new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          pulls += 1;
          await gate;
          controller.enqueue(bytes);
          controller.close();
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 }
    ),
    duplex: "half",
  });
  return { request, pulls: () => pulls, cancelled: () => cancelled };
};
