// Compares the HTTP behaviour of the two server modes (ADR 0130): the same requests go to a container
// in single mode and to one in split mode with every route group on the API server, and the status,
// headers and body must match. A few answers are also checked against fixed values, so that both
// modes being wrong the same way does not pass.
//
// Usage: node docker/server-modes-compat.mjs <single-mode origin> <split-mode origin>
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";

const [singleOrigin, splitOrigin] = process.argv.slice(2);
assert.ok(
  singleOrigin && splitOrigin,
  "Usage: node docker/server-modes-compat.mjs <single origin> <split origin>"
);

const WORKSPACE = "cm000000000000000000000000";
// The host of the instance's PUBLIC_URL, when it has one (COMPAT_PUBLIC_HOST). The survey and SDK routes
// are then served on that host only, so the requests to them are sent to it.
const PUBLIC_HOST = process.env.COMPAT_PUBLIC_HOST;
const PUBLIC_ONLY = /^\/api\/v[12]\/client\//;
const JSON_TYPE = { "content-type": "application/json" };

/** Sent with the origin's own `Origin`, so origin checks see a same-origin request in both modes. */
const send = (origin, { method = "GET", path, headers = {}, body }) =>
  new Promise((resolve) => {
    const url = new URL(origin);
    const outgoing = httpRequest(
      {
        host: url.hostname,
        port: url.port,
        method,
        // Sent as written: the paths below include ones a URL parser would rewrite.
        path,
        headers: {
          origin,
          ...headers,
          ...(body === undefined ? {} : { "content-length": Buffer.byteLength(body) }),
        },
        timeout: 30_000,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          })
        );
        response.on("error", (error) =>
          resolve({ status: `response error: ${error.code ?? error.message}`, headers: {}, body: "" })
        );
      }
    );
    outgoing.on("timeout", () => outgoing.destroy(new Error("timed out")));
    // A connection the server cuts is an answer too, and must be the same answer in both modes.
    outgoing.on("error", (error) =>
      resolve({ status: `connection error: ${error.code ?? error.message}`, headers: {}, body: "" })
    );
    outgoing.end(body);
  });

// What legitimately differs between two containers, or between two answers of one.
const IGNORED_HEADERS = new Set([
  "date",
  "x-request-id",
  "keep-alive",
  "content-length",
  "transfer-encoding",
  "etag",
]);

const normalize = (text, origin) =>
  text
    .replaceAll(origin, "ORIGIN")
    .replaceAll(new URL(origin).host, "HOST")
    // The policy names the instance by its other loopback name as well.
    .replaceAll(`localhost:${new URL(origin).port}`, "HOST")
    .replaceAll(/'nonce-[^']*'/g, "'nonce-N'")
    .replaceAll(/nonce="[^"]*"/g, 'nonce="N"')
    .replaceAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "UUID")
    .replaceAll(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, "TIME")
    .replaceAll(/(expires|Expires)=[^;]*/g, "Expires=E")
    // What is this account's or this session's own: two sessions of one account differ in these.
    .replaceAll(/"email":"[^"]*"/g, '"email":"EMAIL"')
    .replaceAll(/"(id|userId|token|ipAddress|userAgent|requestId)":"[^"]*"/g, '"$1":"X"')
    .replaceAll(/((?:__Secure-)?formbricks\.[a-z_.]+)=[^;\n]*/g, "$1=V");

const comparable = (response, origin) => ({
  status: response.status,
  headers: Object.fromEntries(
    Object.entries(response.headers)
      .filter(([name]) => !IGNORED_HEADERS.has(name))
      .map(([name, value]) => [name, normalize([value].flat().join("\n"), origin)])
      .sort(([left], [right]) => left.localeCompare(right, "en"))
  ),
  // A page's markup carries build and request identifiers; its status and headers are what is compared.
  body: (response.headers["content-type"] ?? "").includes("text/html")
    ? "(html)"
    : normalize(response.body, origin),
});

/** `expect` holds the fixed part of the answer, checked in both modes. */
const requests = [
  // Health
  { path: "/health", expect: { status: 200, body: '{"status":"ok"}' } },
  { path: "/health/ready", expect: { status: 200 } },
  { path: "/api/v2/health", expect: { status: 200 } },

  // Without credentials, per route group
  { path: "/api/v3/surveys", expect: { status: 401 } },
  { path: `/api/v3/surveys?workspaceId=${WORKSPACE}&limit=5`, expect: { status: 401 } },
  { path: "/api/v3/surveys", headers: { "x-api-key": "fbk_not-a-key" }, expect: { status: 401 } },
  { path: "/api/v1/management/me", expect: { status: 401 } },
  { path: "/api/v1/management/me", headers: { "x-api-key": "not-a-key" }, expect: { status: 401 } },
  { path: "/api/v2/management/responses", expect: { status: 401 } },
  { path: "/api/v2/organizations/o1/project-teams", expect: { status: 401 } },
  { path: "/api/internal/session" },
  { path: "/api/internal/user" },
  { method: "POST", path: "/api/internal/responses", headers: JSON_TYPE, body: "{}" },
  {
    method: "POST",
    path: "/api/v1/management/storage",
    headers: JSON_TYPE,
    body: "{}",
    expect: { status: 401 },
  },
  { path: `/storage/${WORKSPACE}/public/a.png` },
  { path: `/storage/${WORKSPACE}/private/a.pdf` },
  { path: "/api/mcp", expect: { status: 405 } },
  { method: "POST", path: "/api/mcp", headers: JSON_TYPE, body: "{}", expect: { status: 401 } },
  { path: "/api/envoy-auth" },
  { path: "/api/cron/ping" },

  // Methods
  { method: "HEAD", path: "/api/v3/surveys", expect: { status: 401, body: "" } },
  { method: "OPTIONS", path: "/api/v3/surveys", expect: { status: 204 } },
  { method: "PUT", path: "/api/v3/surveys", expect: { status: 405, body: "" } },
  { method: "DELETE", path: "/health" },
  { method: "HEAD", path: "/health" },
  { path: "/api/v3/no-such-route", expect: { status: 404 } },
  { path: "/api/no-such-route", expect: { status: 404 } },

  // Request bodies
  { method: "POST", path: "/api/v3/surveys", headers: JSON_TYPE, body: '{"a":1}', expect: { status: 401 } },
  { method: "POST", path: "/api/v3/surveys", headers: JSON_TYPE, body: "{bad", expect: { status: 401 } },
  {
    method: "POST",
    path: "/api/v3/surveys",
    headers: JSON_TYPE,
    body: JSON.stringify({ pad: "x".repeat(1_000_000) }),
  },
  { method: "POST", path: "/api/v3/surveys", headers: { "content-type": "text/plain" }, body: "plain" },
  { method: "POST", path: "/api/auth/sign-in/email", headers: JSON_TYPE, body: "{bad" },

  // Paths the two routers could read differently
  { path: "/api/v3/surveys/", expect: { status: 308 } },
  { path: "/api/v3/surveys/?limit=1", expect: { status: 308 } },
  { path: "//api/v3/surveys" },
  { path: "/api//v3/surveys" },
  { path: "/API/V3/surveys" },
  { path: "/api/v3/%73urveys" },
  { path: "/api/v3/surveys%2F" },
  { path: "/api/v3/../v3/surveys" },
  { path: "/api/v3/./surveys" },
  { path: "/api/v3/surveys;x=1" },
  { path: "/api/v3/surveys%00" },
  { path: "/api/internal/../v3/surveys" },
  { path: "/storage/../api/v3/surveys" },
  { path: "/storage/%2e%2e/api/v3/surveys" },
  { path: "/storage/..%2Fapi/v3/surveys" },
  { path: `/storage/${WORKSPACE}/public/..%2F..%2Fapi%2Fv3%2Fsurveys` },
  { path: `/storage/${WORKSPACE}/public/my%20file%20(1).png` },
  { path: `/storage/${WORKSPACE}/public/%C3%BCbersicht.pdf` },
  { path: `/storage/${WORKSPACE}/public/%ff.png` },
  { path: "/api/v3/surveys\\..\\x" },
  { path: "http://attacker.example/api/v3/surveys" },
  { path: "/api/v1/me", expect: { status: 308 } },
  { path: "/api/v1/client/og" },

  // The SDK and survey APIs
  { path: `/api/v1/client/${WORKSPACE}/environment`, expect: { status: 404 } },
  {
    method: "OPTIONS",
    path: `/api/v1/client/${WORKSPACE}/environment`,
    headers: { origin: "https://customer.example", "access-control-request-method": "POST" },
    expect: { status: 200 },
  },
  { method: "POST", path: `/api/v1/client/${WORKSPACE}/responses`, headers: JSON_TYPE, body: "{}" },
  {
    method: "POST",
    path: `/api/v2/client/${WORKSPACE}/responses`,
    headers: JSON_TYPE,
    body: '{"surveyId":"x"}',
  },
  { method: "POST", path: `/api/v1/client/${WORKSPACE}/displays`, headers: JSON_TYPE, body: "{}" },
  { path: `/api/v1/client/${WORKSPACE}/user`, expect: { status: 405 } },
  {
    method: "POST",
    path: `/api/v2/client/${WORKSPACE}/user`,
    headers: JSON_TYPE,
    body: '{"userId":"compat-user"}',
  },

  // Authentication
  { path: "/api/auth/get-session", expect: { status: 200, body: "null" } },
  { path: "/api/auth/get-session", headers: { cookie: "formbricks.session_token=forged.signature" } },
  {
    method: "POST",
    path: "/api/auth/sign-in/email",
    headers: JSON_TYPE,
    body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password-1A" }),
    expect: { status: 401 },
  },
  { path: "/api/auth/saml/authorize" },
  { path: "/api/auth/callback/no-such-provider" },
  { path: "/api/auth/list-sessions" },
  { path: "/api/auth/oauth2/authorize" },
  { path: "/.well-known/oauth-authorization-server", expect: { status: 200 } },
  { path: "/.well-known/oauth-protected-resource", expect: { status: 200 } },

  // What Proxy decides before a route runs
  { path: "/api/auth/get-session?callbackUrl=https%3A%2F%2Fattacker.example%2Fx", expect: { status: 400 } },
  { path: "/api/v3/surveys?callbackUrl=%2F%2Fattacker.example", expect: { status: 400 } },
  { path: "/api/v3/surveys?callbackUrl=%2Fworkspaces", expect: { status: 401 } },
  { path: "/api/v3/surveys?callbackUrl=", expect: { status: 401 } },
  { path: "/api/v2/organizations/%zz/project-teams" },
  {
    path: "/api/v3/surveys",
    headers: { cookie: Array.from({ length: 1500 }, (_, index) => `c${index}=v`).join("; ") },
  },

  // What a framework in front could answer by itself
  {
    method: "POST",
    path: "/api/v3/surveys",
    headers: { "content-type": "nonsense" },
    body: "x",
    expect: { status: 401 },
  },
  {
    method: "POST",
    path: "/api/v3/surveys",
    headers: { "content-type": "application/json; charset" },
    body: "{}",
  },
  { method: "POST", path: "/auth/login", headers: { "content-type": "nonsense" }, body: "x" },
  { path: `/api/v1/client/${"a".repeat(5000)}/environment` },
  { path: `/api/v3/surveys/${"a".repeat(5000)}` },

  // Headers a client must not be able to set for itself
  { path: "/api/v3/surveys", headers: { "x-formbricks-client-ip": "203.0.113.7" }, expect: { status: 401 } },
  {
    path: "/api/v3/surveys",
    headers: { "x-forwarded-for": "203.0.113.7, 198.51.100.2" },
    expect: { status: 401 },
  },
  {
    path: "/api/auth/get-session",
    headers: { "x-forwarded-host": "attacker.example", "x-forwarded-proto": "https" },
  },
  { path: "/api/v1/me", headers: { "x-forwarded-host": "attacker.example" } },
  { path: "/api/v3/surveys", headers: { "accept-encoding": "gzip, br" }, expect: { status: 401 } },
  { path: "/api/v3/surveys", headers: { "x-request-id": "chosen-by-the-client" }, expect: { status: 401 } },

  // What Next.js answers in both modes
  // A redirect to the setup page while the instance has no user, the page after that.
  { path: "/auth/login" },
  { method: "HEAD", path: "/auth/login" },
  { path: "/auth/login/" },
  { path: "/no-such-page" },
  { path: "/favicon.ico" },
  { path: "/" },
];

const describe = ({ method = "GET", path, headers = {} }) => {
  const extra = Object.keys(headers).filter((name) => name !== "content-type");
  return `${method} ${path.length > 90 ? `${path.slice(0, 90)}…` : path}${extra.length > 0 ? ` [${extra.join(", ")}]` : ""}`;
};

const failures = [];
let compared = 0;
/**
 * Send one request to both modes and compare the answers. `cookies` holds each mode's own session.
 * Returns the two raw answers.
 */
const check = async (request, cookies = {}) => {
  const forMode = (mode) =>
    cookies[mode] ? { ...request, headers: { ...request.headers, cookie: cookies[mode] } } : request;
  // One after the other: a rate limit counts both containers' requests in the same store.
  const rawSingle = await send(singleOrigin, forMode("single"));
  const rawSplit = await send(splitOrigin, forMode("split"));
  const single = comparable(rawSingle, singleOrigin);
  const split = comparable(rawSplit, splitOrigin);
  compared++;
  const problems = [];
  try {
    assert.deepEqual(split, single);
  } catch (error) {
    problems.push(`split mode differs from single mode:\n${error.message}`);
  }
  for (const [mode, answer] of [
    ["single", single],
    ["split", split],
  ]) {
    for (const [field, expected] of Object.entries(request.expect ?? {})) {
      if (answer[field] !== expected) {
        problems.push(
          `${mode} mode: expected ${field} ${JSON.stringify(expected)}, got ${JSON.stringify(answer[field])}`
        );
      }
    }
  }
  console.log(`${problems.length === 0 ? "same" : "DIFF"} ${single.status} ${describe(request)}`);
  if (problems.length > 0) failures.push(`${describe(request)}\n  ${problems.join("\n  ")}`);
  return { single: rawSingle, split: rawSplit };
};

const onPublicHost = (request) =>
  PUBLIC_HOST && PUBLIC_ONLY.test(request.path) && !request.headers?.host
    ? { ...request, headers: { ...request.headers, host: PUBLIC_HOST } }
    : request;
for (const request of requests) await check(onPublicHost(request));

// The public domain serves the survey and SDK routes only; the other domain does not serve those.
if (PUBLIC_HOST) {
  for (const request of [
    { path: "/api/v3/surveys", headers: { host: PUBLIC_HOST }, expect: { status: 404, body: "" } },
    { path: "/api/v1/management/me", headers: { host: PUBLIC_HOST }, expect: { status: 404, body: "" } },
    { path: "/api/auth/get-session", headers: { host: PUBLIC_HOST } },
    { path: `/api/v1/client/${WORKSPACE}/environment`, headers: { host: PUBLIC_HOST } },
    { path: `/storage/${WORKSPACE}/public/a.png`, headers: { host: PUBLIC_HOST } },
    { path: "/auth/login", headers: { host: PUBLIC_HOST } },
    { path: "/health", headers: { host: PUBLIC_HOST }, expect: { status: 200 } },
    {
      path: `/api/v1/client/${WORKSPACE}/environment`,
      headers: { host: "app.localhost" },
      expect: { status: 404, body: "" },
    },
  ]) {
    await check(request);
  }
}

// With a session. COMPAT_SETUP_TOKEN (the instance's SETUP_TOKEN, on an empty database) creates the first
// administrator; COMPAT_EMAIL and COMPAT_PASSWORD name an account that exists. Without either this part
// is left out, and the script says so.
const setupToken = process.env.COMPAT_SETUP_TOKEN;
const existing = process.env.COMPAT_EMAIL && process.env.COMPAT_PASSWORD;
if (!setupToken && !existing) {
  console.log("skip signed-in requests: set COMPAT_SETUP_TOKEN, or COMPAT_EMAIL and COMPAT_PASSWORD");
} else {
  const account = existing
    ? { email: process.env.COMPAT_EMAIL, password: process.env.COMPAT_PASSWORD }
    : {
        name: "Compat User",
        email: `compat-${randomBytes(6).toString("hex")}@example.com`,
        password: `Aa1!${randomBytes(12).toString("hex")}`,
      };
  const post = (path, body) => ({ method: "POST", path, headers: JSON_TYPE, body: JSON.stringify(body) });
  const cookieOf = (response) =>
    [response.headers["set-cookie"] ?? []]
      .flat()
      .map((cookie) => cookie.split(";")[0])
      .join("; ");

  // The account is created once, in single mode; each mode then signs in to its own session.
  if (!existing) {
    const signUp = await send(singleOrigin, post("/api/internal/signups", { ...account, setupToken }));
    assert.ok(
      signUp.status === 200 || signUp.status === 201,
      `Sign-up failed in single mode: ${signUp.status} ${signUp.body}`
    );
  }
  const credentials = { email: account.email, password: account.password };
  const signIn = await check({ ...post("/api/auth/sign-in/email", credentials), expect: { status: 200 } });
  const cookies = { single: cookieOf(signIn.single), split: cookieOf(signIn.split) };
  assert.ok(
    cookies.single.includes("session_token") && cookies.split.includes("session_token"),
    "Sign-in set no session cookie"
  );

  for (const request of [
    { path: "/api/auth/get-session", expect: { status: 200 } },
    { path: "/api/auth/list-sessions", expect: { status: 200 } },
    { path: "/api/v3/surveys" },
    { path: `/api/v3/surveys?workspaceId=${WORKSPACE}&limit=5` },
    post("/api/v3/surveys", { workspaceId: WORKSPACE, name: "compat" }),
    { path: "/api/v1/management/me" },
    onPublicHost({ path: `/api/v1/client/${WORKSPACE}/environment` }),
    { path: `/storage/${WORKSPACE}/private/a.pdf` },
    // A signed-in browser with a callbackUrl is redirected before the route runs.
    { path: "/api/v3/surveys?callbackUrl=%2Fworkspaces", expect: { status: 307 } },
    { path: "/api/auth/get-session?callbackUrl=https%3A%2F%2Fattacker.example", expect: { status: 400 } },
    post("/api/auth/sign-in/email", { email: account.email, password: "wrong-password-1A" }),
    { ...post("/api/auth/sign-out", {}), expect: { status: 200 } },
    // The signed-out cookies, sent again: the same answer in both.
    { path: "/api/auth/list-sessions" },
  ]) {
    await check(request, cookies);
  }
  // The instance has a user now, so the sign-in page renders.
  await check({ path: "/auth/login", expect: { status: 200 } });
}

// A request body is delivered whole to the same handler in both modes, in one piece or in many.
const chunked = (origin) =>
  new Promise((resolve, reject) => {
    const url = new URL(origin);
    const outgoing = httpRequest(
      {
        host: url.hostname,
        port: url.port,
        method: "POST",
        path: "/api/auth/sign-in/email",
        headers: { origin, ...JSON_TYPE },
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode));
      }
    );
    outgoing.on("error", reject);
    const body = JSON.stringify({ email: "nobody@example.com", password: "wrong-password-1A" });
    outgoing.write(body.slice(0, 10));
    setTimeout(() => outgoing.end(body.slice(10)), 50);
  });
const [singleChunked, splitChunked] = [await chunked(singleOrigin), await chunked(splitOrigin)];
console.log(
  `${singleChunked === splitChunked ? "same" : "DIFF"} ${singleChunked} POST /api/auth/sign-in/email (chunked body)`
);
if (singleChunked !== splitChunked || singleChunked !== 401) {
  failures.push(`chunked sign-in: single ${singleChunked}, split ${splitChunked}, expected 401 from both`);
}

if (failures.length > 0) {
  console.error(`\n${failures.length} of ${compared + 1} requests differ:\n\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\nBoth modes answer all ${compared + 1} requests the same way.`);
