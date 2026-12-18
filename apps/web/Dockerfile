# syntax=docker/dockerfile:1.20
# The syntax line must stay first: `COPY --parents` below needs Dockerfile frontend 1.20.

# Node is the official release binary from nodejs.org, taken from the Docker Official Image and pinned by
# digest; Dependabot moves the digests (.github/dependabot.yml). The tag must hold the exact .nvmrc version,
# which node-version-alignment.test.ts enforces. glibc is a Tier 1 Node platform; Alpine's musl is not.
#
# The binary embeds OpenSSL and Mozilla's root CA list, so TLS and CA fixes arrive as Node security
# releases (a new .nvmrc version), not as OS package upgrades. Node trusts its bundled list, not the OS
# store; that list also blocks the compromised eMudhra intermediates (ENG-4065), and NODE_EXTRA_CA_CERTS
# adds private CAs on top.
FROM node:26.15.1-trixie-slim@sha256:733cc443cf6497f7bbaa3e522c0367f36a806b53713eae68cbc28bfbc5e8849b AS base

# The runtime is distroless: glibc, libstdc++, OpenSSL (libssl3t64), CA certificates and tzdata, with no
# shell, package manager or coreutils (ENG-7336). Nothing can therefore run a shell command in this image:
# every RUN in the stages built on it is in exec form, and the entry points are Node scripts. Dependabot
# moves the digest, which is where Debian security fixes for those libraries arrive.
#
# It is the `cc` image with the Node binary copied in, not distroless' own `nodejs` image: that one ships
# whichever Node release its digest was built with, so the Node version would follow the base image
# instead of .nvmrc.
FROM gcr.io/distroless/cc-debian13:latest@sha256:d3060f1f46d2e4b2e11b5dfc1244df4402ec9f3e3cc2ecca5eae6bd1ee76890a AS distroless

# Everything the runtime needs that takes a shell to produce, laid out under /rootfs as it sits in the
# image and copied there in one step.
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime-files
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends ca-certificates libatomic1 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=distroless /etc/passwd /etc/group /rootfs/etc/
# The official image drops Node's license file, which redistributing the binary requires.
# Fetched outside /rootfs: ADD would give the directories it creates there the file's own mode.
ADD --checksum=sha256:1566d3e45ef9276ddbf693d9eb7e4fa60d25261c13f9feebb800158294d88cc8 \
    https://raw.githubusercontent.com/nodejs/node/v26.15.1/LICENSE /tmp/node-LICENSE
# - libatomic1 is the one library the Node binary links that the distroless image lacks. It is copied with
#   its dpkg record, in the form distroless keeps them, so image scanners still see the package.
# - Prisma's schema engine, which runs the migrations, verifies database TLS against the OS CA bundle; Node
#   itself does not read it. Debian's bundle still ships emSign roots that Mozilla and Node have dropped or
#   distrust (ENG-4065), so they are deselected here; verify-runtime.mjs fails the build if one comes back.
# - UID 1001 and GID 101 match the earlier Alpine and Debian images, so existing upload volumes keep their
#   ownership. The home directory holds only what the image puts there (no /etc/skel files).
# - The migration runner replaces its staging directory under packages/database, and uploads and SAML
#   connections are volumes, so those directories belong to nextjs.
# - The commands are links to scripts under /home/nextjs/bin, which name Node in their first line.
RUN set -eu; \
    sed -i -E 's#^(mozilla/emSign_.*\.crt)$#!\1#' /etc/ca-certificates.conf; \
    update-ca-certificates --fresh > /dev/null; \
    install -D -m 644 /etc/ssl/certs/ca-certificates.crt /rootfs/etc/ssl/certs/ca-certificates.crt; \
    install -D -m 644 /tmp/node-LICENSE /rootfs/usr/local/share/doc/node/LICENSE; \
    dpkg-query -L libatomic1 | while read -r path; do \
      if [ -L "$path" ] || [ ! -d "$path" ]; then cp -a --parents "$path" /rootfs; fi; \
    done; \
    mkdir -p /rootfs/var/lib/dpkg/status.d; \
    dpkg-query --status libatomic1 | grep -v '^Status:' > /rootfs/var/lib/dpkg/status.d/libatomic1; \
    cp /var/lib/dpkg/info/libatomic1:*.md5sums /rootfs/var/lib/dpkg/status.d/libatomic1.md5sums; \
    echo 'nextjs:x:101:' >> /rootfs/etc/group; \
    echo 'nextjs:x:1001:101::/home/nextjs:/sbin/nologin' >> /rootfs/etc/passwd; \
    home=/rootfs/home/nextjs; \
    mkdir -p "$home/packages/database/.prisma-migrations" "$home/apps/web/uploads" \
      "$home/apps/web/saml-connection" /rootfs/usr/local/bin; \
    chown -R 1001:101 "$home"; \
    chown 0:0 "$home/packages" "$home/apps"; \
    for command in formbricks-authzed formbricks-authzed-prepare formbricks-migrate; do \
      ln -s "/home/nextjs/bin/$command.mjs" "/rootfs/usr/local/bin/$command"; \
    done

FROM distroless AS runtime-base
COPY --from=runtime-files /rootfs/ /
# Only the node binary: no npm, npx, corepack or yarn.
COPY --from=base /usr/local/bin/node /usr/local/bin/node
RUN --mount=type=bind,source=apps/web/scripts/docker/verify-runtime.mjs,target=/tmp/verify-runtime.mjs \
    ["node", "/tmp/verify-runtime.mjs"]

#
## step 1: Install & build
#
FROM base AS installer

# Enable corepack and prepare pnpm
RUN npm install --ignore-scripts -g corepack@0.35.0
RUN corepack enable
RUN corepack prepare pnpm@11.7.0 --activate

# Increase Node.js memory limit as a regular build argument
ARG NODE_OPTIONS="--max_old_space_size=8192"
ENV NODE_OPTIONS=${NODE_OPTIONS}

# pnpm 11 checks node_modules against the manifests before every `pnpm run` and, by default,
# silently re-installs on drift — without --ignore-scripts or the store mount below. Fail instead.
ENV pnpm_config_verify_deps_before_run=error

# Set the working directory
WORKDIR /app

# Copy only what the install reads, so a source-only change reuses the install layer. Everything
# that busts this layer (the secrets script, BASE_PATH) is declared after it. xlsx is a `file:`
# dependency on a tarball under apps/web/vendor, so the install needs that directory too. Keep these
# COPYs in sync with the timestamp reset after `COPY . .` below.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY patches ./patches
COPY --parents apps/*/package.json packages/*/package.json docker/package.json ./
COPY apps/web/vendor ./apps/web/vendor

# Install the dependencies. The store and metadata cache live in cache mounts rather than the layer:
# a persistent builder (Depot) re-links from a warm store when a manifest changes, and a cold one
# just downloads as before. No --offline: the release-age re-check (trustLockfile: false in
# pnpm-workspace.yaml) needs registry metadata whenever the cache mount is empty.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    --mount=type=cache,id=pnpm-cache,target=/root/.cache/pnpm \
    pnpm install --ignore-scripts --frozen-lockfile --prefer-offline --store-dir=/pnpm/store

# Copy the secrets handling script
COPY apps/web/scripts/docker/read-secrets.sh /tmp/read-secrets.sh
RUN chmod +x /tmp/read-secrets.sh

# Target architecture - automatically provided by Docker in multi-platform builds
# but needs explicit declaration for some build systems (like Depot)
ARG TARGETARCH

# Base path for the application (optional)
ARG BASE_PATH=""
ENV BASE_PATH=${BASE_PATH}

# Prepare the build
COPY . .

# Before each `pnpm run`, pnpm 11 re-checks every install input whose mtime is newer than the install's
# last validation: a newer patch fails as "Patches were modified", a newer manifest gets a deep check
# against the lockfile that rejects apps/web's `file:` tarball dependency. A reused install layer
# (Depot's persistent cache) is always older than this checkout, so COPY . . above makes every install
# input look newer. Their content is exactly what the install read (the COPYs before it are its cache
# key), so set their timestamps back to before the install, as a fresh install would leave them. The
# list mirrors those COPYs. Not `COPY --exclude`: BuildKit then follows the apps/web/.env symlink to the
# root .env, which stays out of the context.
RUN touch -c -t 200001010000 pnpm-lock.yaml pnpm-workspace.yaml package.json docker/package.json \
      apps/*/package.json packages/*/package.json \
    && find patches apps/web/vendor -type f -exec touch -t 200001010000 {} +

# Create a .env file
RUN touch apps/web/.env

# Build the database package first. `pnpm generate` loads prisma.config.ts, which
# resolves DATABASE_URL via Prisma's env() helper and throws when it is unset. Mount
# the secret and run through the secret reader so a build-time fallback is supplied
# (mirrors the web build below); prisma generate never connects to the database.
RUN --mount=type=secret,id=database_url \
    /tmp/read-secrets.sh pnpm build --filter=@formbricks/database

# Public inputs participate in Docker cache keys; credentials remain secret mounts.
ARG FORMBRICKS_DEPLOYMENT_ID=""
ARG FORMBRICKS_BUILD_VARIANT="local"

# Node's slim image has no OS CA store, and sentry-cli is a native binary that reads only that store, not
# Node's bundled list. It calls Sentry only on a release build (next.config.mjs), which then fails on TLS
# without this bundle. Taken from runtime-base so the build trusts the same curated roots as the runtime.
COPY --from=runtime-base /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt

# Build the project using our secret reader script
# This mounts the secrets only during this build step without storing them in layers
RUN --mount=type=secret,id=database_url \
    --mount=type=secret,id=encryption_key \
    --mount=type=secret,id=redis_url \
    --mount=type=secret,id=hub_api_url \
    --mount=type=secret,id=hub_api_key \
    --mount=type=secret,id=cubejs_api_url \
    --mount=type=secret,id=cubejs_api_secret \
    --mount=type=secret,id=sentry_auth_token \
    --mount=type=secret,id=posthog_key \
    /tmp/read-secrets.sh node apps/web/scripts/docker/build-next-runtime.mjs

#
## step 2: setup production runner
#
FROM runtime-base AS runner

# The application and migrations invoke Node directly; the runtime contains no npm/npx or build headers.
WORKDIR /home/nextjs

# Ownership and modes are set as each path is copied, since nothing here can run chown or chmod. Paths
# without --chown belong to root, so the app cannot rewrite them.
ARG FORMBRICKS_DEPLOYMENT_ID=""
ARG FORMBRICKS_BUILD_VARIANT="local"
LABEL com.formbricks.build.identity=$FORMBRICKS_DEPLOYMENT_ID
LABEL com.formbricks.build.variant=$FORMBRICKS_BUILD_VARIANT
COPY --from=installer --chown=nextjs:nextjs --chmod=755 /app/next-runtime ./
# Exec form expands no variables: the verifier reads the build identity and variant from the two ARGs,
# which every RUN receives in its environment.
RUN ["node", "verify-next-runtime.mjs"]

COPY --from=installer --chmod=644 /app/apps/web/next.config.mjs .

COPY --from=installer --chmod=644 /app/apps/web/package.json .

COPY --from=installer --chown=nextjs:nextjs --chmod=444 /app/apps/web/dist/docker/validate-env.mjs ./validate-env.mjs

# Files 444 and the directories below the top one 555.
COPY --from=installer --chown=nextjs:nextjs --chmod=a=rX /app/apps/web/dist/authzed-cli ./authzed-cli

# The container's entry points: the CMD below, and the commands /usr/local/bin links to.
COPY --chmod=555 apps/web/scripts/docker/start.mjs apps/web/scripts/docker/run-step.mjs \
    apps/web/scripts/docker/formbricks-migrate.mjs apps/web/scripts/docker/formbricks-authzed.mjs \
    apps/web/scripts/docker/formbricks-authzed-prepare.mjs ./bin/

COPY --from=installer --chmod=644 /app/prisma.config.mjs ./prisma.config.mjs

COPY --from=installer --chown=nextjs:nextjs --chmod=644 /app/packages/database/package.json ./packages/database/package.json

COPY --from=installer --chown=nextjs:nextjs --chmod=755 /app/packages/database/schema ./packages/database/schema

# The migration runner invokes `prisma migrate deploy --config packages/database/prisma.config.ts`
COPY --from=installer --chown=nextjs:nextjs --chmod=644 /app/packages/database/prisma.config.ts ./packages/database/prisma.config.ts

COPY --from=installer --chown=nextjs:nextjs --chmod=755 /app/packages/database/dist ./packages/database/dist

# Copy Prisma v7 generated client output and runtime packages used by the
# generated client, Prisma CLI config loader, and PostgreSQL driver adapter.
COPY --from=installer --chown=nextjs:nextjs --chmod=755 /app/packages/database/generated ./packages/database/generated

COPY --from=installer --chown=nextjs:nextjs --chmod=755 /app/node_modules/@prisma ./node_modules/@prisma

# The migration runner starts this package's CLI with Node (node_modules/prisma/build/index.js).
COPY --from=installer --chown=nextjs:nextjs --chmod=755 /app/node_modules/prisma ./node_modules/prisma

COPY --from=installer --chmod=755 /app/node_modules/dotenv ./node_modules/dotenv

# @prisma/config + its transitive chain. Required at runtime because the
# Prisma CLI hard-requires `@prisma/config` at module load (every invocation
# of `prisma migrate deploy`, including the one at container boot). Removing
# any of these triggers MODULE_NOT_FOUND from inside @prisma/config or its
# deps. Do NOT trim this list without first relocating migrations out of the
# runtime image (e.g. via a dedicated K8s migration job + SKIP_STARTUP_MIGRATION=true).
COPY --from=installer --chmod=755 /app/node_modules/@standard-schema ./node_modules/@standard-schema
COPY --from=installer --chmod=755 /app/node_modules/c12 ./node_modules/c12
COPY --from=installer --chmod=755 /app/node_modules/confbox ./node_modules/confbox
COPY --from=installer --chmod=755 /app/node_modules/deepmerge-ts ./node_modules/deepmerge-ts
COPY --from=installer --chmod=755 /app/node_modules/defu ./node_modules/defu
COPY --from=installer --chmod=755 /app/node_modules/destr ./node_modules/destr
COPY --from=installer --chmod=755 /app/node_modules/effect ./node_modules/effect
COPY --from=installer --chmod=755 /app/node_modules/empathic ./node_modules/empathic
COPY --from=installer --chmod=755 /app/node_modules/exsolve ./node_modules/exsolve
COPY --from=installer --chmod=755 /app/node_modules/fast-check ./node_modules/fast-check
COPY --from=installer --chmod=755 /app/node_modules/giget ./node_modules/giget
COPY --from=installer --chmod=755 /app/node_modules/jiti ./node_modules/jiti
COPY --from=installer --chmod=755 /app/node_modules/ohash ./node_modules/ohash
COPY --from=installer --chmod=755 /app/node_modules/pathe ./node_modules/pathe
COPY --from=installer --chmod=755 /app/node_modules/perfect-debounce ./node_modules/perfect-debounce
COPY --from=installer --chmod=755 /app/node_modules/pkg-types ./node_modules/pkg-types
COPY --from=installer --chmod=755 /app/node_modules/pure-rand ./node_modules/pure-rand
COPY --from=installer --chmod=755 /app/node_modules/rc9 ./node_modules/rc9
COPY --from=installer --chmod=755 /app/node_modules/cross-spawn ./node_modules/cross-spawn
COPY --from=installer --chmod=755 /app/node_modules/foreground-child ./node_modules/foreground-child
COPY --from=installer --chmod=755 /app/node_modules/get-port-please ./node_modules/get-port-please
COPY --from=installer --chmod=755 /app/node_modules/graceful-fs ./node_modules/graceful-fs
COPY --from=installer --chmod=755 /app/node_modules/grammex ./node_modules/grammex
COPY --from=installer --chmod=755 /app/node_modules/graphmatch ./node_modules/graphmatch
COPY --from=installer --chmod=755 /app/node_modules/isexe ./node_modules/isexe
COPY --from=installer --chmod=755 /app/node_modules/path-key ./node_modules/path-key
COPY --from=installer --chmod=755 /app/node_modules/proper-lockfile ./node_modules/proper-lockfile
COPY --from=installer --chmod=755 /app/node_modules/remeda ./node_modules/remeda
COPY --from=installer --chmod=755 /app/node_modules/retry ./node_modules/retry
COPY --from=installer --chmod=755 /app/node_modules/shebang-command ./node_modules/shebang-command
COPY --from=installer --chmod=755 /app/node_modules/shebang-regex ./node_modules/shebang-regex
COPY --from=installer --chmod=755 /app/node_modules/signal-exit ./node_modules/signal-exit
COPY --from=installer --chmod=755 /app/node_modules/std-env ./node_modules/std-env
COPY --from=installer --chmod=755 /app/node_modules/valibot ./node_modules/valibot
COPY --from=installer --chmod=755 /app/node_modules/which ./node_modules/which
COPY --from=installer --chmod=755 /app/node_modules/zeptomatch ./node_modules/zeptomatch

COPY --from=installer --chmod=755 /app/node_modules/pg ./node_modules/pg
COPY --from=installer --chmod=755 /app/node_modules/pg-connection-string ./node_modules/pg-connection-string
COPY --from=installer --chmod=755 /app/node_modules/pg-cloudflare ./node_modules/pg-cloudflare
COPY --from=installer --chmod=755 /app/node_modules/pg-int8 ./node_modules/pg-int8
COPY --from=installer --chmod=755 /app/node_modules/pg-pool ./node_modules/pg-pool
COPY --from=installer --chmod=755 /app/node_modules/pg-protocol ./node_modules/pg-protocol
COPY --from=installer --chmod=755 /app/node_modules/pg-types ./node_modules/pg-types
COPY --from=installer --chmod=755 /app/node_modules/pgpass ./node_modules/pgpass
COPY --from=installer --chmod=755 /app/node_modules/postgres-array ./node_modules/postgres-array
COPY --from=installer --chmod=755 /app/node_modules/postgres-bytea ./node_modules/postgres-bytea
COPY --from=installer --chmod=755 /app/node_modules/postgres-date ./node_modules/postgres-date
COPY --from=installer --chmod=755 /app/node_modules/postgres-interval ./node_modules/postgres-interval
COPY --from=installer --chmod=755 /app/node_modules/split2 ./node_modules/split2

COPY --from=installer --chmod=755 /app/node_modules/@paralleldrive/cuid2 ./node_modules/@paralleldrive/cuid2

# Runtime migrations import uuid v7 from the database package, so copy the
# database package's resolved install instead of the repo-root hoisted version.
COPY --from=installer --chmod=755 /app/packages/database/node_modules/uuid ./node_modules/uuid

COPY --from=installer --chmod=755 /app/node_modules/@noble/hashes ./node_modules/@noble/hashes

COPY --from=installer --chmod=755 /app/node_modules/zod ./node_modules/zod

# Pino loads transport code in worker threads via dynamic require().
# Next.js file tracing only traces static imports, missing runtime-loaded files
# (e.g. pino/lib/transport-stream.js, transport targets).
# Copy the full packages to ensure all runtime files are available.
COPY --from=installer --chmod=755 /app/node_modules/pino ./node_modules/pino
COPY --from=installer --chmod=755 /app/node_modules/pino-opentelemetry-transport ./node_modules/pino-opentelemetry-transport
COPY --from=installer --chmod=755 /app/node_modules/pino-abstract-transport ./node_modules/pino-abstract-transport
COPY --from=installer --chmod=755 /app/node_modules/otlp-logger ./node_modules/otlp-logger
COPY --from=installer --chmod=755 /app/node_modules/@opentelemetry/sdk-logs ./node_modules/@opentelemetry/sdk-logs
COPY --from=installer --chmod=755 /app/node_modules/@opentelemetry/exporter-logs-otlp-proto ./node_modules/@opentelemetry/exporter-logs-otlp-proto

EXPOSE 3000
ENV HOSTNAME="0.0.0.0"
USER nextjs

# Check the finished filesystem as the runtime user, after all dependency overlays: the dependency audit,
# the user, the writable paths, the commands and the log transport, then the Next runtime inventory.
RUN --mount=type=bind,source=apps/web/scripts/docker/verify-runtime.mjs,target=/tmp/verify-runtime.mjs \
    ["node", "/tmp/verify-runtime.mjs", "--dependencies", "--image"]
RUN ["node", "verify-next-runtime.mjs"]

# Volumes for uploads and SAML connections
VOLUME /home/nextjs/apps/web/uploads/
VOLUME /home/nextjs/apps/web/saml-connection

CMD ["node", "/home/nextjs/bin/start.mjs"]
