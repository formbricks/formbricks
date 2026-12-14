export const DEFAULT_REQUEST_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

/** The slowest upload a route that holds a concurrency slot waits for, in bits per second. */
const REQUEST_BODY_MIN_RATE_BITS_PER_SECOND = 500_000;
const REQUEST_BODY_READ_DEADLINE_FLOOR_MS = 10_000;
const REQUEST_BODY_READ_DEADLINE_CEILING_MS = 120_000;

/**
 * How long a route that holds a concurrency slot may take to receive a body of up to `limitBytes`, in
 * total. A slot is held while the body arrives, so a client trickling bytes would otherwise pin it until
 * Node gives up on the request. The deadline scales with the limit, so a route that takes a small body
 * does not wait as long as one that takes an upload: the limit's worth of bytes must fit at 0.5 Mbit/s
 * (a weak mobile uplink), within 10 to 120 seconds. The default 2 MiB gives 34 s; the 15.5 MiB import
 * limit reaches the 120 s ceiling, which fits it at about 1.1 Mbit/s.
 */
export const requestBodyReadDeadlineMs = (limitBytes: number): number =>
  Math.min(
    REQUEST_BODY_READ_DEADLINE_CEILING_MS,
    Math.max(
      REQUEST_BODY_READ_DEADLINE_FLOOR_MS,
      Math.ceil((limitBytes * 8 * 1000) / REQUEST_BODY_MIN_RATE_BITS_PER_SECOND)
    )
  );

export class RequestBodyTooLargeError extends Error {
  readonly actualBytes: number | null;
  readonly limitBytes: number;

  constructor(limitBytes: number, actualBytes: number | null = null) {
    super(`Request body must not exceed ${limitBytes} bytes`);
    this.name = "RequestBodyTooLargeError";
    this.limitBytes = limitBytes;
    this.actualBytes = actualBytes;
  }
}

/** The body did not arrive before its `signal` aborted: a client sending it too slowly. */
export class RequestBodyTimeoutError extends Error {
  constructor() {
    super("Request body was not received in time");
    this.name = "RequestBodyTimeoutError";
  }
}

const textDecoder = new TextDecoder();

const getContentLength = (headers: Headers): number | null => {
  const contentLength = headers.get("content-length");
  if (!contentLength) {
    return null;
  }

  const parsedContentLength = Number(contentLength);
  if (!Number.isSafeInteger(parsedContentLength) || parsedContentLength < 0) {
    return null;
  }

  return parsedContentLength;
};

const assertBodySize = (actualBytes: number, limitBytes: number): void => {
  if (actualBytes > limitBytes) {
    throw new RequestBodyTooLargeError(limitBytes, actualBytes);
  }
};

/**
 * Cancels a body that will not be read, through the stream or the reader that holds it, without waiting
 * for the cancel to settle. On one branch of a tee'd body (`request.clone()`), cancel() settles only once
 * the other branch is cancelled too or the source ends or errors, which a client that keeps the body open
 * can put off indefinitely (ENG-6948).
 *
 * Three rejections are expected and dropped: a stream its reader still locks (a read that ran to the end
 * or stopped at the limit), a body whose client aborted (it rejects with that abort), and a source whose
 * own cancel fails. The request is already refused, so none has anyone to tell.
 */
export const discardRequestBody = (body: Pick<ReadableStream, "cancel"> | null | undefined): void => {
  void body?.cancel().catch(() => undefined);
};

const joinChunks = (chunks: Uint8Array[], totalBytes: number): Uint8Array => {
  if (chunks.length === 1) {
    return chunks[0];
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return body;
};

/**
 * Buffers the request body as raw bytes, refusing it once it passes `limitBytes`. The `Content-Length`
 * header is only a fast path for an honest client: the stream is counted as it arrives, so a body that
 * lies about its length or carries none (chunked) is cut off at the limit instead of read whole.
 *
 * With a `signal`, a body still arriving when it aborts is cancelled and refused with
 * `RequestBodyTimeoutError`, so a client that sends nothing cannot keep this read open.
 */
export const readRequestBytesWithLimit = async (
  request: Request,
  limitBytes: number = DEFAULT_REQUEST_BODY_LIMIT_BYTES,
  signal?: AbortSignal
): Promise<Uint8Array> => {
  const contentLength = getContentLength(request.headers);
  if (contentLength !== null) {
    assertBodySize(contentLength, limitBytes);
  }

  if (!request.body) {
    return new Uint8Array(0);
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let receivedBytes = 0;
  let timedOut = false;
  // Cancelling the reader settles a read still waiting for the client with `done`, so the loop ends.
  const onAbort = () => {
    timedOut = true;
    discardRequestBody(reader);
  };
  if (signal?.aborted) {
    onAbort();
  } else {
    signal?.addEventListener("abort", onAbort, { once: true });
  }

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      receivedBytes += value.byteLength;
      if (receivedBytes > limitBytes) {
        discardRequestBody(reader);
        throw new RequestBodyTooLargeError(limitBytes, receivedBytes);
      }

      chunks.push(value);
    }
  } catch (error) {
    // A cancelled read can reject instead of ending; the deadline is still what stopped it.
    if (timedOut && !(error instanceof RequestBodyTooLargeError)) {
      throw new RequestBodyTimeoutError();
    }
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }

  if (timedOut) {
    throw new RequestBodyTimeoutError();
  }

  return joinChunks(chunks, receivedBytes);
};

export const readRequestBodyWithLimit = async (
  request: Request,
  limitBytes: number = DEFAULT_REQUEST_BODY_LIMIT_BYTES,
  signal?: AbortSignal
): Promise<string> => textDecoder.decode(await readRequestBytesWithLimit(request, limitBytes, signal));

export const parseJsonBodyWithLimit = async <TJson = unknown>(
  request: Request,
  limitBytes: number = DEFAULT_REQUEST_BODY_LIMIT_BYTES
): Promise<TJson> => JSON.parse(await readRequestBodyWithLimit(request, limitBytes)) as TJson;

/**
 * `request.formData()`, but bounded: the body is read under `limitBytes` first, so a multipart upload
 * with no `Content-Length` cannot be buffered whole. Parse failures surface exactly as `formData()`'s.
 */
export const parseFormDataWithLimit = async (
  request: Request,
  limitBytes: number = DEFAULT_REQUEST_BODY_LIMIT_BYTES,
  signal?: AbortSignal
): Promise<FormData> => {
  const body = await readRequestBytesWithLimit(request, limitBytes, signal);
  const contentType = request.headers.get("content-type");
  return new Response(
    body as BodyInit,
    contentType ? { headers: { "content-type": contentType } } : {}
  ).formData();
};
