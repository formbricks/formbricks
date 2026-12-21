// Helpers smoke-test.mjs and its check modules share. Dependency-free like smoke-test.mjs: Node >= 20
// built-ins only.
import { spawnSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const CONTINUE_WAIT_ATTEMPTS = 60;

export const fail = (message) => {
  console.error(`FAIL: ${message}`);
  process.exit(1);
};

export const pass = (message) => console.log(`PASS: ${message}`);

// Compose output escapes a literal `$` as `$$`; compose itself unescapes it before starting a container.
export const unescapeCompose = (value) => String(value).replaceAll("$$", "$");

export const readService = (composeJsonPath, serviceName) => {
  const service = JSON.parse(readFileSync(composeJsonPath, "utf8")).services?.[serviceName];
  if (!service) fail(`service "${serviceName}" is missing from the rendered compose file`);
  return service;
};

export const serviceEnvironment = (service) =>
  Object.fromEntries(
    Object.entries(service.environment ?? {})
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([name, value]) => [name, unescapeCompose(value)])
  );

export const sqlString = (value) => `'${String(value).replaceAll("'", "''")}'`;

const base64Url = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

// Mirrors createCubeApiToken in apps/web/modules/ee/analysis/api/lib/cube-config.ts.
export const createToken = (environment, tenantId, actor, extraClaims = {}) => {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url({ alg: "HS256", typ: "JWT" });
  const payload = base64Url({
    tenantId,
    feedbackDirectoryId: tenantId,
    workspaceId: `${tenantId}-workspace`,
    organizationId: `${tenantId}-organization`,
    ...actor,
    scope: "xm:cube:query",
    source: "v3.charts.preview",
    iat: now,
    exp: now + 5 * 60,
    aud: environment.CUBEJS_JWT_AUDIENCE,
    iss: environment.CUBEJS_JWT_ISSUER,
    jti: randomUUID(),
    ...extraClaims,
  });
  const signature = createHmac("sha256", environment.CUBEJS_API_SECRET)
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${signature}`;
};

export const load = async (baseUrl, token, query) => {
  const url = `${baseUrl}/cubejs-api/v1/load?query=${encodeURIComponent(JSON.stringify(query))}`;
  for (let attempt = 1; attempt <= CONTINUE_WAIT_ATTEMPTS; attempt++) {
    const response = await fetch(url, { headers: { Authorization: token } });
    const body = await response.json();
    if (body.error !== "Continue wait") return { status: response.status, body };
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  fail(`Cube still answered "Continue wait" after ${CONTINUE_WAIT_ATTEMPTS} attempts`);
};

/** Rows of a plain SQL query against the smoke Postgres, as arrays of strings. */
export const sqlRows = (postgresContainer, sql) => {
  const result = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      postgresContainer,
      "psql",
      "-v",
      "ON_ERROR_STOP=1",
      "-At",
      "-F",
      "|",
      "-U",
      "postgres",
      "-d",
      "formbricks",
    ],
    { input: sql, encoding: "utf8" }
  );
  if (result.status !== 0) fail(`ground-truth SQL failed: ${result.stderr}`);
  return result.stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("|"));
};
