# Working in a Fresh Container

Read before the first test, `pnpm db:up`, app start or Playwright run in a cloud container or sandbox.
`<scratch>` is any directory outside the repo.

## Node

`apps/web` tests need the Node version in `.nvmrc`. On Node 22, Vitest dies at start with
`bad option: --no-webstorage`. Install the pinned version beside the container's own:

```bash
V=$(cat .nvmrc); F="node-v$V-linux-x64"; mkdir -p <scratch>/node
(cd <scratch>/node && curl -sSfO "https://nodejs.org/dist/v$V/$F.tar.xz" &&
  curl -sSf "https://nodejs.org/dist/v$V/SHASUMS256.txt" | grep "$F.tar.xz" | sha256sum -c - &&
  tar -xJf "$F.tar.xz")
```

Then start every command that runs tests or the app with this, from the repo root:

```bash
export PATH="<scratch>/node/node-v$(cat .nvmrc)-linux-x64/bin:$PATH"
```

## Docker

**Not installed** (`docker: command not found`): on Ubuntu 24.04, as root, run
`apt-get update && apt-get install -y docker.io docker-compose-v2`. Then start the daemon.

**Not running** (`failed to connect to the docker API`): start the daemon yourself. This needs root and a
container that is privileged or is its own VM.

```bash
(dockerd > <scratch>/dockerd.log 2>&1 &)
for i in $(seq 1 30); do docker info >/dev/null 2>&1 && break; sleep 1; done
```

**`429 Too Many Requests` from `registry-1.docker.io`**: Docker Hub limits anonymous pulls. Pull through
Google's mirror: write the config (merge the key into an existing `daemon.json`), restart the daemon, then
rerun `pnpm db:up`, because the restart stops the containers.

```bash
mkdir -p /etc/docker && echo '{"registry-mirrors":["https://mirror.gcr.io"]}' > /etc/docker/daemon.json
pkill -x dockerd; while pgrep -x dockerd >/dev/null; do sleep 1; done
(dockerd > <scratch>/dockerd.log 2>&1 &)
```

## The app

```bash
pnpm db:up && pnpm db:migrate:dev && pnpm db:seed
pnpm go   # run in the background; ready when http://localhost:3000/auth/login answers 200
```

Seed logins and the fixed ids of the seeded workspace and surveys are in
`packages/database/src/seed/constants.ts`.

**Licence-gated features.** `pnpm go` runs through Turbo, which drops an `ENTERPRISE_LICENSE_KEY` set only in
the container's environment: gated features then look unlicensed, and nothing is logged. Once `pnpm go` has
built the packages, stop it and start the app with `pnpm --filter @formbricks/web go`, which keeps the shell's
variables. For a key that works across disposable containers, or a `403` from the licence check, read
`docs/development/technical-handbook/license-check.mdx`.

## Playwright specs

Set `RATE_LIMITING_DISABLED=1` in `.env` and restart the app, as CI does; otherwise fixture sign-ins fail with
HTTP 429. Then, from the repo root:

```bash
bash scripts/e2e-authzed.sh project   # needs jq and psql (postgresql-client)
PW_WORKERS=1 pnpm test:e2e:local <spec>
```

- `project` marks the survey scope ready. Without it, a new survey is never restricted, so specs about
  restricted surveys fail.
- One worker, because parallel specs slow the dev server past the 5-second assertion timeouts. A route's
  first compile can too: open the spec's pages once before you run it.
- `billing.spec.ts` needs a second server in Cloud mode; `playwright.config.ts` says how to point at it.

CI also starts an AuthZed outbox worker, because its app runs with `NODE_ENV=test`, which turns off the app's
own delivery job. The dev server delivers the outbox itself every few seconds. If specs still fail with
`outbox rows … undelivered after 20s`, check `pnpm authzed:health`, then run CI's worker:

```bash
export RUNNER_TEMP=<scratch> GITHUB_ENV=<scratch>/e2e.env
bash scripts/e2e-authzed.sh start     # logs to authzed-outbox.log; delete it afterwards
set -a; . "$GITHUB_ENV"; set +a
bash scripts/e2e-authzed.sh verify    # after the specs: checks the worker is alive, then stops it
```
