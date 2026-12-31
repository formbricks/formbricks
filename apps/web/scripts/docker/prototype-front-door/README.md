# PROTOTYPE (ENG-8638): API server as the front door, proxying to Next standalone

Throwaway. Never merged. Question: does everything the UI needs survive when a separate Node server owns
port 3000 and proxies non-API paths to Next in the same container?

The `prototype` skill's two branches (logic demo, UI variants) do not fit an infrastructure question, so this
is a runnable harness instead: one front door, one probe script, one benchmark.

## Files

- `front-door.mjs`: the front door. Plain `node:http`, no dependencies (quicker than Fastify plus its proxy
  plugin, and `http.request({ socketPath })` is all a Unix-socket proxy needs). Spawns Next, waits for it to
  listen, binds the public port, proxies, forwards SIGTERM, SIGKILLs after a deadline, exits when Next exits.
- `../server.js`: one added line, `NEXT_LISTEN_SOCKET`, so the custom server can listen on a Unix socket.
- `apps/web/app/api/prototype-front-door/{echo,sse,upload}`: probe routes that show what Next sees.
- `checks.mjs`: the same probes against whatever listens on `BASE`; JSON out, so two modes can be diffed.
- `bench.mjs`: closed-loop keep-alive load, latency percentiles.
- `run-mode.sh`, `extra.sh`, `stack-env.sh`: start a mode against a workspace isolated stack and run the above.
- `stub-ignores-sigterm.mjs`: fake child for the SIGKILL-deadline test.
- `results/`: raw output of the runs behind the findings (Next 16.4.5, Node 26.15, macOS arm64).

## Run

```
scripts/isolated-stack.sh up <name> --worktree <this worktree> --no-ai --no-licence --no-write-launch   # workspace root
cd apps/web && source scripts/docker/prototype-front-door/stack-env.sh <name>
POSTHOG_KEY=phc_x NODE_OPTIONS=--max-old-space-size=8192 ../../node_modules/.bin/next build
cp -Rc .next/static .next/standalone/apps/web/.next/static; cp -Rc public .next/standalone/apps/web/public
cp scripts/docker/server.js .next/standalone/apps/web/online-server.js; cp scripts/docker/shutdown.js .next/standalone/apps/web/
scripts/docker/prototype-front-door/run-mode.sh <name> socket /tmp/out      # direct | socket | port | plain-direct | plain-port
scripts/docker/prototype-front-door/extra.sh <name> socket
```

## Findings

See the ENG-8638 resolution comment. Short form:

| Check                                                      | Result                                                                           |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Next on a Unix socket, custom `server.js`                  | works (one-line change)                                                          |
| Next on a Unix socket, plain standalone                    | breaks: `PORT` is `parseInt`ed, a path falls back to TCP 3000                    |
| Loopback port fallback                                     | works, but `request.url` / `nextUrl.origin` carry the internal port              |
| RSC streaming, `/_next` static, public files               | works, identical                                                                 |
| PostHog `/ingest` rewrite, legacy redirects                | works, identical                                                                 |
| SSE, MCP 401 + discovery, `.well-known`                    | works, identical; client disconnect reaches Next                                 |
| Uploads (slow chunked, 256 MiB), early 413/411, Expect-100 | works once the proxy flushes request headers at once                             |
| `BASE_PATH=/fb`                                            | works, identical                                                                 |
| Public/admin split by `Host`                               | works, identical                                                                 |
| `Host`, `X-Forwarded-*`, client IP                         | works only if the front door fills `X-Forwarded-*` when absent and never appends |
| Keep-alive                                                 | works; front door honours `KEEP_ALIVE_TIMEOUT`, the custom server never did      |
| Header size                                                | regression: about 100 bytes less headroom under the 16 KiB limit                 |
| Child crash, SIGTERM, SIGKILL deadline                     | works                                                                            |
| Proxy cost                                                 | about +0.05 ms per request, 53 MB idle RSS                                       |
| Drop the custom server                                     | no, not yet                                                                      |
