// Release-line gate: Dependabot only reads the default branch, so "fixed" means fixed on main. The
// image Cloud deploys is built from the latest release's `release/X.Y` branch, and the image scanners
// (AWS Inspector, Oneleet) count a package there at its upstream severity. This module decides which
// fixed alerts that branch's lockfile still resolves, and describes the backport sub-ticket the sync
// creates for them. Kept apart from the sync script so each file stays under the size limit.

const GATED_SEVERITIES = new Set(["critical", "high"]);
const LOCKFILE = "pnpm-lock.yaml";
const GITHUB_API_ORIGIN = "https://api.github.com";

export const FETCH_TIMEOUT_MS = 30000;

// Dependabot names the manifest it matched: `pnpm-lock.yaml` for a transitive dependency and the
// workspace's `package.json` (root, apps/*, docker, packages/*) for a direct one. Both resolve through the root
// lockfile. A directory with a lockfile of its own is a different tree and is not gated: neither its
// lockfile nor its `package.json` says anything about what the root lockfile resolves.
const OWN_LOCKFILE_DIRS = ["docker/cube-image/"];
const isWorkspaceManifest = (path) =>
  path === LOCKFILE ||
  (/(^|\/)package\.json$/.test(path ?? "") && !OWN_LOCKFILE_DIRS.some((dir) => path.startsWith(dir)));

// "6.2.7" -> "release/6.2". Null for a tag that is not a stable SemVer release.
export function releaseBranchFor(tag) {
  const match = /^v?(\d+)\.(\d+)\.\d+$/.exec(tag ?? "");
  return match ? `release/${match[1]}.${match[2]}` : null;
}

// Numeric core plus prerelease flag. Build metadata and pnpm's peer suffix never reach here: the
// lockfile regex below stops at the first character that cannot be part of a version.
function parseVersion(version) {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(-[0-9A-Za-z.-]+)?/.exec(version.trim());
  if (!match) return null;
  return { core: [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)], pre: match[4] ?? "" };
}

// A prerelease sorts below its release. Two different prereleases of one release are not ordered
// here (null): the caller treats that as unknown and holds, rather than guess with half of SemVer.
function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i] ? -1 : 1;
  }
  if (a.pre === b.pre) return 0;
  if (a.pre && b.pre) return null;
  return a.pre ? -1 : 1;
}

const FULL_VERSION = /^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const PARTIAL_VERSION = /^v?\d+(\.\d+)?$/;
const PADDABLE = new Set(["<", ">="]);
const isVersion = (bound) => FULL_VERSION.test(bound) || PARTIAL_VERSION.test(bound);

const COMPARATORS = {
  "<": (c) => c < 0,
  "<=": (c) => c <= 0,
  ">": (c) => c > 0,
  ">=": (c) => c >= 0,
  "=": (c) => c === 0,
};

// Orders a version against the whole major or minor a partial bound names: 0 anywhere inside it.
function comparePrefix({ core }, partial) {
  const prefix = partial.replace(/^v/, "").split(".").map(Number);
  const i = prefix.findIndex((part, index) => core[index] !== part);
  return i === -1 ? 0 : Math.sign(core[i] - prefix[i]);
}

// Whether a version satisfies one bound, or null when that cannot be told. A partial bound on `<` or `>=`
// is padded with zeros: `< 7.1` is `< 7.1.0`. On `<=`, `>` and `=` it can also mean the whole major or
// minor, as npm reads it, so a version inside it is unknown: `<= 7` read as 7.0.0 would call 7.0.6 clean.
// A version outside it compares the same either way.
function satisfiesBound(parsed, operator, bound) {
  const exact = FULL_VERSION.test(bound) || PADDABLE.has(operator);
  const order = exact ? compareVersions(parsed, parseVersion(bound)) : comparePrefix(parsed, bound) || null;
  return order === null ? null : COMPARATORS[operator](order);
}

/**
 * Whether `version` falls in a GitHub advisory range such as ">= 7.0.0, < 7.1.0" or "< 3.5.0".
 * Returns null when the range or the version cannot be read, so the caller can tell "not vulnerable"
 * from "unknown" and never close a ticket on a parse failure: one bound that is no version (`7.x`, `||`)
 * makes the whole range unknown. Otherwise every bound must hold, so one the version fails puts it
 * outside, whatever a partial bound beside it means.
 */
export function isInVulnerableRange(version, range) {
  const parsed = parseVersion(version);
  if (!parsed || !range) return null;
  const parts = range.split(",").map((part) => /^\s*(<=|>=|<|>|=)\s*(\S+)\s*$/.exec(part));
  if (!parts.every((part) => part && isVersion(part[2]))) return null;
  const results = parts.map(([, operator, bound]) => satisfiesBound(parsed, operator, bound));
  if (results.includes(false)) return false;
  return results.includes(null) ? null : true;
}

// Every version of `pkg` a pnpm lockfile resolves. Keys look like `  name@1.2.3:` or
// `  '@scope/name@1.2.3(peer@4.5.6)':`; an override such as `  name@7: 7.1.2` has no full version in
// its key and is skipped, and so is everything above `packages:` (importers, overrides, catalogs).
export function lockfileVersions(lockfile, pkg) {
  const start = lockfile.search(/^packages:\s*$/m);
  if (start === -1) return [];
  const escaped = pkg.replace(/[.*+?^${}()|[\]\\/]/g, String.raw`\$&`);
  const pattern = new RegExp(String.raw`^ {2}'?${escaped}@(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)`, "gm");
  const versions = new Set();
  for (const match of lockfile.slice(start).matchAll(pattern)) versions.add(match[1]);
  return [...versions];
}

/**
 * The package and advisory ranges the gate checks for a fixed alert, or null when the alert is outside
 * the gate (not fixed, below high, development scope, not npm, another lockfile).
 */
export function gatedAlert(alert) {
  if (alert.state !== "fixed") return null;
  const vuln = alert.security_vulnerability ?? {};
  const dependency = alert.dependency ?? {};
  if (!GATED_SEVERITIES.has(vuln.severity)) return null;
  // GitHub reports `null` when it cannot tell the scope: gated like runtime, only `development` is not.
  if (dependency.scope === "development" || dependency.package?.ecosystem !== "npm") return null;
  if (!isWorkspaceManifest(dependency.manifest_path)) return null;
  const pkg = dependency.package.name;
  // The alert carries the one range main matched. A release line on an older major can sit in another
  // range of the same advisory, so read every range the advisory lists for this package, with the
  // patched version each range names. The alert's own range and patched version are the fallback.
  const defaultPatched = vuln.first_patched_version?.identifier ?? "none";
  const ranges = (alert.security_advisory?.vulnerabilities ?? [])
    .filter((v) => v.package?.name === pkg && v.package?.ecosystem === "npm")
    .map((v) => ({
      range: v.vulnerable_version_range,
      patched:
        v.first_patched_version?.identifier ??
        (v.vulnerable_version_range === vuln.vulnerable_version_range ? defaultPatched : "none"),
    }));
  if (!ranges.some((v) => v.range === vuln.vulnerable_version_range)) {
    ranges.push({ range: vuln.vulnerable_version_range, patched: defaultPatched });
  }
  return { pkg, ranges };
}

// The versions of the package a lockfile resolves inside any advisory range, or null when none.
function vulnerableVersions({ pkg, ranges }, lockfile) {
  const versions = lockfileVersions(lockfile, pkg).filter((version) =>
    // An unreadable range holds the ticket: a person decides, the script does not guess "clean".
    ranges.some(({ range }) => isInVulnerableRange(version, range) !== false)
  );
  return versions.length > 0 ? versions : null;
}

/**
 * Decides whether a fixed alert must stay open for the release line. `releaseLine` is
 * `{ branch, tag, lockfile }` or null when the gate is off.
 * Returns null (close as before) or `{ branch, tag, pkg, versions, ranges }` naming what is still
 * vulnerable and the advisory ranges it matched.
 */
export function releaseLineHold(alert, releaseLine) {
  const gated = releaseLine && gatedAlert(alert);
  const versions = gated && vulnerableVersions(gated, releaseLine.lockfile);
  if (!versions) return null;
  const ranges = gated.ranges.filter(({ range }) =>
    versions.some((version) => isInVulnerableRange(version, range) !== false)
  );
  return { branch: releaseLine.branch, tag: releaseLine.tag, pkg: gated.pkg, versions, ranges };
}

export const isClosedState = (state) => state.type === "completed" || state.type === "canceled";

export const BACKPORT_TITLE_STEM = "Backport to release/";
// Hazel names a backport sub-ticket after its parent: `Backport to release/X.Y: <parent title>`. The
// factory's backport lane reads the line from that title and the fix from the parent. With no parent,
// the package stands in for the parent title.
export const backportTitleFor = (branch, subject) => `Backport to ${branch}: ${subject}`;
export const isBackportFor = (ticket, branch) => ticket.title.startsWith(`Backport to ${branch}: `);

const SEVERITY_RANK = { critical: 0, high: 1 };

/**
 * Groups the fixed alerts the gate checks by package: a line gets one backport sub-ticket per package,
 * however many alerts name it (a single `tar` bump fixes all sixteen of its alerts). Returns a Map from
 * package to `{ pkg, branch, alerts, holds }`: `alerts` holds every checked alert number, `holds` is
 * `[{ alert, hold }]` for the alerts the branch still resolves, most severe first, then lowest alert number. A package checked and found clean has no holds.
 */
export function releaseLineGroups(alerts, releaseLine) {
  const groups = new Map();
  if (!releaseLine) return groups;
  for (const alert of alerts) {
    const gated = gatedAlert(alert);
    if (!gated) continue;
    if (!groups.has(gated.pkg))
      groups.set(gated.pkg, { pkg: gated.pkg, branch: releaseLine.branch, alerts: [], holds: [] });
    groups.get(gated.pkg).alerts.push(alert.number);
    const hold = releaseLineHold(alert, releaseLine);
    if (hold) groups.get(gated.pkg).holds.push({ alert, hold });
  }
  for (const group of groups.values()) {
    group.holds.sort(
      (a, b) =>
        SEVERITY_RANK[a.alert.security_vulnerability.severity] -
          SEVERITY_RANK[b.alert.security_vulnerability.severity] || a.alert.number - b.alert.number
    );
  }
  return groups;
}

// One hold for the whole group: every version the branch still resolves and every advisory range they
// match, deduplicated, so the sub-ticket's text covers all of the package's alerts.
export function mergedHold(holds) {
  const versions = [...new Set(holds.flatMap(({ hold }) => hold.versions))];
  const ranges = [];
  for (const { hold } of holds) {
    for (const range of hold.ranges) {
      if (!ranges.some((known) => known.range === range.range)) ranges.push(range);
    }
  }
  return { ...holds[0].hold, versions, ranges };
}

function advisoryLine(alert, hold) {
  const vuln = alert.security_vulnerability ?? {};
  if (hold.ranges.length === 1) {
    const { range } = hold.ranges[0];
    const patched =
      range === vuln.vulnerable_version_range
        ? (vuln.first_patched_version?.identifier ?? hold.ranges[0].patched)
        : hold.ranges[0].patched;
    return `- **Advisory covers:** \`${range}\` (patched in ${patched})`;
  }
  const parts = hold.ranges.map(({ range, patched }) => `\`${range}\` (patched in ${patched})`);
  return `- **Advisory covers:** ${parts.join("; ")}`;
}

// The Dependabot alert numbers a backport ticket was created for, read back from its description. The
// gate keys "a person already decided" on these, not on the ticket's parent: a closed backport must not
// stand in for a later advisory on the same package, and a backport without a parent is still decided.
// The title adds the alerts its parent names, `[Dependabot #N]` or `[Dependabot #N, #M]`: the only link
// Hazel's backports have to the alerts, and one that survives the parent being archived.
export function backportAlertNumbers({ title = "", description }) {
  const line = /Dependabot alerts:\*\*([^\n]*)/.exec(description ?? "")?.[1] ?? "";
  const titled = /\[Dependabot (#[\d, #]+)\]/.exec(title)?.[1] ?? "";
  // Only `#N`: other numbers a person adds to the line (a ticket id, a version) are not alerts.
  return [...new Set([...`${line} ${titled}`.matchAll(/#(\d+)/g)].map((m) => Number(m[1])))];
}

export function backportDescription(alert, hold, parent, alertNumbers = [alert.number], replaces = []) {
  const vuln = alert.security_vulnerability ?? {};
  const versions = hold.versions.map((v) => "`" + v + "`").join(", ");
  const parentLink = parent?.identifier ? `[${parent.identifier}](${parent.url})` : "the Dependabot ticket";
  return [
    `Hygiene backport for ${parentLink}: the Dependabot alert is fixed on \`main\`, but \`${hold.branch}\` (latest release ${hold.tag}) still resolves a vulnerable version.`,
    "",
    `- **Package:** \`${hold.pkg}\``,
    `- **Dependabot alerts:** #${alertNumbers.join(", #")}`,
    `- **Still resolved on \`${hold.branch}\`:** ${versions}`,
    advisoryLine(alert, hold),
    `- **Upstream severity:** ${vuln.severity}`,
    ...(replaces.length
      ? [
          `- **Replaces:** ${replaces.join(", ")}, closed as Done while \`${hold.branch}\` still resolved a vulnerable version. To leave the line as it is, cancel this ticket rather than closing it as Done.`,
        ]
      : []),
    "",
    `Bump \`${hold.pkg}\` on \`${hold.branch}\`. Image scanners (AWS Inspector, Oneleet) count this at the upstream severity whatever our own rating is, and their SLA clock runs on the deployed image. This is a hygiene backport: release notes only, no Security Updates mail unless our rating calls for one.`,
    "",
    `Open the backport PR with \`Fixes\` for this ticket. If \`${hold.branch}\` no longer resolves a vulnerable version and this ticket is still open, the next sync closes it; the Dependabot tickets it holds then close too.`,
  ].join("\n");
}

async function githubRequest(token, path, accept = "application/vnd.github+json") {
  const res = await fetch(`${GITHUB_API_ORIGIN}/${path}`, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: accept,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "formbricks-dependabot-to-linear",
    },
  });
  return res;
}

// lockfileVersions reads pnpm 9 keys under `packages:`. Any other shape would read as "no vulnerable
// version" and close tickets unchecked, so it fails closed like an unreadable lockfile.
export function assertReadableLockfile(lockfile, branch) {
  if (!/^lockfileVersion: '?9\.\d+'?\s*$/m.test(lockfile) || !/^packages:\s*$/m.test(lockfile)) {
    throw new Error(`${LOCKFILE} on ${branch} is not a pnpm 9 lockfile with a packages section`);
  }
}

/**
 * The branch behind the latest stable release and its lockfile. Anything else throws: a missing token,
 * a missing release, a latest release whose tag is not SemVer, no `release/X.Y` branch for it, any other
 * API failure, or a branch without a readable lockfile. formbricks/formbricks always releases from a
 * release branch, so each of these is a failure to read the line, and closing tickets with the gate
 * silently off is the failure this gate exists to stop.
 */
export async function loadReleaseLine(repo, token) {
  if (!token) throw new Error("GITHUB_TOKEN is not set, so the release line cannot be read");
  const latest = await githubRequest(token, `repos/${repo}/releases/latest`);
  // formbricks/formbricks always has a published release, so a 404 means the token cannot read it.
  if (!latest.ok) throw new Error(`GitHub API ${latest.status} reading the latest release`);
  const tag = (await latest.json()).tag_name;
  const branch = releaseBranchFor(tag);
  if (!branch) throw new Error(`the latest release "${tag}" is not a SemVer tag`);
  const ref = await githubRequest(token, `repos/${repo}/branches/${encodeURIComponent(branch)}`);
  if (ref.status === 404) throw new Error(`no ${branch} branch for the latest release ${tag}`);
  if (!ref.ok) throw new Error(`GitHub API ${ref.status} reading the ${branch} branch`);
  const file = await githubRequest(
    token,
    `repos/${repo}/contents/${LOCKFILE}?ref=${encodeURIComponent(branch)}`,
    "application/vnd.github.raw+json"
  );
  // The branch exists, so a missing lockfile is a failure, not "no release line": fail closed.
  if (!file.ok) throw new Error(`GitHub API ${file.status} reading ${LOCKFILE} on ${branch}`);
  const lockfile = await file.text();
  assertReadableLockfile(lockfile, branch);
  console.log(`Release-line gate on: ${branch} (latest release ${tag}).`);
  return { branch, tag, lockfile };
}
