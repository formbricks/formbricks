# PROTOTYPE ENG-8637: one session endpoint in Fastify, Hono and a second Next.js app

Throwaway. Never merged. Question: how does the same session-protected endpoint look, and how well does a
coding agent change it, in each candidate for the separate API server (ENG-8634)?

Route ported: `GET` and `POST /api/internal/languages` (`withV3ApiWrapper`, `auth: "session"`, a database
read and a write, audit log on the write, an existing in-process test).

## Layout

| Path                                                                | What                                                                                 |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `shared/request-context.ts`                                         | AsyncLocalStorage request scope: what replaces Next's `headers()` and `after()`      |
| `shared/next-headers-shim.ts`, `shared/next-server-shim.ts`         | Stand in for `next/headers` and `next/server` through a bundler alias                |
| `shared/web-handler.ts`                                             | Runs a Next route export as a Web handler inside the scope                           |
| `hono/`                                                             | Hono port (`app.ts`), server with the Better Auth mount, in-process test             |
| `fastify/`                                                          | Fastify port: adapter route and native route (`native.ts`), Web bridge, server, test |
| `next-api/`                                                         | Second Next.js app with only the two API routes, test                                |
| `vite.config.mts`                                                   | Bundles the Hono and Fastify servers for plain Node                                  |
| `shared/parity.ts`, `shared/bench.ts`, `measure.sh`, `stack-env.sh` | Live transcript, latency, cold start and memory                                      |
| `evidence/`                                                         | Transcripts of the real app (dev mode) and the three ports, and the measurements     |

App code changed outside this folder: none. `apps/web/package.json` gains `fastify`, `hono`, `@hono/node-server`.

## Run

```bash
# from the workspace root: stack (Postgres, Valkey, SpiceDB, seed)
scripts/isolated-stack.sh up eng8637 --worktree <this worktree> --no-ai --no-licence --no-hub --no-write-launch --port 3200
# from apps/web
pnpm exec vitest run --maxWorkers=2 --project unit prototype-eng-8637          # in-process tests, no stack
pnpm exec vite build --config prototype-eng-8637/vite.config.mts               # hono.mjs + fastify.mjs
(source prototype-eng-8637/stack-env.sh eng8637 3201; node prototype-eng-8637/dist/hono.mjs)
(source prototype-eng-8637/stack-env.sh eng8637 3202; node prototype-eng-8637/dist/fastify.mjs)
(cd prototype-eng-8637/next-api && source ../stack-env.sh eng8637 3203 && ../../../../node_modules/.bin/next build)
node --import tsx prototype-eng-8637/shared/parity.ts http://127.0.0.1:3201 <unused language code> <client ip>
prototype-eng-8637/measure.sh eng8637 hono 3201 "$PWD" prototype-eng-8637/dist/hono.mjs
```

## Findings

See the resolution comment on ENG-8637. Short form:

- The wrapper, the session helper, the operations and the Better Auth catch-all run unchanged in all three.
  Outside Next they need a request scope (44 lines), two module shims (39 lines) and one adapter (26 lines).
- Hono and Fastify (adapter) answer all 22 live cases like the real app, except: no `Vary: rsc, …` header,
  404 instead of 405 for an unsupported method, and a duplicated `session_data` deletion cookie on sign-out.
- Native Fastify handlers diverge on five cases and drop what the wrapper owns. Not worth it.
- The client IP and the request id come from `proxy.ts` today. No candidate has them without the front door.

## ENG-8699: stress checks on Hono and Fastify

Web handlers only (`Request` in, `Response` out), the same on both. Evidence in `evidence/stress/` and `evidence/scale/`.

| Check | Run |
|---|---|
| Upload soak | start `stress/<hono\|fastify>-server.ts` (`PORT=… node --import tsx …`), then `node --import tsx stress/soak.ts <base> <label>` |
| Long streams | same server, `node --import tsx stress/streams.ts <base> <label>`; `node stress/repro-442.mjs` is the upstream repro |
| Graceful shutdown | `REDIS_URL=… node --import tsx stress/shutdown.ts <hono\|fastify>` (starts the server, a BullMQ worker and a child itself) |
| 590 registrations, stand-ins | `node scale/gen.mjs`, then `node --import tsx scale/run.ts <hono\|fastify> <plain\|otel\|sentry>` |
| `tsc` on the route table | `tsc -p scale/tsconfig.<hono-routes\|hono-chained\|fastify-routes>.json --extendedDiagnostics` |
| All real route files | `vite build --config prototype-eng-8637/scale/vite.real.config.mts` (from `apps/web`), then `node dist-real/real-<fw>.mjs` with `stack-env.sh` |
| Better Auth mount | `vite build --config prototype-eng-8637/vite.config.mts`, start `dist/<fw>.mjs`, `node --import tsx stress/auth-mount.ts <base> <ip>` |

The Fastify bridge (`fastify/web-bridge.ts`) changed twice here: the abort signal now comes from the
response side, and an unread request body is drained after an early answer. `PROTO_BRIDGE_SIGNAL=request`
and `PROTO_BRIDGE_DRAIN=0` give the earlier behaviour back.
