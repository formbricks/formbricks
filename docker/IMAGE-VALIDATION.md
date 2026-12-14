# Image assembly and promotion

Next's standalone server, manifests, static assets and public files are assembled in
one build step. `next-runtime.json` records the deployment identity, build variant
and file hashes. The image build checks referenced assets before export and checks
the inventory again after copying it into the runtime image.
The inventory covers application output and public assets. Traced dependency packages
are completed by the Dockerfile's existing Prisma/logger overlays and checked separately
by its runtime dependency audit. Relative dependency symlinks are preserved during assembly.

CI supplies `FORMBRICKS_DEPLOYMENT_ID` as a Docker build argument derived from the
source revision, resolved version, registry variant and build profile (Sentry enabled and
PostHog configuration). Workflow run IDs and credential rotations do not invalidate normal
builds. `FORMBRICKS_BUILD_VARIANT`
distinguishes ECR/cloud and GHCR/community builds. These are public build inputs,
not runtime configuration or secrets. Local Docker builds need neither argument;
they receive a local identity during compilation. Do not override deployment identity
when starting an already-built image.

Release workflows build AMD64 and ARM64 candidates on native Blacksmith runners and
assemble their index under run-specific tags in the existing destination repository.
Cloud builds use ECR; community and experimental builds use their respective GHCR
packages. Candidates have the destination repository's normal visibility. Version,
`latest`, and deployment tags are assigned only after validation. See
[Blacksmith setup and trials](blacksmith-trial.md) for validation commands.

After validation, `skopeo copy --all --preserve-digests` applies the explicit release
tags within that same repository. The workflow checks every destination against the
tested index digest and signs GHCR images. Authentication is specific to the chosen
registry; community builds do not need AWS access.

**Do not delete GHCR package versions to clean up candidate tags.** GHCR deletes
the whole version (digest), not just the selected tag. A `blacksmith-candidate-*`
tag can share its digest with a published version, `latest`, or a branch alias;
deleting that package version removes those release tags too. Check every tag on
the digest before any cleanup, and preserve released images and their signatures.

Candidate tags are retained for diagnosis and retries; this workflow does not
remove them or configure expiry. An ECR policy that expires only untagged images
will not remove images still carrying candidate tags. Verify the repository's
live lifecycle policy before assuming candidates age out. Do not add a blanket
candidate-prefix expiration rule: ECR expires the image, which may also carry
release or deployment tags. Retention changes need to protect every released
digest, including architecture manifests referenced by a published index.

## Build-provider credentials

Native release builds run on Blacksmith VMs with registry push credentials:
the existing ECR push role for cloud builds or a `packages: write` token for GHCR,
plus the Sentry upload token when configured. These credentials are not limited
to candidate tags; they can also update release or deployment tags. The workflow
gates normal promotion, but those gates are not an IAM restriction on the builder.
`harden-runner` does not run on these Blacksmith VMs. This extends trust in
Blacksmith beyond the existing E2E workload and must be considered at cutover.
Preparation receives only a Sentry-presence flag; the actual token is used by
the build job. PR validation uses public disposable fixtures and no publish credentials.

## Native candidate validation

Separate AMD64 and ARM64 jobs validate the exact index digest in parallel on matching native
runners. They do not install QEMU or pull different architectures into the same Docker image
store. Promotion depends on both jobs succeeding. Browser assertions and actions have bounded
60-second timeouts, and the complete validation job has a 20-minute budget. Failed checks
remain blocking; rerunning a failed validation job reuses the built digest without rebuilding. The smoke test uses
disposable PostgreSQL and Redis containers, runs migrations, seeds a non-authenticating
user fixture so the instance selects login instead of setup, loads `/`, verifies
login hydration and navigates to password recovery. It rejects missing scripts,
styles and uncaught browser errors. It does not validate authorization, survey
submission, Hub/Cube integration or the Kubernetes handoff.

## Rerun validation

Install dependencies and Chromium using the repository-pinned pnpm/Playwright versions:

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm --dir docker test __tests__/next-runtime.test.ts __tests__/image-promotion.test.ts
bash docker/smoke-release-image.sh REPOSITORY@sha256:DIGEST BUILD_IDENTITY ecr linux/amd64
bash docker/smoke-release-image.sh REPOSITORY@sha256:DIGEST BUILD_IDENTITY ecr linux/arm64
```

Run each command on the matching native architecture (CI enforces this). The script creates its own
isolated datastores; it does not accept application database credentials. Cleanup runs
on success and failure. To inspect an image without starting the application:

```sh
docker run --rm --network none --entrypoint node REPOSITORY@sha256:DIGEST \
  verify-next-runtime.mjs BUILD_IDENTITY ecr
```

Assertion failures report their specific reason and affected file paths, without actual/expected
configuration values. Unexpected errors, including malformed JSON, retain a generic diagnostic.

## Runtime base

The runtime stage is `gcr.io/distroless/cc-debian13` with the official Node binary copied in: glibc, libstdc++,
OpenSSL, CA certificates and tzdata, and no shell, package manager or coreutils (ENG-7336). A small Debian stage
prepares what the base lacks and what takes a shell to produce (`libatomic1` with its dpkg record, the CA bundle,
the `nextjs` user, the directories the app writes to and the command links) and the runtime copies it in one
step. It is the `cc` image, not distroless' `nodejs` one, because that image ships whichever Node release its
digest was built with: the Node version would then follow the base image instead of `.nvmrc`.

In the runtime stage of `apps/web/Dockerfile`:

- every `RUN` is in exec form and starts `node`;
- ownership and modes are set with `COPY --chown --chmod`;
- a script in the image is a Node script with `#!/usr/local/bin/node` as its first line.

The image's commands (`start.mjs`, the CMD, plus `formbricks-migrate`, `formbricks-authzed`,
`formbricks-authzed-initialize` and `formbricks-authzed-prepare`, linked into `/usr/local/bin`) live in
`apps/web/scripts/docker`. `verify-runtime.mjs` fails the build if a shell comes back, and
`docker-build-validation.yml` checks it again on the built image.

To look inside a running container, start `node` instead of a shell:

```sh
docker exec -it CONTAINER node -e 'console.log(require("node:fs").readdirSync("/home/nextjs"))'
```

## CA trust

Node trusts the Mozilla root list compiled into its official binary (the default
`--use-bundled-ca`), not the OS CA store. The OS bundle (Debian's `ca-certificates`, which replaces the
distroless base's own copy) is there for Prisma's schema engine, which runs the migrations (see the end of
this section).
TLS and CA fixes therefore arrive as Node security releases: the eMudhra incident (ENG-4065)
was fixed upstream in Node 24.22.1 and 26.12.1, which drop the affected emSign roots and
block the compromised intermediates' keys. Moving `.nvmrc` to a new Node release is how such a
fix ships. That is the default: a deployment's own `NODE_OPTIONS`, such as a heap size, leaves
it alone, but one that adds `--use-openssl-ca` or `--use-system-ca` makes Node read the OS store
too, and `SSL_CERT_FILE` and `SSL_CERT_DIR` then apply.

The image build checks that Node defaults to its bundled store and that the compromised root is
absent from it. Two scripts prove the behaviour
with real handshakes. Both need Docker; the first also needs `openssl`:

```sh
# Offline, a few seconds. Runs on every PR and on each release candidate digest.
bash apps/web/scripts/docker/verify-tls-image.sh REPOSITORY@sha256:DIGEST

# Needs network. Evidence for a rollout: the 12 published eMudhra chains must be rejected
# through tls, https, fetch and undici, and a valid public chain accepted.
bash apps/web/scripts/docker/verify-tls-image.sh REPOSITORY@sha256:DIGEST --incident-hosts
```

The live check depends on hosts we do not run, so it is not a PR gate. Node keeps honouring
`NODE_EXTRA_CA_CERTS` on top of the bundled list, which is how a deployment adds a private CA
for the app. By default `SSL_CERT_FILE` and `SSL_CERT_DIR` have no effect on Node.

Prisma's schema engine, which runs the migrations, uses OpenSSL and ignores libpq's
`verify-ca`, `verify-full` and `sslrootcert`. The migration runner translates them before starting it
(`packages/database/src/prisma-cli-tls.ts`): with `sslrootcert`, the engine trusts only that file
(`SSL_CERT_FILE`, with `SSL_CERT_DIR` pointed at an empty directory); without it, the OS bundle, which is
Debian's `ca-certificates` with every emSign root deselected, as the image build checks. For a database
certificate from a private CA, set `sslmode=verify-full` and point `sslrootcert` at the CA in `DATABASE_URL`:
the app's `pg` connections read the same file. The runner drops `sslcert` from the engine's URL, because the
engine would trust it as a root while libpq means a client certificate.

## Repair and recovery

Use `rebuild_application: true` on **Deploy Selected Branch to Apollo** or
**Build Cloud Deployment Images** to bypass the installer and runner caches. The
dependency-download cache remains reusable. Only this explicit repair mode
adds a run/attempt nonce to the deployment identity. Ordinary reruns retain the identity and
can reuse the complete application artifact. This builds, validates
and promotes a new candidate; it does not modify the existing image.

For cache regression testing, build community then cloud variants with the same source,
repeat with warm caches, and run the same verifier/browser checks on each digest. Include
the release Sentry configuration, since PR builds intentionally omit upload credentials.

Failed candidate validation leaves deployment tags unchanged. Keep its digest and failed-check
output for diagnosis, then rerun validation of that digest while it remains available
under the registry's existing retention settings. ECR pulls use the existing AWS OIDC
role; GHCR pulls use the workflow's package permissions. If an image has been removed,
start a new build and validate its digest. Use the explicit repair option when the
application needs to be rebuilt.

Registry writes to multiple tags are not transactional. A failure after promotion begins
can leave only some tags updated, including a tag already consumed by a deployment controller.
Inspect every intended tag's current digest and resume promotion of the same verified digest.
Do not automatically restore previous tag values or roll back workloads: a deployment may
already have crossed the upgrade's forward-recovery boundary. Keep the promotion job's
verified candidate digest when recovering; rebuilding creates a different candidate that
must pass validation again.

Do not patch manifests or
rename chunks inside running pods. For a 6.1 repair, preserve the deployed migration
and authorization state; reverting the image to 6.0 requires separately establishing
that the upgrade has not crossed its forward-recovery boundary.

After deployment, verify each pod's digest and public browser journeys. An image smoke
test does not prove ingress draining, mixed-version compatibility or zero downtime.
