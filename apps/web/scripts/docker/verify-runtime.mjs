import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  X509Certificate,
  createCipheriv,
  createDecipheriv,
  generateKeyPairSync,
  sign,
  verify,
} from "node:crypto";
import { accessSync, constants, existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { userInfo } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { pathToFileURL } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";

const atLeast = (actual, minimum) => {
  const current = actual.split(".").map(Number);
  const required = minimum.split(".").map(Number);
  for (let index = 0; index < required.length; index++) {
    if (current[index] !== required[index]) return current[index] > required[index];
  }
  return true;
};

assert.equal(process.versions.node.split(".")[0], "26", "Runtime must match .nvmrc's Node major");
assert.equal(
  process.versions.openssl.split(".").slice(0, 2).join("."),
  "3.5",
  "Recheck fixes before changing OpenSSL branches"
);
assert.ok(atLeast(process.versions.openssl, "3.5.9"), "Node must use patched OpenSSL");
assert.equal(process.versions.undici.split(".")[0], "8", "Recheck fixes before changing Undici majors");
// 8.12.4 carries the October and November 2026 Undici advisories (8.12.2 and 8.12.4 releases).
assert.ok(atLeast(process.versions.undici, "8.12.4"), "Node's built-in fetch must use patched Undici");
assert.equal(process.versions.modules, "147", "Native addons must retain the Node 26 ABI");
assert.deepEqual(Intl.DateTimeFormat.supportedLocalesOf(["de", "es", "ja"]), ["de", "es", "ja"]);

// Node trusts the root list compiled into its binary (ENG-4065: Node 24.22.1 and 26.12.1 and later drop the emSign roots
// behind the compromised eMudhra intermediates and block those intermediates' keys). Check that the bundled
// list is the default, so the OS CA store never decides trust, and that the compromised root is not in it.
// verify-tls.mjs then proves the behaviour with real handshakes.
const EMSIGN_ECC_ROOT_G3_SHA256 = "86a1ecba089c4a8d3bbe2734c612ba341d813e043cf9e8a862cd5c57a36bbe6b";
assert.match(
  execFileSync(process.execPath, ["--help"], { encoding: "utf8" }),
  /--use-bundled-ca\s+use bundled CA store\s+\(default\)/,
  "Node must default to its bundled CA store"
);
assert.ok(tls.rootCertificates.length > 100, "Node's bundled CA list must be present");
assert.ok(
  !tls.rootCertificates.some(
    (pem) =>
      new X509Certificate(pem).fingerprint256.replaceAll(":", "").toLowerCase() === EMSIGN_ECC_ROOT_G3_SHA256
  ),
  "Node's bundled CA list must not trust the compromised eMudhra root"
);

// Prisma's schema engine verifies database TLS against the OS bundle instead. The Dockerfile deselects every
// emSign root from it, since Debian still ships roots Mozilla has dropped or distrusts. The distroless base
// has no OpenSSL directory to find the bundle through, so its SSL_CERT_FILE must keep naming it.
const OS_CA_BUNDLE = "/etc/ssl/certs/ca-certificates.crt";
// eslint-disable-next-line turbo/no-undeclared-env-vars -- Set by the base image, read while the image is built.
assert.equal(process.env.SSL_CERT_FILE, OS_CA_BUNDLE, "SSL_CERT_FILE must name the OS CA bundle");
const osRoots = readFileSync(OS_CA_BUNDLE, "utf8").match(
  /-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g
);
assert.ok(osRoots?.length > 100, "OS CA bundle must be present");
const emSignRoots = osRoots
  .map((pem) => new X509Certificate(pem).subject)
  .filter((subject) => /CN=emSign /.test(subject));
assert.deepEqual(emSignRoots, [], "OS CA bundle must not trust emSign roots");

const message = Buffer.from("Formbricks runtime smoke");
assert.deepEqual(inflateSync(deflateSync(message)), message);

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
assert.ok(verify("sha256", message, publicKey, sign("sha256", message, privateKey)));

const key = Buffer.alloc(32, 1);
const iv = Buffer.alloc(12, 2);
const cipher = createCipheriv("aes-256-gcm", key, iv);
const encrypted = Buffer.concat([cipher.update(message), cipher.final()]);
const decipher = createDecipheriv("aes-256-gcm", key, iv);
decipher.setAuthTag(cipher.getAuthTag());
assert.deepEqual(Buffer.concat([decipher.update(encrypted), decipher.final()]), message);
// The runtime is distroless: a shell, a package manager or coreutils coming back means the base changed.
for (const path of ["/bin/sh", "/bin/bash", "/usr/bin/env", "/usr/bin/apt-get", "/usr/bin/dpkg"]) {
  assert.ok(!existsSync(path), `${path} must stay outside the runtime image`);
}
console.log("Runtime crypto, compression, locales, CA trust and patched dependency versions verified");

if (process.argv.includes("--dependencies")) {
  const require = createRequire(join(process.cwd(), "apps/web/package.json"));

  // Minimum patched versions for every npm package in the live Inspector finding inventory.
  // Inspect nested copies too: a safe hoisted version does not fix an older transitive install.
  const minimumVersions = {
    next: "16.4.5",
    "@grpc/grpc-js": "1.14.5",
    sharp: "0.35.5",
    "ip-address": "10.7.1",
    mysql2: "3.23.1",
    "source-map-js": "1.2.2",
    "@opentelemetry/instrumentation-cassandra-driver": "0.66.0",
    "@opentelemetry/instrumentation-knex": "0.65.0",
    "@opentelemetry/instrumentation-mongoose": "0.67.0",
    "@opentelemetry/instrumentation-mysql": "0.67.0",
    "@opentelemetry/instrumentation-mysql2": "0.67.0",
    "@opentelemetry/instrumentation-oracledb": "0.46.0",
    "@opentelemetry/instrumentation-pg": "0.73.0",
    "@opentelemetry/instrumentation-tedious": "0.40.0",
  };
  for (const file of readdirSync(".", { recursive: true, withFileTypes: true })) {
    if (!file.isFile() || file.name !== "package.json") continue;
    const path = join(file.parentPath, file.name);
    if (!path.includes("node_modules/")) continue;
    const { name, version } = JSON.parse(readFileSync(path, "utf8"));
    assert.notEqual(name, "sprintf-js", `${path} must stay outside the runner`);
    const minimum =
      name === "undici"
        ? { 6: "6.28.1", 7: "7.29.1", 8: "8.10.2" }[version.split(".")[0]]
        : minimumVersions[name];
    if (name === "undici") assert.ok(minimum, `${path} uses an unverified Undici major`);
    if (minimum) assert.ok(atLeast(version, minimum), `${path} has vulnerable ${name}@${version}`);
  }

  // SQL Server is never selected by Formbricks' PostgreSQL-only Jackson configuration.
  // Fail the image build if tracing starts shipping its vulnerable dependency chain again.
  for (const name of ["mssql", "tedious", "sprintf-js"]) {
    assert.throws(
      () => require.resolve(name),
      { code: "MODULE_NOT_FOUND" },
      `${name} must stay outside the runner`
    );
  }

  // Runtime migrations import uuid v7 from the database package's own install, not the hoisted version.
  const { v7 } = await import(
    pathToFileURL(createRequire(join(process.cwd(), "package.json")).resolve("uuid")).href
  );
  assert.equal(typeof v7, "function", "uuid v7 missing in runtime image");

  const { DataSource } = require("typeorm");
  const dataSource = new DataSource({
    type: "postgres",
    url: "postgresql://smoke:smoke@127.0.0.1:5432/smoke",
  });
  assert.equal(dataSource.options.type, "postgres");
  console.log("SAML PostgreSQL driver loads without SQL Server dependencies");
}

// The finished image, checked as the user the container runs as.
if (process.argv.includes("--image")) {
  const root = process.cwd();
  // UID 1001 and GID 101 match the earlier images, so existing upload volumes keep their ownership.
  assert.deepEqual(
    (({ uid, gid, username, homedir }) => ({ uid, gid, username, homedir }))(userInfo()),
    { uid: 1001, gid: 101, username: "nextjs", homedir: "/home/nextjs" },
    "The image must run as nextjs (1001:101)"
  );
  // The migration runner replaces its staging directory, and uploads and SAML connections are volumes.
  for (const path of [
    "packages/database",
    "packages/database/.prisma-migrations",
    "apps/web/uploads",
    "apps/web/saml-connection",
  ]) {
    accessSync(join(root, path), constants.W_OK);
  }
  // The commands Compose, the chart and operators start by name. Each is a link to a script that names
  // Node in its first line, since nothing else in the image could start it.
  for (const command of [
    "formbricks-authzed",
    "formbricks-authzed-initialize",
    "formbricks-authzed-prepare",
    "formbricks-migrate",
  ]) {
    const script = realpathSync(join("/usr/local/bin", command));
    assert.equal(script, join(root, "bin", `${command}.mjs`), `${command} must link to its script`);
    accessSync(script, constants.X_OK);
    assert.ok(
      readFileSync(script, "utf8").startsWith("#!/usr/local/bin/node\n"),
      `${command} must name Node`
    );
  }
  // The migration runner starts the Prisma CLI this way. Its schema engine is a native binary that links the
  // base image's OpenSSL, so naming the engine proves the CLI and the engine both start without a shell.
  const prismaVersion = execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "--version"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, DATABASE_URL: "postgresql://smoke:smoke@127.0.0.1:5432/smoke" },
  });
  assert.match(
    prismaVersion,
    /^Schema Engine\s*: schema-engine-cli [0-9a-f]{40} /m,
    "Prisma's schema engine must start"
  );

  // Pino loads transport code in worker threads via dynamic require(), which Next's file tracing misses.
  // Load the OpenTelemetry transport the way the app does, from apps/web, and fail on any transport error.
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:4318";
  process.chdir(join(root, "apps/web"));
  const pino = createRequire(join(root, "apps/web/package.json"))("pino");
  const fail = (error) => {
    console.error(error);
    process.exit(1);
  };
  process.on("uncaughtException", fail);
  process.on("unhandledRejection", fail);
  const logger = pino({
    transport: {
      target: join(root, "node_modules/pino-opentelemetry-transport/lib/pino-opentelemetry-transport.js"),
      options: {
        loggerName: "formbricks-build-smoke",
        serviceVersion: "0.0.0",
        resourceAttributes: { "service.name": "formbricks-build-smoke", "service.version": "0.0.0" },
      },
    },
  });
  logger[pino.symbols.streamSym]?.on?.("error", fail);
  logger.info("pino otel transport smoke check");
  setTimeout(() => {
    console.log("Runtime user, writable paths, commands and log transport verified");
    process.exit(0);
  }, 1000);
}
