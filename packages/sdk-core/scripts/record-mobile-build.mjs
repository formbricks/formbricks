// Records the built mobile file's `{ version, sha256 }` in mobile-build.json, which
// src/mobile.boundary.test.ts checks the file against. Run after `pnpm build`.
//
// The version changes once per release, not with every build: until a version ships, a new build
// is recorded under the same version, and the shells pin their bundled copy by its hash.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const recordPath = resolve(root, "mobile-build.json");

const { version } = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const sha256 = createHash("sha256")
  .update(readFileSync(resolve(root, "dist/mobile.umd.cjs")))
  .digest("hex");

writeFileSync(recordPath, `${JSON.stringify({ version, sha256 }, null, 2)}\n`);
console.log(`mobile-build.json: ${version} ${sha256}`);
