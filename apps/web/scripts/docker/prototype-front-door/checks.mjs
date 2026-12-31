#!/usr/bin/env node
// PROTOTYPE (ENG-8638) — throwaway. Runs the same probes against whatever listens on BASE and prints JSON,
// so the output of "Next direct" and "front door" runs can be diffed.
//   BASE=http://127.0.0.1:3101 [CREDS=path] [BASE_PATH=/fb] [SLOW=1] node checks.mjs > out.json
import { readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";

const base = new URL(process.env.BASE || "http://127.0.0.1:3101");
const bp = process.env.BASE_PATH || "";
const agent = new http.Agent({ keepAlive: true });
const out = {};

const req = (
  path,
  { method = "GET", headers = {}, body, chunks, gapMs = 0, onChunk, useAgent = agent } = {}
) =>
  new Promise((resolve) => {
    const t0 = Date.now();
    const r = http.request(
      { host: base.hostname, port: base.port, path: bp + path, method, headers, agent: useAgent },
      (res) => {
        const arrivals = [];
        const bufs = [];
        const ttfb = Date.now() - t0;
        res.on("data", (d) => {
          arrivals.push(Date.now() - t0);
          bufs.push(d);
          onChunk?.(d);
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(bufs),
            ttfb,
            total: Date.now() - t0,
            arrivals,
          })
        );
        res.on("error", (e) => resolve({ error: e.code, status: res.statusCode }));
      }
    );
    r.on("error", (e) => resolve({ error: e.code || e.message }));
    if (chunks) {
      (async () => {
        for (const c of chunks) {
          r.write(c);
          if (gapMs) await new Promise((s) => setTimeout(s, gapMs));
        }
        r.end();
      })();
    } else r.end(body);
  });
const pick = (r, ...names) => Object.fromEntries(names.map((n) => [n, r.headers?.[n]]));
const json = (r) => {
  try {
    return JSON.parse(r.body.toString());
  } catch {
    return r.body?.toString().slice(0, 200);
  }
};
const raw = (text, waitMs = 1500) =>
  new Promise((resolve) => {
    const s = net.connect(Number(base.port), base.hostname, () => s.write(text));
    let data = "";
    s.on("data", (d) => (data += d));
    s.on("error", (e) => resolve(`error ${e.code}`));
    s.on("close", () => resolve(data.split("\r\n")[0]));
    setTimeout(() => (s.destroy(), resolve(data.split("\r\n")[0] || "no response")), waitMs);
  });

// --- 1. what Next sees: Host, X-Forwarded-*, client IP
const echo = async (headers) => {
  const j = json(await req("/api/prototype-front-door/echo", { headers }));
  if (typeof j !== "object") return j;
  const h = j.headers;
  return {
    url: j.url,
    nextUrlOrigin: j.nextUrlOrigin,
    clientIp: j.clientIp,
    privateOrigin: j.privateOrigin,
    host: h.host,
    xff: h["x-forwarded-for"],
    xfHost: h["x-forwarded-host"],
    xfPort: h["x-forwarded-port"],
    xfProto: h["x-forwarded-proto"],
    privateIpHeader: h["x-formbricks-client-ip"],
    connection: h.connection,
  };
};
out.echo = {
  bare: await echo({}),
  xffOneHop: await echo({ "x-forwarded-for": "203.0.113.7" }),
  xffTwoHops: await echo({
    "x-forwarded-for": "198.51.100.9, 203.0.113.7",
    "x-forwarded-proto": "https",
    "x-forwarded-host": "app.example.com",
    "x-forwarded-port": "443",
  }),
  spoofedPrivateHeader: await echo({ "x-formbricks-client-ip": "9.9.9.9" }),
  otherHost: await echo({ host: "survey.example.test" }),
};

// --- 2. health
for (const p of ["/health", "/health/ready"]) {
  const r = await req(p);
  out[p] = { status: r.status, body: json(r) };
}

// --- 3. page render (streamed HTML), RSC payload, static asset
const page = await req("/auth/login", { headers: { accept: "text/html" } });
out.page = {
  status: page.status,
  bytes: page.body?.length,
  chunks: page.arrivals?.length,
  ...pick(
    page,
    "transfer-encoding",
    "content-type",
    "cache-control",
    "vary",
    "connection",
    "keep-alive",
    "content-security-policy"
  ),
};
if (out.page["content-security-policy"]) out.page["content-security-policy"] = "present";
const rsc = await req("/auth/login", { headers: { rsc: "1" } });
out.rsc = {
  status: rsc.status,
  bytes: rsc.body?.length,
  chunks: rsc.arrivals?.length,
  ...pick(rsc, "content-type", "vary", "transfer-encoding"),
};
const asset = /\/_next\/static\/[^"']+\.js/.exec(page.body?.toString() ?? "")?.[0];
if (asset) {
  const path = asset.slice(asset.indexOf("/_next/"));
  const a = await req(path, { headers: { "accept-encoding": "gzip" } });
  const cond = await req(path, { headers: { "if-none-match": a.headers?.etag ?? "x" } });
  out.staticAsset = {
    path: path.replace(/[a-f0-9~_-]{12,}/gi, "<hash>"),
    status: a.status,
    bytes: a.body?.length,
    conditional: cond.status,
    ...pick(a, "content-type", "cache-control", "content-encoding", "content-length"),
  };
}
const img = await req("/favicon.ico");
out.publicFile = {
  status: img.status,
  bytes: img.body?.length,
  ...pick(img, "content-type", "cache-control"),
};
const nf = await req("/_next/static/nope.js");
out.static404 = nf.status;

// --- 4. redirects and rewrites from next.config.mjs
const loc = async (p) => {
  const r = await req(p);
  return { status: r.status, location: r.headers?.location };
};
out.redirects = {
  v1me: await loc("/api/v1/me"),
  projects: await loc("/projects/abc123"),
  envProject: await loc("/environments/e1/project/general"),
  notificationsOptOut: await loc("/account/settings/notifications?type=x"),
  wsAccount: await loc("/workspaces/w1/settings/account/profile"),
};
const rw = await req("/api/v2/organizations/o1/project-teams");
out.internalRewrite = { status: rw.status, body: json(rw) };
const ph = await req("/ingest/static/array.js");
out.posthogStatic = { status: ph.status, bytes: ph.body?.length, ...pick(ph, "content-type") };
const phPost = await req("/ingest/e", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ api_key: "phc_prototype_eng8638", event: "prototype", distinct_id: "eng8638" }),
});
out.posthogPost = { status: phPost.status, body: phPost.body?.toString().slice(0, 80) };
out.ingestChunked411 = (await req("/ingest/e", { method: "POST", chunks: ["{}"] })).status;
out.ingestOver16Mb413 = await raw(
  `POST ${bp}/ingest/e HTTP/1.1\r\nHost: ${base.host}\r\nContent-Length: ${17 * 1024 * 1024}\r\nConnection: close\r\n\r\n`
);

// --- 5. streaming responses: SSE timing, MCP, client disconnect
const sse = await req("/api/prototype-front-door/sse");
out.sse = {
  status: sse.status,
  events: sse.arrivals?.length,
  arrivalsMs: sse.arrivals,
  ...pick(sse, "content-type", "transfer-encoding", "cache-control"),
};
await new Promise((resolve) => {
  const r = http.get(
    {
      host: base.hostname,
      port: base.port,
      path: `${bp}/api/prototype-front-door/sse?n=50&ms=200`,
      agent: false,
    },
    (res) => {
      res.once("data", () => setTimeout(() => (r.destroy(), resolve()), 300));
    }
  );
  r.on("error", resolve);
});
out.sseDisconnect =
  "client aborted after first event; look for 'client disconnect reached Next' in the server log";
const mcp = await req("/api/mcp", {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "proto", version: "0" } },
  }),
});
out.mcpUnauthenticated = {
  status: mcp.status,
  ...pick(mcp, "www-authenticate", "content-type"),
  body: mcp.body?.toString().slice(0, 160),
};
for (const p of [
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/api/mcp",
  "/.well-known/oauth-authorization-server",
  "/.well-known/openid-configuration",
]) {
  const r = await req(p);
  const j = json(r);
  out[p] = {
    status: r.status,
    resource: j?.resource,
    issuer: j?.issuer,
    authorization_servers: j?.authorization_servers,
    authorization_endpoint: j?.authorization_endpoint,
  };
}

// --- 6. uploads: is the body streamed (first chunk early) or buffered; large body
const slow = await req("/api/prototype-front-door/upload", {
  method: "POST",
  chunks: [Buffer.alloc(1024, 1), Buffer.alloc(1024, 2), Buffer.alloc(1024, 3)],
  gapMs: 600,
});
out.uploadSlowChunked = json(slow);
const big = Buffer.alloc(64 * 1024 * 1024, 7);
const t = Date.now();
const bigRes = await req("/api/prototype-front-door/upload", {
  method: "POST",
  headers: { "content-length": big.length * 4 },
  chunks: [big, big, big, big],
});
out.upload256Mb = { ...json(bigRes), clientMs: Date.now() - t };
// early rejection of a declared-oversize body without reading it (storage/import routes rely on this)
out.expect100 = await raw(
  `POST ${bp}/api/prototype-front-door/upload HTTP/1.1\r\nHost: ${base.host}\r\nContent-Length: 5\r\nExpect: 100-continue\r\n\r\n`,
  800
);

// --- 7. header size at the edge of Node's 16 KiB limit
for (const size of [16000, 16250, 16500])
  out[`header${size}`] = (await req("/health", { headers: { "x-pad": "a".repeat(size) } })).status ?? "error";
out.header16100ViaEcho =
  (await req("/api/prototype-front-door/echo", { headers: { "x-pad": "a".repeat(16100) } })).status ??
  "error";

// --- 8. authenticated app page (session cookie round trip, streamed RSC)
if (process.env.CREDS) {
  const c = Object.fromEntries(
    readFileSync(process.env.CREDS, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])
  );
  const login = await req("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: base.origin },
    body: JSON.stringify({ email: c.email, password: c.password }),
  });
  const cookie = (login.headers?.["set-cookie"] ?? []).map((s) => s.split(";")[0]).join("; ");
  out.login = {
    status: login.status,
    cookies: (login.headers?.["set-cookie"] ?? []).map(
      (s) => s.split("=")[0] + " " + s.split(";").slice(1).join(";").trim()
    ),
  };
  const app = await req(`/workspaces/${c.workspace_id}/surveys`, {
    headers: { cookie, accept: "text/html" },
  });
  out.appPage = {
    status: app.status,
    location: app.headers?.location,
    bytes: app.body?.length > 20000 ? ">20k" : app.body?.length,
    chunks: app.arrivals?.length > 1 ? "many" : app.arrivals?.length,
    ttfbBeforeEnd: app.ttfb < app.total,
  };
  const api = await req(`/api/internal/workspaces/${c.workspace_id}`, { headers: { cookie } });
  out.internalApi = { status: api.status };
}

// --- 9. keep-alive across the hop: reuse one client connection with idle gaps around the upstream's 5 s timeout
if (process.env.SLOW) {
  const one = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const res = [];
  for (const gap of [0, 4900, 5000, 5100, 6000]) {
    await new Promise((s) => setTimeout(s, gap));
    const r = await req("/api/prototype-front-door/echo", { useAgent: one });
    res.push(r.status ?? r.error);
  }
  out.keepAliveIdleReuse = res;
  one.destroy();
}
agent.destroy();
console.log(JSON.stringify(out, null, 1));
