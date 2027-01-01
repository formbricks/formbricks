---
status: proposed
---

# API handlers are Web request handlers, served by Fastify

An API route handler takes a Web `Request` and returns a Web `Response`, behind the wrapper it has today. It never becomes a Fastify-native handler. Fastify serves these handlers through one small bridge that we own and test. The handlers were kept as they are because about 390 routes already have this shape and their callers cannot be updated, so the safest move is one where the code that answers a request does not change. Fastify was chosen for what surrounds the handler: Sentry and OpenTelemetry name requests by route pattern without extra work, and an over-limit upload gets a clean 413.

## Considered Options

- **Hono**: rejected for now. It needs no bridge and was slightly faster in the prototype (2.8 ms against 3.6 ms p50). But on Hono 5 `@sentry/node` names every transaction by its raw URL, and `@hono/node-server` 2.2.0 cuts the socket after an early 413 (its issue 435) for any handler that reads the body, which is all of ours. Revisit when Sentry supports Hono 5 and that issue and issue 442 are fixed.
- **Fastify-native handlers** (`request`, `reply`): rejected. In the prototype they diverged from the real app in five places and dropped what the wrappers own: authentication, rate limits, audit logging and the error shape.
- **A second Next.js app for the API**: rejected. It keeps the framework dependency, added 45 MB at idle and peaked at 4.2 GB while building.

## Consequences

- The bridge is code we maintain. Two bugs were found in its first 80 lines: it did not abort `request.signal` when the client left, and it stalled an over-limit upload. It has its own tests for upload limits, client disconnects and streaming errors.
- Code that needs the current request reads it from one request-scope helper built on `AsyncLocalStorage`, not from `next/headers` or `after()`. The API wrappers open the scope; the API server will open it for every request, so that a route without a wrapper has it too.
- The Next.js request APIs are reached through one host module, so a build without Next.js has a single module to replace.
- Code reads the request path through one helper. A handler's request URL never carries `BASE_PATH`: Next.js removes it before a route handler runs, and the API server's bridge must remove it the same way, once, before it calls a handler. The v1 wrapper picks its authentication mode from the path, so this is security-relevant.
- The v1 and v2 wrappers and their error shapes stay as they are.
