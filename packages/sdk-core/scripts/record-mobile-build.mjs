// Records the built mobile file's `{ version, sha256 }` in mobile-build.json, which
// src/mobile.boundary.test.ts checks the file against. Run after `pnpm build`.
//
// Refuses a new hash under the recorded version: two different mobile files must never share a
// version, because shells and their bundled copies pin a copy by both.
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

let recorded = null;
try {
  recorded = JSON.parse(readFileSync(recordPath, "utf8"));
} catch {
  // No record yet.
}

if (recorded?.version === version && recorded.sha256 !== sha256) {
  console.error(
    `The mobile file changed but the version is still ${version}. Bump "version" in packages/sdk-core/package.json first.`
  );
  process.exit(1);
}

writeFileSync(recordPath, `${JSON.stringify({ version, sha256 }, null, 2)}\n`);
console.log(`mobile-build.json: ${version} ${sha256}`);
