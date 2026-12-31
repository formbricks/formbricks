// PROTOTYPE (ENG-8637), throwaway. Drives the same calls against one server and prints a normalized
// transcript (status, headers that matter, body, cookie names + attributes) to diff between servers.
//   node --import tsx parity.ts <baseUrl> <languageCode>  > out.json
import { SEED_CREDENTIALS, SEED_IDS } from "../../../../packages/database/src/seed/constants";

// `x-formbricks-client-ip` is what proxy.ts writes today; without it every caller shares one
// "untrusted-client-ip" bucket (seen: the second run got 429 on sign-in). The front door has to set it.
// A code not yet in the workspace, and a client IP of its own: sign-in is rate limited per IP across servers.
const [base, code = "fr", clientIp = "203.0.113.7"] = process.argv.slice(2);
const origin = new URL(base).origin;
const KEEP = [
  "content-type",
  "cache-control",
  "location",
  "www-authenticate",
  "accept-post",
  "retry-after",
  "vary",
];

const normalize = (text: string) =>
  text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>")
    .replace(/"id":"[a-z0-9]{20,}"/g, '"id":"<id>"')
    .replace(/languages\/[a-z0-9]{20,}/g, "languages/<id>")
    .replace(/^\{"data":\[.*\]\}$/, '{"data":[<rows>]}')
    .replaceAll(`"${code}"`, '"<code>"')
    .replaceAll(origin, "<origin>");

const cookieShape = (setCookie: string) => {
  const [pair, ...attributes] = setCookie.split(";").map((part) => part.trim());
  const name = pair.slice(0, pair.indexOf("="));
  return `${name}=<${pair.length - name.length - 1 > 0 ? "value" : "empty"}>; ${attributes
    .map((attribute) => attribute.replace(/^(Expires)=.*/i, "$1=<date>"))
    .join("; ")}`;
};

const transcript: Record<string, unknown> = {};
const call = async (name: string, path: string, init: RequestInit = {}) => {
  const response = await fetch(`${base}${path}`, { redirect: "manual", ...init });
  const headers: Record<string, string> = {};
  for (const key of KEEP) if (response.headers.has(key)) headers[key] = normalize(response.headers.get(key)!);
  headers["x-request-id"] = response.headers.has("x-request-id") ? "<present>" : "<absent>";
  transcript[name] = {
    status: response.status,
    headers,
    setCookie: response.headers.getSetCookie().map(cookieShape),
    body: normalize(await response.text()),
  };
  return response;
};

const main = async () => {
  const sameOrigin = {
    origin,
    "sec-fetch-site": "same-origin",
    "x-forwarded-for": clientIp,
    "x-formbricks-client-ip": clientIp,
  };
  const json = { ...sameOrigin, "content-type": "application/json" };
  const list = `/api/internal/languages?workspaceId=${SEED_IDS.WORKSPACE}`;

  const signIn = await call("sign-in", "/api/auth/sign-in/email", {
    method: "POST",
    headers: json,
    body: JSON.stringify(SEED_CREDENTIALS.ADMIN),
  });
  const cookie = signIn.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const memberSignIn = await fetch(`${base}/api/auth/sign-in/email`, {
    method: "POST",
    headers: json,
    body: JSON.stringify(SEED_CREDENTIALS.MEMBER),
  });
  const memberCookie = memberSignIn.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const session = { ...sameOrigin, cookie };
  const post = (body: string, headers: Record<string, string> = {}) => ({
    method: "POST",
    headers: { ...json, cookie, ...headers },
    body,
  });

  await call("sign-in wrong password", "/api/auth/sign-in/email", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ ...SEED_CREDENTIALS.ADMIN, password: "wrong-password-1" }),
  });
  await call("get-session", "/api/auth/get-session", { headers: session });
  await call("list allowed", list, { headers: session });
  await call("list no session", list, { headers: sameOrigin });
  await call("list garbage cookie", list, {
    headers: { ...sameOrigin, cookie: "better-auth.session_token=nope" },
  });
  await call("list bad query", "/api/internal/languages?workspaceId=not-an-id!", { headers: session });
  await call("list unknown query key", `${list}&extra=1`, { headers: session });
  await call("list other workspace", "/api/internal/languages?workspaceId=clxxxxxxxxxxxxxxxxxxxxxxx", {
    headers: session,
  });
  await call("create allowed", list, post(JSON.stringify({ code, alias: null })));
  await call("create duplicate", list, post(JSON.stringify({ code, alias: null })));
  await call(
    "create denied (member)",
    list,
    post(JSON.stringify({ code: "ja", alias: null }), { cookie: memberCookie })
  );
  await call("create invalid body", list, post(JSON.stringify({ code: "", alias: 5, extra: true })));
  await call("create malformed json", list, post("{not json"));
  await call("create empty body", list, post(""));
  await call(
    "create text/plain",
    list,
    post(JSON.stringify({ code: "it", alias: null }), { "content-type": "text/plain" })
  );
  await call(
    "create cross-site",
    list,
    post(JSON.stringify({ code: "it", alias: null }), {
      "sec-fetch-site": "cross-site",
      origin: "https://evil.example",
    })
  );
  await call(
    "create 3 MB body",
    list,
    post(JSON.stringify({ code: "it", alias: "x".repeat(3 * 1024 * 1024) }))
  );
  await call(
    "create with request id",
    list,
    post(JSON.stringify({ code: "", alias: null }), { "x-request-id": "proto-req-1" })
  );
  await call("method not allowed", list, { method: "DELETE", headers: session });
  await call("sign-out", "/api/auth/sign-out", { method: "POST", headers: { ...json, cookie }, body: "{}" });
  await call("list after sign-out", list, { headers: session });

  console.log(JSON.stringify(transcript, null, 2));
};

void main();
