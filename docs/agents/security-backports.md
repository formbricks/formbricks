# Security Backports

Read before deciding whether a vulnerability fix belongs on a `release/*` line, and when the ECR image
monitor is failing.

## What gets a backport

Apply the release policy first: **High and Critical** vulnerabilities are fixed on every maintained
minor; lower-severity ones are fixed in the latest minor only. An actively exploited issue, or a
credible attack chain with serious customer impact, gets an expedited review regardless of score.

- **High or Critical, present in a shipped runtime image → fix it on every maintained minor.** That
  covers the `formbricks/formbricks` image this repo builds (ECR for cloud, GHCR for community), the
  license image in `ee`, and the bundled Cube image. `ee` has no release branch and versions
  independently from `main`; the Cube image publishes from `main`, but each maintained line pins it
  in its chart, so bump that pin on the lines that need the fix.
- **Medium, Low or unrated → latest minor only.** Fix it on `main` and on the latest minor's release
  line; older minors do not get it. The active-exploitation exception is the only override.
- **Dev-only, build-only or test-only → no backport.** The package is not in the image, so it does not
  justify a patch release.
- **Not every Dependabot update belongs on a release line.** A scanner match alone does not make the
  release affected: check whether the vulnerable path is reachable. If it is not, the release is not
  exposed, but the ECR asset still counts the package. Clear it with the bump, or record a risk
  acceptance in the ECR monitor under the release policy's exception process; do not leave it
  unexplained.

The security ticket's assessment and backport scope set the lines. Do not backport a line it does not
cover.

## Doing it

- Backport the change that fixed it on `main` (the Dependabot bump or the override pin), so both lines
  resolve the same version.
- Keep the patch minimal: the dependency and its lockfile entries only. No unrelated upgrades.
- Name the advisory and the version before/after in the PR body, and `Ref` the security ticket.
- If no safe fix exists, publish a mitigation or upgrade guidance as the release policy allows, and
  record the exception on the security ticket.
- Scan the built image with Trivy and confirm the package is gone from the image. A transitive copy
  can keep the vulnerable version. The release workflow uploads SARIF but does not fail on findings,
  so read the scan result rather than trusting the job's status.
- A new tag alone does not clear the ECR asset. Cut the patch release, deploy the new digest, then
  remove the superseded images from the ECR repository. Check every tag on a digest first and keep
  released and deployed images; `docker/IMAGE-VALIDATION.md` has the retention rules.

`docs/templates/release-guidance.md` covers the rest of the patch release.
