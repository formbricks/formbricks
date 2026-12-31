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
export const toWebRequest = (request: FastifyRequest): Request => {
  const url = new URL(request.url, `${request.protocol}://${request.host}`);
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const controller = new AbortController();
  request.raw.once("close", () => {
    if (!request.raw.complete) controller.abort();
  });
  return new Request(url, {
    method: request.method,
    headers: toWebHeaders(request),
    signal: controller.signal,
    ...(hasBody ? { body: Readable.toWeb(request.raw) as ReadableStream, duplex: "half" } : {}),
  } as RequestInit);
};

type TWebHandler = (request: Request, params?: Record<string, string>) => Promise<Response>;

/** Fastify 5 sends a Web `Response` itself: status, headers and the body stream. */
export const bridge = (handler: TWebHandler) => async (request: FastifyRequest, reply: FastifyReply) =>
  reply.send(await handler(toWebRequest(request), request.params as Record<string, string>));

/**
 * Fastify must not parse (or reject) a body before the wrapper sees it, so in a bridged scope every
 * content type passes through unread. Call inside an encapsulated plugin: sibling scopes keep Fastify's parsers.
 */
export const passBodiesThrough = (scope: FastifyInstance): void => {
  scope.removeAllContentTypeParsers();
  scope.addContentTypeParser("*", (_request, _payload, done) => done(null));
};
