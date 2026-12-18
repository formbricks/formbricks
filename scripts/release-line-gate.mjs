// Release-line gate: Dependabot only reads the default branch, so "fixed" means fixed on main. The
// image Cloud deploys is built from the latest release's `release/X.Y` branch, and the image scanners
// (AWS Inspector, Oneleet) count a package there at its upstream severity. This module decides which
// fixed alerts that branch's lockfile still resolves, names the older supported lines still in range
// as information, and describes the backport sub-ticket the sync creates for the deployed line. Kept
// apart from the sync script so each file stays under the size limit.

export const GITHUB_API_ORIGIN = "https://api.github.com";
export const FETCH_TIMEOUT_MS = 30000;

const GATED_SEVERITIES = new Set(["critical", "high"]);
const LOCKFILE = "pnpm-lock.yaml";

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

const COMPARATORS = {
  "<": (c) => c < 0,
  "<=": (c) => c <= 0,
  ">": (c) => c > 0,
  ">=": (c) => c >= 0,
  "=": (c) => c === 0,
};

/**
 * Whether `version` falls in a GitHub advisory range such as ">= 7.0.0, < 7.1.0" or "< 3.5.0".
 * Returns null when the range or the version cannot be read, so the caller can tell "not vulnerable"
 * from "unknown" and never close a ticket on a parse failure.
 */
export function isInVulnerableRange(version, range) {
  const parsed = parseVersion(version);
  if (!parsed || !range) return null;
  for (const part of range.split(",")) {
    const match = /^\s*(<=|>=|<|>|=)\s*(\S+)\s*$/.exec(part);
    const bound = match && parseVersion(match[2]);
    const order = bound ? compareVersions(parsed, bound) : null;
    if (order === null) return null;
    if (!COMPARATORS[match[1]](order)) return false;
  }
  return true;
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

/**
 * The older supported lines whose lockfile still resolves a vulnerable version. They are only named in
 * the backport sub-ticket's text as information: no label, no sub-ticket, no hold. Returns
 * `{ branch, versions }[]`.
 */
export function olderLineExposures(alert, releaseLine) {
  const gated = releaseLine && gatedAlert(alert);
  if (!gated) return [];
  return (releaseLine.older ?? []).flatMap(({ branch, lockfile }) => {
    const versions = vulnerableVersions(gated, lockfile);
    return versions ? [{ branch, versions }] : [];
  });
}

export const isClosedState = (state) => state.type === "completed" || state.type === "canceled";

// Covers both title shapes below: `Backport to release/…` and `Backport to <repo> release/…`.
export const BACKPORT_TITLE_STEM = "Backport to ";
export const backportLabelFor = (branch) => `backport-${branch.replace("release/", "")}`;
// Hazel names a backport sub-ticket after its parent: `Backport to release/X.Y: <parent title>`. The
// factory's backport lane reads the line from that title and the fix from the parent. Another repository
// is named before the line (`Backport to js release/5.3: …`), so its line is never read as formbricks'.
// With no parent, the package stands in for the parent title.
const backportStem = (branch, repoName) => ["Backport to", repoName, `${branch}: `].filter(Boolean).join(" ");
export const backportTitleFor = (branch, subject, repoName = null) =>
  `${backportStem(branch, repoName)}${subject}`;
export const isBackportFor = (ticket, branch, repoName = null) =>
  ticket.title.startsWith(backportStem(branch, repoName));

const SEVERITY_RANK = { critical: 0, high: 1 };

/**
 * Groups the fixed alerts the gate checks by package: a line gets one backport sub-ticket per package,
 * however many alerts name it (a single `tar` bump fixes all sixteen of its alerts). Returns a Map from
 * package to `{ pkg, branch, alerts, holds }`: `alerts` holds every checked alert's reference (`#12`,
 * `js#12`: numbers repeat across repositories), `holds` is
 * `[{ alert, hold }]` for the alerts the branch still resolves, most severe first, then lowest alert number. A package checked and found clean has no holds.
 */
export function releaseLineGroups(alerts, releaseLine, refFor = (number) => `#${number}`) {
  const groups = new Map();
  if (!releaseLine) return groups;
  for (const alert of alerts) {
    const gated = gatedAlert(alert);
    if (!gated) continue;
    if (!groups.has(gated.pkg))
      groups.set(gated.pkg, { pkg: gated.pkg, branch: releaseLine.branch, alerts: [], holds: [] });
    groups.get(gated.pkg).alerts.push(refFor(alert.number));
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

// The older lines still in range for any of the group's alerts, one entry per line with every version.
export function mergedOlderExposures(holds, releaseLine) {
  const byBranch = new Map();
  for (const { alert } of holds) {
    for (const { branch, versions } of olderLineExposures(alert, releaseLine)) {
      byBranch.set(branch, [...new Set([...(byBranch.get(branch) ?? []), ...versions])]);
    }
  }
  return [...byBranch].map(([branch, versions]) => ({ branch, versions }));
}

// How one repository's backport sub-ticket is shaped. `backport-X.Y` labels are the security backport
// scope of formbricks/formbricks, so only that repository's sub-ticket gets one (`label`), and only it
// speaks of the deployed image. Every other repository is named (`repoName`) in the text.
/** @type {Readonly<{ repoName: string | null, label: boolean, deployedImage: boolean }>} */
export const PRODUCT_BACKPORT = Object.freeze({ repoName: null, label: true, deployedImage: true });

function olderLinesInfo(older) {
  if (older.length === 0) return null;
  const named = older.map(
    ({ branch, versions }) => `\`${branch}\` (${versions.map((v) => "`" + v + "`").join(", ")})`
  );
  return `- **Still in range on older supported lines (information only; no label):** ${named.join(", ")}. A \`backport-X.Y\` label for those lines is the security owner's call.`;
}

// Why the bump matters and how it ships: the deployed image for the product, the next release for an SDK.
function bumpReason(hold, shape) {
  if (shape.deployedImage) {
    return `Bump \`${hold.pkg}\` on \`${hold.branch}\`. Image scanners (AWS Inspector, Oneleet) count this at the upstream severity whatever our own rating is, and their SLA clock runs on the deployed image. This is a hygiene backport: release notes only, no Security Updates mail unless our rating calls for one.`;
  }
  return `Bump \`${hold.pkg}\` on \`${hold.branch}\`. The latest \`${shape.repoName ?? "repository"}\` release was built from this branch, and the next release from it resolves the vulnerable version until the bump lands. This ticket has no \`backport-X.Y\` label: that label is the security backport scope of formbricks/formbricks.`;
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

// A Dependabot alert reference: `#12` in formbricks/formbricks, `js#12` elsewhere (numbers repeat across
// repositories). Lowercase, as the repositories' short names are.
const ALERT_REF = /[a-z0-9-]*#\d+/g;

// The Dependabot alerts a backport ticket was created for, as references, read back from its description.
// The gate keys "a person already decided" on these, not on the ticket's parent: a closed backport must
// not stand in for a later advisory on the same package, and a backport without a parent is still
// decided. The title adds the alerts its parent names, `[Dependabot #N]`, `[Dependabot js#N]` or
// `[Dependabot #N, #M]`: the only link Hazel's backports have to the alerts, and one that survives the
// parent being archived.
export function backportAlertRefs({ title = "", description }) {
  const line = /Dependabot alerts:\*\*([^\n]*)/.exec(description ?? "")?.[1] ?? "";
  const titled = /\[Dependabot ([^\]]+)\]/.exec(title)?.[1] ?? "";
  return [...new Set(`${line} ${titled}`.match(ALERT_REF) ?? [])];
}

export function backportDescription(alert, hold, parent, options = {}) {
  const { alertRefs = [`#${alert.number}`], older = [], shape = PRODUCT_BACKPORT, replaces = [] } = options;
  const vuln = alert.security_vulnerability ?? {};
  const versions = hold.versions.map((v) => "`" + v + "`").join(", ");
  const parentLink = parent?.identifier ? `[${parent.identifier}](${parent.url})` : "the Dependabot ticket";
  const intro = shape.repoName
    ? `Backport for ${parentLink} in the \`${shape.repoName}\` repository`
    : `Hygiene backport for ${parentLink}`;
  return [
    `${intro}: the Dependabot alert is fixed on \`main\`, but \`${hold.branch}\` (latest release ${hold.tag}) still resolves a vulnerable version.`,
    "",
    `- **Package:** \`${hold.pkg}\``,
    `- **Dependabot alerts:** ${alertRefs.join(", ")}`,
    `- **Still resolved on \`${hold.branch}\`:** ${versions}`,
    advisoryLine(alert, hold),
    `- **Upstream severity:** ${vuln.severity}`,
    olderLinesInfo(older),
    replaces.length
      ? `- **Replaces:** ${replaces.join(", ")}, closed as Done while \`${hold.branch}\` still resolved a vulnerable version. To leave the line as it is, cancel this ticket rather than closing it as Done.`
      : null,
    "",
    bumpReason(hold, shape),
    "",
    `Open the backport PR with \`Fixes\` for this ticket. If \`${hold.branch}\` no longer resolves a vulnerable version and this ticket is still open, the next sync closes it; the Dependabot tickets it holds then close too.`,
  ]
    .filter((line) => line !== null)
    .join("\n");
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

// The lockfile of one release branch, or null when the branch does not exist. A branch without the
// lockfile, or any API error, throws: closing tickets with the gate silently off is the failure this
// gate exists to stop.
async function readBranchLockfile(repo, token, branch) {
  const ref = await githubRequest(token, `repos/${repo}/branches/${encodeURIComponent(branch)}`);
  if (ref.status === 404) return null;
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
  return lockfile;
}

// lockfileVersions reads pnpm 9 keys under `packages:`. Any other shape would read as "no vulnerable
// version" and close tickets unchecked, so it fails closed like an unreadable lockfile.
export function assertReadableLockfile(lockfile, branch) {
  if (!/^lockfileVersion: '?9\.\d+'?\s*$/m.test(lockfile) || !/^packages:\s*$/m.test(lockfile)) {
    throw new Error(`${LOCKFILE} on ${branch} is not a pnpm 9 lockfile with a packages section`);
  }
}

/**
 * The branch behind the latest stable release and its lockfile, plus the lockfile of each older
 * supported branch that exists (for the sub-ticket's text only). For the deployed line anything else
 * throws: a missing token, a missing release, a latest release whose tag is not SemVer, no `release/X.Y`
 * branch for it, any other API failure, or a branch without a readable lockfile. Only repositories that
 * release from a release branch have a gate, so each of these is a failure to read the line, and closing
 * tickets with the gate silently off is the failure this gate exists to stop. An older line that fails
 * to load is counted in `olderFailed`; one whose branch does not exist is skipped.
 */
export async function loadReleaseLine(repo, token, olderBranches = []) {
  if (!token) throw new Error("GITHUB_TOKEN is not set, so the release line cannot be read");
  const latest = await githubRequest(token, `repos/${repo}/releases/latest`);
  // Only repositories with a release gate get here, and each has published releases, so a 404 means the
  // token cannot read the repository.
  if (!latest.ok) throw new Error(`GitHub API ${latest.status} reading the latest release`);
  const tag = (await latest.json()).tag_name;
  const branch = releaseBranchFor(tag);
  if (!branch) throw new Error(`the latest release "${tag}" is not a SemVer tag`);
  const lockfile = await readBranchLockfile(repo, token, branch);
  if (lockfile === null) throw new Error(`no ${branch} branch for the latest release ${tag}`);
  console.log(`Release-line gate on: ${branch} (latest release ${tag}).`);
  const older = [];
  let olderFailed = 0;
  for (const olderBranch of olderBranches.filter((name) => name !== branch)) {
    // Older lines are information only in the sub-ticket text, so an error reading one must not stop the
    // deployed line's gate: it is logged and counted as a failure (the run stays red), and the other
    // lines still load.
    try {
      const olderLockfile = await readBranchLockfile(repo, token, olderBranch);
      if (olderLockfile === null) console.log(`Older line skipped: no ${olderBranch} branch.`);
      else older.push({ branch: olderBranch, lockfile: olderLockfile });
    } catch (err) {
      olderFailed += 1;
      console.error(`error  older line ${olderBranch}: ${err.message}; not named this run`);
    }
  }
  return { branch, tag, lockfile, older, olderFailed };
}
