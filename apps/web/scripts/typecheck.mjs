import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
const configurations = ["app", "modules", "enterprise", "lib", "playwright", "integration", "next"].map(
  (scope) => "tsconfig.typecheck." + scope + ".json"
);

const args = process.argv.slice(2);
const commandLine = ts.parseCommandLine(args);
if (commandLine.errors.length)
  throw new Error(
    commandLine.errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, "\n")).join("\n")
  );
if (
  commandLine.fileNames.length ||
  commandLine.options.project ||
  commandLine.options.watch ||
  commandLine.options.noEmit === false
)
  throw new Error(
    "Scoped typechecking does not support file arguments, a project override, watch mode, or emitting files"
  );

const compile = (compilerArgs) => {
  const result = spawnSync(
    process.execPath,
    ["--max-old-space-size=8192", require.resolve("typescript/lib/tsc.js"), ...compilerArgs],
    { cwd: root, stdio: "inherit" }
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
};
if (commandLine.options.help || commandLine.options.version || commandLine.options.showConfig) {
  compile(["--noEmit", "--project", "tsconfig.typecheck.json", ...args]);
  process.exit(0);
}

const readFiles = (name) => {
  const filename = path.join(root, name);
  const loaded = ts.readConfigFile(filename, ts.sys.readFile);
  if (loaded.error) throw new Error(ts.flattenDiagnosticMessageText(loaded.error.messageText, "\n"));
  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, root, undefined, filename);
  if (parsed.errors.length)
    throw new Error(
      parsed.errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, "\n")).join("\n")
    );
  return parsed.fileNames;
};

// Preserve the original source configuration and every generated Next.js validation file. New
// source directories or generated contracts must be assigned to a bounded compiler scope.
const generatedDirectory = path.join(root, ".next/types");
if (!ts.sys.fileExists(path.join(generatedDirectory, "validator.ts")))
  throw new Error("Next.js route validators are missing; run the package typecheck script to generate them");
const generated = ts.sys.readDirectory(generatedDirectory, [".ts"], undefined, ["**/*.ts"]);
const expected = new Set([...readFiles("tsconfig.typecheck.json"), ...generated]);
const covered = new Set(configurations.flatMap(readFiles));
const missing = [...expected].filter((name) => !covered.has(name));
const additional = [...covered].filter((name) => !expected.has(name));
if (missing.length || additional.length)
  throw new Error(
    "Typecheck scope coverage differs from tsconfig.typecheck.json: " +
      JSON.stringify({ missing, additional })
  );

console.log("Typechecking all " + expected.size + " source files in " + configurations.length + " scopes");
for (const configuration of configurations) {
  console.log("Typecheck " + configuration);
  const scopedArgs = [...args];
  if (commandLine.options.generateTrace)
    scopedArgs.push(
      "--generateTrace",
      path.join(
        commandLine.options.generateTrace,
        configuration.replace("tsconfig.typecheck.", "").replace(".json", "")
      )
    );
  compile(["--noEmit", "--project", configuration, ...scopedArgs]);
}
