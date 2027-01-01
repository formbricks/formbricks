---
status: proposed
---

# The API server owns the port and Next.js runs behind it

In split mode the container runs two processes. The API server is the main process: it listens on the public port, answers every `/api/*` request, runs the job workers and starts Next.js as a child that listens on a Unix socket. Requests that are not for the API are proxied to Next.js with plain `node:http`. We put the API server in front because the API carries the burst traffic and the job workers, so it must not depend on the page framework to receive a request, and because one process has to own start-up, readiness and shutdown for both.

## Considered Options

- **Next.js in front, forwarding `/api/*` to the API server**: rejected. Every API request would still pass through the framework's request pipeline, which is the dependency this split removes.
- **A third process as the proxy** (nginx, Envoy or a Node supervisor): rejected. It adds a component to size, patch and observe inside every self-hosted container for a hop the API server does in about 0.05 ms.
- **Two containers**: out of scope. The project brief keeps one image, one port and no new required settings for self-hosters.
- **A loopback port for Next.js instead of a socket**: rejected as the default. Other containers in the same pod can reach a loopback port, and Next.js trusts the client address the front door hands it.

## Consequences

- Either process ending stops the container; the orchestrator restarts both.
- The API server answers `/health` and `/health/ready`. Readiness also requires the Next.js child to be listening, and the public port opens last.
- Heap and the database pool are a container total, split between the two processes at start-up.
- The custom Next.js server stays: plain standalone cannot listen on a socket and cuts in-flight responses on `SIGTERM`.
- The front door always removes a client-supplied copy of the internal client-address header. For a request it answers itself it resolves the address with the function Proxy uses; a forwarded request reaches Proxy without the header, and Proxy resolves it from the forwarding headers as it does in a single-process container.
- The front door does what Proxy does before a route runs for the requests it answers itself: the domain check, the content security policy, the trusted request headers and the `callbackUrl` check. A check added to Proxy that applies to API paths must be added there too.
- The front door forwards trace headers and creates no span for a proxied page, so the Next.js span stays the root and the route-based latency alerts keep working.
- The front door routes only a path written in its canonical form. A path with a dot segment, an empty segment, a backslash or an unnecessary escape goes to Next.js as it arrived, because the two routers normalise such a path differently and could otherwise pick different routes for it.
- A request body the handler leaves unread is read to its end and thrown away, up to the body limit, so the client gets its answer and the connection stays usable, as with Next.js.
