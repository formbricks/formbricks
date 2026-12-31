import compression from "compression";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Duplex } from "node:stream";

/**
 * Response compression for what the API server answers itself. Next.js compresses every response it
 * serves with this middleware and its defaults (gzip or deflate, bodies of 1 kB and more, compressible
 * content types), so an API response is compressed the same way whichever server sends it. What Next.js
 * answers behind the API server arrives compressed already and is passed through as it is.
 */
type TMiddleware = (request: IncomingMessage, response: ServerResponse, next: () => void) => void;

const compress = compression() as unknown as TMiddleware;
const noop = (): void => undefined;

/**
 * The middleware never destroys its zlib stream when a client leaves mid-response; the stream and what
 * it buffered then stay in memory. It hands the stream back from `on("drain")`, which is how Next.js
 * reaches it to destroy it (`release-compression-stream`), and so does this.
 */
const releaseCompressionStream = (response: ServerResponse): void => {
  const stream: unknown = response.on("drain", noop);
  if (stream === response || !(stream instanceof Duplex)) {
    response.off("drain", noop);
    return;
  }
  stream.destroy();
};

/** Compress what is written to `response` from here on, when the client accepts it. */
export const startCompression = (request: IncomingMessage, response: ServerResponse): void => {
  compress(request, response, noop);
  response.once("close", () => {
    releaseCompressionStream(response);
  });
};

/** Send what has been written so far now; a compressed stream otherwise holds it back. */
export const flushCompression = (response: ServerResponse): void => {
  (response as ServerResponse & { flush?: () => void }).flush?.();
};
