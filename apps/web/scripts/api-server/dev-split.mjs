// `pnpm dev:split`: local development with the API server in front, as the container runs in split
// mode. `next dev` cannot listen on a Unix socket, so here it takes a loopback port instead.
// The API server is rebuilt and restarted when its code changes.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const NEXT_PORT = "3001";
const children = [];

const run = (command, args, env = {}) => {
  const child = spawn(command, args, { stdio: "inherit", env: { ...process.env, ...env } });
  children.push(child);
  child.once("exit", (code) => stop(code ?? 1));
  return child;
};

const state = { stopping: false };
const stop = (code) => {
  if (state.stopping) return;
  state.stopping = true;
  for (const child of children) child.kill("SIGTERM");
  process.exitCode = code;
};
process.once("SIGINT", () => stop(0));
process.once("SIGTERM", () => stop(0));

run("pnpm", ["exec", "vite", "build", "--watch", "--config", "vite.api-server.config.mts"]);
run("pnpm", ["exec", "next", "dev", "-H", "127.0.0.1", "-p", NEXT_PORT, "--turbopack"], {
  FORMBRICKS_BEHIND_API_SERVER: "1",
});

// The first build has to finish before there is a server to start.
while (!existsSync("dist/api-server/index.mjs") && !state.stopping) await sleep(250);

if (!state.stopping) {
  run(process.execPath, ["--watch", "--env-file-if-exists=.env", "dist/api-server/index.mjs"], {
    NODE_ENV: "development",
    PORT: process.env.PORT ?? "3000",
    FORMBRICKS_API_ROUTE_GROUPS: process.env.FORMBRICKS_API_ROUTE_GROUPS ?? "all",
    FORMBRICKS_NEXT_DEV_UPSTREAM: `http://127.0.0.1:${NEXT_PORT}`,
  });
}
