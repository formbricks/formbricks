import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * The one place a Node request becomes a Web `Request` and a Web `Response` goes back out (ADR 0131).
 * It owns three things a handler cannot: the size of the body it will read, telling the handler the
 * client has gone, and ending the connection when a response cannot be finished.
 */

/** Thrown into the request body's stream when the body is larger than the server reads. */
export class RequestBodyTooLargeError extends Error {
  constructor(readonly limitBytes: number) {
    super(`Request body is larger than ${limitBytes} bytes`);
    this.name = "RequestBodyTooLargeError";
  }
}

const METHODS_WITHOUT_BODY: ReadonlySet<string> = new Set(["GET", "HEAD"]);

// Framing of this connection, not of the message: a `Request` must not carry them.
const HOP_BY_HOP_REQUEST_HEADERS: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
]);

export const toWebHeaders = (request: IncomingMessage): Headers => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined || HOP_BY_HOP_REQUEST_HEADERS.has(name)) continue;
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else headers.set(name, value);
  }
  return headers;
};

/** A declared length over the limit is known before a byte is read. */
export const isDeclaredBodyTooLarge = (request: IncomingMessage, limitBytes: number): boolean => {
  const declared = Number(request.headers["content-length"]);
  return Number.isFinite(declared) && declared > limitBytes;
};

type TBodyState = { discard: () => void };
const BODY_STATE = new WeakMap<IncomingMessage, TBodyState>();

/**
 * The request body as a web stream that never holds more than the handler has asked for, and that
 * fails once it passes the limit.
 *
 * `Readable.toWeb` is not used: cancelling its stream destroys the request, and with it the
 * connection the response is being written to. A handler that answers without reading the body (a
 * 401, a failed validation) would cut off a client that is still uploading. Here an unread body is
 * read to its end and thrown away instead, as Node does for a Next.js route, and the connection
 * stays usable. The limit still applies to what is thrown away.
 */
const limitedBody = (request: IncomingMessage, limitBytes: number): ReadableStream<Uint8Array> => {
  let received = 0;
  let discarding = false;
  let settled = false;

  const discard = (): void => {
    if (discarding) return;
    discarding = true;
    if (!request.complete && !request.destroyed) request.resume();
  };
  BODY_STATE.set(request, { discard });

  return new ReadableStream<Uint8Array>({
    start(controller) {
      request.pause();
      request.on("data", (chunk: Buffer) => {
        received += chunk.byteLength;
        if (received > limitBytes) {
          // Thrown away or not, nothing past the limit is read.
          if (discarding) request.destroy();
          else if (!settled) {
            settled = true;
            request.pause();
            controller.error(new RequestBodyTooLargeError(limitBytes));
          }
          return;
        }
        if (discarding || settled) return;
        controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        if ((controller.desiredSize ?? 0) <= 0) request.pause();
      });
      request.on("end", () => {
        if (discarding || settled) return;
        settled = true;
        controller.close();
      });
      request.on("error", (error) => {
        if (discarding || settled) return;
        settled = true;
        controller.error(error);
      });
      request.on("close", () => {
        if (discarding || settled || request.complete) return;
        settled = true;
        controller.error(new Error("The client closed the connection"));
      });
    },
    pull() {
      if (!discarding && !settled) request.resume();
    },
    cancel() {
      settled = true;
      discard();
    },
  });
};

/**
 * Read what is left of the request body and throw it away. Called once the response is written: a
 * body the handler left unread would otherwise stay unread, and the connection could not be reused.
 */
export const discardUnreadBody = (request: IncomingMessage): void => {
  BODY_STATE.get(request)?.discard();
};

/**
 * Aborts when the client goes away before the response is complete, as the signal of a Next.js route
 * handler does. A response that ended normally also closes; that is not an abort.
 */
export const createClientAbortSignal = (response: ServerResponse): AbortSignal => {
  if (response.destroyed) return AbortSignal.abort(new Error("The client closed the connection"));
  const controller = new AbortController();
  response.once("close", () => {
    if (!response.writableFinished) controller.abort(new Error("The client closed the connection"));
  });
  return controller.signal;
};

export const toWebRequest = (
  request: IncomingMessage,
  response: ServerResponse,
  options: { url: URL; headers: Headers; bodyLimitBytes: number }
): Request => {
  const method = request.method ?? "GET";
  const hasBody = !METHODS_WITHOUT_BODY.has(method);
  return new Request(options.url, {
    method,
    headers: options.headers,
    signal: createClientAbortSignal(response),
    // `duplex` is required by Node for a streamed body and is missing from the DOM `RequestInit` type.
    ...(hasBody && { body: limitedBody(request, options.bodyLimitBytes), duplex: "half" }),
  });
};

/** Whether an error, or anything it was caused by, is the body limit being crossed. */
export const isRequestBodyTooLarge = (error: unknown): boolean => {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; depth += 1) {
    if (current instanceof RequestBodyTooLargeError) return true;
    current = current.cause;
  }
  return false;
};

/**
 * Answer 413 and close the connection. The rest of the upload is never read, so the connection cannot
 * be used for another request; `Connection: close` tells the client so before the socket ends.
 */
export const sendBodyTooLarge = (
  request: IncomingMessage,
  response: ServerResponse,
  headers: Headers = new Headers()
): void => {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(413, { ...Object.fromEntries(headers), connection: "close", "content-length": "0" });
  response.end(() => {
    request.destroy();
  });
};

const writeChunk = (response: ServerResponse, chunk: Uint8Array): Promise<void> | void => {
  if (response.write(chunk)) return;
  // Wait for the client to take what is buffered; if it leaves first, stop waiting.
  return new Promise<void>((resolve) => {
    const done = () => {
      response.off("drain", done);
      response.off("close", done);
      resolve();
    };
    response.once("drain", done);
    response.once("close", done);
  });
};

/**
 * Send a Web `Response` on a Node response. A body that fails part-way cannot be turned into an error
 * response, because the status is already sent, so the connection is destroyed: the client sees a cut
 * response and not a short one that looks complete.
 */
export const sendWebResponse = async (
  response: ServerResponse,
  webResponse: Response,
  options: { headOnly?: boolean; extraHeaders?: Headers } = {}
): Promise<void> => {
  const headers = new Headers(webResponse.headers);
  options.extraHeaders?.forEach((value, name) => {
    headers.set(name, value);
  });

  response.statusCode = webResponse.status;
  if (webResponse.statusText) response.statusMessage = webResponse.statusText;
  const cookies = headers.getSetCookie();
  headers.forEach((value, name) => {
    if (name !== "set-cookie") response.setHeader(name, value);
  });
  // Next.js skips a `Set-Cookie` equal to one it has already written (Better Auth deletes one cookie
  // twice on sign-out).
  if (cookies.length > 0) response.setHeader("set-cookie", [...new Set(cookies)]);

  const body = webResponse.body;
  if (!body || options.headOnly) {
    if (body) void body.cancel().catch(() => undefined);
    response.end();
    return;
  }

  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (response.destroyed) {
        await reader.cancel().catch(() => undefined);
        return;
      }
      await writeChunk(response, value);
    }
    response.end();
  } catch (error) {
    response.destroy(error instanceof Error ? error : new Error("The response body failed"));
    throw error;
  }
};
