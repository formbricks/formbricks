import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isUntracedPackageFile } from "../../next-config/untraced-packages.mjs";
import { runtimeInventory, verifyNextAssets, verifyNextRuntime } from "./verify-next-runtime.mjs";

const API_SERVER = "dist/api-server";

/**
 * Every file the API server bundle loads at run time, relative to the repository root: the bundle
 * itself and the packages it leaves external, found the way Next.js finds a standalone server's.
 * Next.js traces only what its own routes import, which leaves out what only the API server uses.
 */
export async function traceApiServer(web) {
  const repository = resolve(web, "../..");
  const bundle = join(web, API_SERVER);
  const entries = readdirSync(bundle, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile() && file.name.endsWith(".mjs"))
    .map((file) => join(file.parentPath, file.name));
  const { nodeFileTrace } = createRequire(import.meta.url)("next/dist/compiled/@vercel/nft");
  const { fileList } = await nodeFileTrace(entries, {
    base: repository,
    processCwd: repository,
    // What Next.js leaves out of its own trace (outputFileTracingExcludes) stays out of this one.
    ignore: isUntracedPackageFile,
  });
  return [...fileList].toSorted((left, right) => left.localeCompare(right, "en"));
}

function addApiServer(web, root, files) {
  const repository = resolve(web, "../..");
  for (const file of files) {
    const target = join(root, file);
    // Next.js already placed what both servers share; its copy stays.
    if (lstatSync(target, { throwIfNoEntry: false })) continue;
    mkdirSync(dirname(target), { recursive: true });
    const source = join(repository, file);
    // A workspace package is a link to its folder, whose files the trace lists on their own.
    if (lstatSync(source).isSymbolicLink()) symlinkSync(readlinkSync(source), target);
    else cpSync(source, target);
  }
}

export function assembleNextRuntime(web, root, deploymentId, variant, apiServerFiles = []) {
  // Assemble within the SAME build step, before any independently cached COPY can mix two compilations.
  rmSync(root, { recursive: true, force: true });
  cpSync(join(web, ".next/standalone"), root, { recursive: true, verbatimSymlinks: true });
  const target = join(root, "apps/web");
  mkdirSync(join(target, ".next"), { recursive: true });
  cpSync(join(web, ".next/static"), join(target, ".next/static"), {
    recursive: true,
    verbatimSymlinks: true,
  });
  cpSync(join(web, "public"), join(target, "public"), { recursive: true, verbatimSymlinks: true });
  addApiServer(web, root, apiServerFiles);
  cpSync(join(web, "scripts/docker/server.js"), join(target, "online-server.js"));
  cpSync(join(web, "scripts/docker/shutdown.js"), join(target, "shutdown.js"));
  cpSync(join(web, "scripts/docker/verify-next-runtime.mjs"), join(root, "verify-next-runtime.mjs"));
  verifyNextAssets(root, deploymentId);
  writeFileSync(
    join(root, "next-runtime.json"),
    JSON.stringify({ version: 1, deploymentId, variant, files: runtimeInventory(root) })
  );
  verifyNextRuntime(root, deploymentId, variant);
  console.log("Next runtime assembled and verified");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  // CI supplies an identity before Docker computes cache keys. Local Docker builds remain supported.
  const deploymentId = process.env.FORMBRICKS_DEPLOYMENT_ID || `local-${randomUUID()}`;
  // eslint-disable-next-line turbo/no-undeclared-env-vars -- Artifact metadata is assembled outside the Turbo task graph.
  const variant = process.env.FORMBRICKS_BUILD_VARIANT || "local";
  const web = join(process.cwd(), "apps/web");
  rmSync(join(web, ".next"), { recursive: true, force: true });
  // Corepack installs this shim in the Docker installer's root-owned executable directory.
  const build = spawnSync("/usr/local/bin/pnpm", ["build", "--filter=@formbricks/web..."], {
    stdio: "inherit",
    env: { ...process.env, FORMBRICKS_DEPLOYMENT_ID: deploymentId },
  });
  if (build.error) throw build.error;
  if (build.status !== 0) process.exit(build.status || 1);

  const apiServerFiles = existsSync(join(web, API_SERVER)) ? await traceApiServer(web) : [];
  assembleNextRuntime(web, join(process.cwd(), "next-runtime"), deploymentId, variant, apiServerFiles);
}
