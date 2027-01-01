// Loads every package the API server bundle leaves external, the way Node will at run time.
// The bundle loads a route's code on its first request, so a package Node cannot load (a missing
// file extension, a directory import) would otherwise surface as a 500 on one route in production.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const bundle = join(dirname(fileURLToPath(import.meta.url)), "../../dist/api-server");
const externals = JSON.parse(readFileSync(join(bundle, "externals.json"), "utf8"));

const failures = [];
for (const specifier of externals) {
  if (specifier.startsWith("node:")) continue;
  try {
    // Resolved from the bundle's folder, then imported as ES modules are: the bundle is one.
    const entry = import.meta.resolve(specifier, pathToFileURL(join(bundle, "index.mjs")));
    await import(entry);
  } catch (error) {
    // A package may refuse to start without its settings; only a load failure is this check's business.
    const code = error?.code ?? "";
    if (/^ERR_(MODULE_NOT_FOUND|UNSUPPORTED_DIR_IMPORT|PACKAGE_PATH_NOT_EXPORTED|REQUIRE_ESM)$/.test(code)) {
      failures.push(`${specifier}: ${error.message}`);
    }
  }
}

if (failures.length > 0) {
  console.error(
    `The API server bundle imports packages Node cannot load. Bundle them (ssr.noExternal in vite.api-server.config.mts):\n  ${failures.join("\n  ")}`
  );
  process.exit(1);
}
console.log(`API server bundle: ${externals.length} external packages load`);
process.exit(0);
