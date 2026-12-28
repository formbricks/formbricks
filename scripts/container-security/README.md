# Container dependency monitoring

`container-security.yml` scans the image defaults committed to **main** every day. It renders the
bundled Helm chart twice (default and optional components), reads every service in both Compose files,
and includes operator-created SpiceDB and Envoy workloads. No containers or clusters are started.
The chart is rendered with the Formbricks image tag `latest`, the one Compose uses, not with the
`appVersion` committed to main: each published chart gets its own release's version, and nothing
updates main's copy. `formbricks-release.yml` moves `latest` only for the release GitHub marks as
latest, after its image is verified, so the scan follows releases without a lookup or a version bump.
Dependency updates are separate daily Dependabot version PRs for Helm, Compose and Dockerfiles;
review and normal CI remain required. A newer tag is not proof that a CVE is fixed.

## Run and review

```sh
node scripts/container-security/inventory.mjs /tmp/images.json # Helm and js-yaml required
SCAN_ENTRY='{"image":"postgres:17-alpine","sources":["manual"]}' \
  node scripts/container-security/scan.mjs /tmp/container-reports/postgres
GITHUB_REPOSITORY=formbricks/formbricks node scripts/container-security/sync.mjs \
  /tmp/images.json /tmp/container-reports --dry-run
pnpm test:root scripts/container-security/container-security.test.ts
```

The dry run will report an incomplete inventory unless every discovered image has a result. Without a
Linear key it previews creation only; with a key it also reads existing tickets to preview reconciliation.
The workflow's manual trigger defaults to dry run. Scheduled runs write tickets. Only main's scheduled
or manual workflow may write; no PR workflow receives Linear credentials.

## Scanning and tickets

Each image gets an isolated runner. The scanner resolves the registry index once, scans immutable
linux/amd64 and linux/arm64 manifests with Trivy, and records architectures that upstream does not
publish. The inventory job downloads the vulnerability and Java index databases once and shares them
with every scan job; database updates are disabled in those jobs so the full run uses one snapshot.
A database preparation failure stops the workflow before scanning or changing Linear tickets.
Registry and scanner errors fail the job. Reports remain available as workflow artifacts for
14 days. The existing Docker Security Scan continues publishing its app/Cube SARIF to Code scanning;
this stack-wide sync reads JSON directly, not Dependabot alerts or the Code scanning API.

Each image repository with critical/high findings (including those without a fix) gets one ticket in
the Engineering **Backlog** with the `container-scan` label. These tickets track dependency maintenance,
so they stay out of the triage queue and the vulnerability process; a finding that needs a security
assessment is filed by hand. The ticket lists every critical/high CVE with its package, tags,
architectures and fixed version, plus the scanned digests and their Helm/Compose sources; medium/low
findings are only counted. `linux-libc-dev` is ignored: it carries kernel headers, and containers run
the host's kernel. Identity is the repository plus the image repository; the description is rewritten
when the CVE set changes. An image ticket closes only when every current tag and published
architecture of its repository scans successfully with no critical/high finding left.
Priority is High for a critical finding and Medium for a high one: these are unassessed upstream
CVEs, and Urgent is kept for our own security bugs.
Per-CVE tickets from before this grouping are canceled once their repository scans successfully,
since the image ticket now carries whatever is still present. Only tickets still in Triage are
canceled; one that someone already assessed or started on is left for its owner.
Scan-failure tickets close when their exact image scans successfully or leaves the inventory.
Missing/failed scans create high-priority scan-failure tickets, permit creating tickets from successful
results, and block closure for the affected repository, without blocking unrelated successful scans.
The workflow still fails on incomplete scans so coverage gaps remain visible. Ticket descriptions carry
scope metadata; old or edited tickets without valid metadata require a complete inventory scan before
closing. Images with no packages recognized by Trivy are reported with an explicit warning; scanning
is limited to Trivy-supported package types.
Closing means the finding is absent from main's current image inventory, not that customers upgraded.
Suppression is deliberately not applied to this monitoring scan; temporary build-gate exceptions do
not hide findings from triage. A ticket marked done reopens when its finding is still present. A canceled
ticket is a person's decision, so the sync leaves it alone, description included: it reopens only when the
image gains a critical/high finding (CVE, package and type) that the canceled description doesn't list.
Canceled scan-failure tickets stay canceled. A canceled description that can't be read back (edited
by hand, or empty) counts every current finding as new, so the ticket reopens rather than hiding one.
A canceled ticket does not reopen when a listed finding gets a fix, changes between critical and high,
changes version or tag, or goes away and later comes back, and a finding added to its description by hand
counts as listed: whoever cancels a ticket owns rechecking it. Linear's Duplicate status is a canceled
state, so marking a ticket a duplicate counts as canceling it.

Uses the existing `LINEAR_API_KEY` (or `LINEAR_ACCESS_KEY`) with issue read/write permissions.
`GITHUB_TOKEN` needs package read only for the scanning job. No additional GitHub alert token is needed.
The first complete run may create many tickets for old dependencies. Use a manual dry run first.

## Maintaining coverage

- Add deployment configurations to `profiles.yaml` when introducing a separately gated runtime. CI
  renders this inventory on every PR. Customer-supplied images and external services are outside scope.
- Envoy's proxy image is compiled into its controller, not rendered as a Pod by Helm. Its upstream
  source and chart version are recorded in `operator-images.json`. Updating the gateway chart fails
  discovery until this mapping is reviewed; do not independently bump that image as if it changed the
  controller. SpiceDB's image is derived from the rendered cluster version.
- Dependabot cannot promise updates for floating `latest`, arbitrary hashes or custom operator fields.
  Such dependencies still get daily vulnerability scans and tickets. Chart upgrades must refresh
  vendored archives; local subchart edits must also refresh the packaged dependency. Cube build input
  updates must bump `docker/cube-image/REVISION` and synchronize Helm/Compose references, and Cube
  version changes need reviewed native checksums. Existing CI catches these mismatches. Web runtime
  Node is compiled from a separate version/checksum in its Dockerfile, which also needs review.

A dependency absent from a successfully discovered, nonempty inventory resolves its scoped monitoring
tickets even if an unrelated image fails to scan. An empty inventory never closes tickets. There is
no release-branch support window, automatic merge, or automatic deployment. A fix reaches self-hosters
through a published chart/image release and their upgrade.
