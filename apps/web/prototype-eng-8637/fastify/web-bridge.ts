// PROTOTYPE (ENG-8637), throwaway. Fastify <-> Web Request/Response, for handlers written against the Web API.
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { Readable } from "node:stream";

export const toWebHeaders = (request: FastifyRequest): Headers => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else if (value !== undefined) headers.set(name, value);
  }
  return headers;
};

/** Fastify request -> Web Request. The body stays a stream: the wrapper owns the size limit and the parse. */
export const toWebRequest = (request: FastifyRequest, reply?: FastifyReply): Request => {
  const controller = new AbortController();
  // ENG-8699: `request.raw` closes as soon as the request has been READ, so for a GET (or any fully read
  // body) "close with !complete" never fires and a client that leaves mid-response is not seen. The
  // response side is what tells: closed before it finished. PROTO_BRIDGE_SIGNAL=request keeps the first
  // version, to show the difference.
  if (reply && process.env.PROTO_BRIDGE_SIGNAL !== "request") {
    reply.raw.once("close", () => {
      if (!reply.raw.writableFinished) controller.abort();
    });
  } else {
    request.raw.once("close", () => {
      if (!request.raw.complete) controller.abort();
    });
  }
  const url = new URL(request.url, `${request.protocol}://${request.host}`);
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  return new Request(url, {
    method: request.method,
    headers: toWebHeaders(request),
    signal: controller.signal,
    ...(hasBody ? { body: Readable.toWeb(request.raw) as ReadableStream, duplex: "half" } : {}),
  } as RequestInit);
};

type TWebHandler = (request: Request, params?: Record<string, string>) => Promise<Response>;

/** Fastify 5 sends a Web `Response` itself: status, headers and the body stream. */
const DRAIN_MAX_MS = 30_000;
const DRAIN_MAX_BYTES = 1024 * 1024 * 1024;

/**
 * ENG-8699: an answer sent before the body has arrived (413, 401) leaves the rest of the body unread.
 * Node would discard it by itself, but `Readable.toWeb(request.raw)` has taken the stream over and
 * pauses it once its queue is full, so the client's upload stalls until the socket times out (6 s
 * measured) and then breaks. Take the stream back and discard the rest, within a time and a size cap.
 */
const drainUnreadBody = (request: FastifyRequest, reply: FastifyReply): void => {
  reply.raw.once("finish", () => {
    const incoming = request.raw;
    if (incoming.complete || incoming.destroyed || process.env.PROTO_BRIDGE_DRAIN === "0") return;
    let bytes = 0;
    const giveUp = () => incoming.socket.destroySoon();
    const timer = setTimeout(giveUp, DRAIN_MAX_MS);
    incoming.removeAllListeners("data");
    incoming.on("data", (chunk: Buffer) => {
      if ((bytes += chunk.length) > DRAIN_MAX_BYTES) giveUp();
    });
    incoming.once("close", () => clearTimeout(timer));
    incoming.resume();
  });
};

export const bridge = (handler: TWebHandler) => async (request: FastifyRequest, reply: FastifyReply) => {
  drainUnreadBody(request, reply);
  return reply.send(await handler(toWebRequest(request, reply), request.params as Record<string, string>));
};

/**
 * Fastify must not parse (or reject) a body before the wrapper sees it, so in a bridged scope every
 * content type passes through unread. Call inside an encapsulated plugin: sibling scopes keep Fastify's parsers.
 */
export const passBodiesThrough = (scope: FastifyInstance): void => {
  scope.removeAllContentTypeParsers();
  scope.addContentTypeParser("*", (_request, _payload, done) => done(null));
};
