import { spawnSync } from "node:child_process";

// The typecheck step of `pnpm build`. A build typechecks first, so a release image cannot be built from
// code that does not compile. CI's pull-request gate also runs this exact check as its own required job
// (`Run Typecheck`, which calls the package's `typecheck` script through Turbo), so the jobs there that
// only need a runnable app (E2E, the API v3 contract tests) set CI_SKIP_BUILD_TYPECHECK=1 instead of
// repeating four to five minutes of it per build. Nothing else may set it: the variable is part of the
// build task's cache key (apps/web/turbo.json), so a skipped build is never replayed for a checked one.
if (process.env.CI_SKIP_BUILD_TYPECHECK === "1") {
  console.log("Skipping the build's typecheck (CI_SKIP_BUILD_TYPECHECK=1): the Typecheck job runs it.");
  process.exit(0);
}

const result = spawnSync("pnpm", ["typecheck"], { stdio: "inherit", shell: process.platform === "win32" });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
