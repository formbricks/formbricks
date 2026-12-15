import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { format, resolveConfig } from "prettier";

// redirects.generated.json is generated data: edit the bounded source shards instead.
const root = fileURLToPath(new URL("../../", import.meta.url));
const config = path.join(root, "docs/config");
const target = path.join(config, "redirects.generated.json");
const sources = [1, 2, 3].map((index) => path.join(config, "redirects-source-" + index + ".json"));
const check = process.argv.includes("--check");
assert(
  process.argv.slice(2).every((argument) => argument === "--check"),
  "Only --check is supported"
);

const redirects = [];
const seen = new Set();
for (const source of sources) {
  const shard = JSON.parse(await readFile(source, "utf8"));
  assert(Array.isArray(shard), "A redirects source shard must be an array");
  for (const redirect of shard) {
    assert(redirect && typeof redirect.source === "string" && typeof redirect.destination === "string");
    assert(!seen.has(redirect.source), "Duplicate redirect source: " + redirect.source);
    seen.add(redirect.source);
    redirects.push(redirect);
  }
}
const output = await format(JSON.stringify(redirects), {
  ...(await resolveConfig(target)),
  filepath: target,
});
if (check) {
  if ((await readFile(target, "utf8")) !== output)
    throw new Error("Documentation redirects are stale; run node scripts/docs/generate-redirects.mjs");
} else {
  await writeFile(target, output);
}
console.log("Documentation redirects " + (check ? "are current" : "generated") + ": " + redirects.length);
