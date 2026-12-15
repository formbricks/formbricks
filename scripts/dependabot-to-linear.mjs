#!/usr/bin/env node
// Syncs GitHub Dependabot alerts into Linear issues, in BOTH directions.
// Runs daily in CI (.github/workflows/dependabot-to-linear.yml).
//
// Create pass: for each OPEN Dependabot alert it creates one Linear issue (if
// not already present), on the Engineering team, in the Triage state (so the
// triage bot can run the security assessment and CWSS rating), with the
// `vulnerability` label and a priority mapped from the alert severity.
//
// Reconcile pass: for each RESOLVED alert (fixed / dismissed / auto-dismissed)
// it moves the matching Linear issue to a completed state, so tickets don't
// linger as "ghosts" after GitHub has already closed the alert. Issues already
// in a completed/canceled state are left untouched.
//
// Release-line gate: Dependabot only reads the default branch, so "fixed" means
// fixed on main. The image Cloud deploys is built from the latest release's
// `release/X.Y` branch, and the image scanners (AWS Inspector, Oneleet) count a
// package there at its upstream severity. So a FIXED critical/high runtime npm
// alert whose branch lockfile still resolves a vulnerable version gets one
// sub-ticket under its Dependabot ticket: `Backport to release/X.Y: <package>`,
// with the `backport-X.Y` label, in Todo. The parent stays open while that
// branch is still vulnerable. The sub-ticket closes through its backport PR
// (`Fixes`), or the sync closes it once the branch's lockfile is clean; the
// parent closes on the first sync after that.
//
// Older supported release lines (OLDER_SUPPORTED_LINES) are read only to name
// them in the backport sub-ticket's text, as information: a line still in range
// gets no label and no sub-ticket from the sync. A `backport-X.Y` label is the
// backport scope, which the security owner adds.
//
// One run syncs every repository in REPOSITORIES, one after the other; a
// repository that fails does not stop the others, and the run exits non-zero at
// the end.
//
// Both passes are idempotent: issues are matched by a stable title prefix
// (`[Dependabot #<number>]` for formbricks/formbricks, `[Dependabot <repo>#<number>]`
// for the rest), so re-running never creates duplicates and never re-closes an
// already-closed ticket.
//
// Env:
//   DEPENDABOT_ALERTS_TOKEN  token with "Dependabot alerts: read" on EVERY repository in REPOSITORIES
//                            (the default GITHUB_TOKEN cannot read this API). Sent only to api.github.com.
//   GITHUB_TOKEN           optional; reads the latest release and its branches' lockfile for the
//                            release-line gate. The gate runs for public repositories only, which the
//                            automatic token can read. Without it the gate is off and every fixed
//                            alert closes as before.
//   LINEAR_API_KEY | LINEAR_ACCESS_KEY  Linear personal API key with BOTH
//                            `read` (to dedupe against existing issues) and
//                            `write` / `issues:create` (to create new ones).
//                            Generated at Settings → API → Personal API keys.
// Flags:
//   --dry-run  log what would be created without writing to Linear
import { pathToFileURL } from "node:url";

const DRY_RUN = process.argv.includes("--dry-run");

const LINEAR_TEAM_ID = "272e6dd2-fcab-4270-be37-1626dce35d2c"; // Engineering
const LINEAR_TRIAGE_STATE_ID = "724f5409-72a6-44ba-a0ad-7f94e025d52f"; // Triage
const LINEAR_TODO_STATE_ID = "c32c8340-e8f8-48f4-a863-afabe3b19e17"; // Todo
const LINEAR_VULNERABILITY_LABEL_ID = "98bce5c9-b5ee-4c4e-887f-1756615b20f9"; // vulnerability
// The Engineering team uses T-shirt estimation, where the estimate is a plain
// integer the UI renders as a size: 1=XS, 2=S, 3=M, 5=L. We default every
// Dependabot issue to "S".
const LINEAR_ESTIMATE_S = 2;

// Dependabot severity -> Linear priority (0 none, 1 urgent, 2 high, 3 medium, 4 low)
const PRIORITY_BY_SEVERITY = {
  critical: 1,
  high: 2,
  medium: 3,
  low: 4,
};

const LINEAR_API_URL = "https://api.linear.app/graphql";
const GITHUB_API_ORIGIN = "https://api.github.com";

// Older supported release lines the gate reads: still in range on them is named in the backport
// sub-ticket's text as information, never labelled or held. When a new minor ships, edit this list:
// add the newly deployed minor's predecessor and drop lines that left support (6.0 leaves 21 Dec 2026;
// 5.4 left 26 Nov 2026 and is not read).
const OLDER_SUPPORTED_LINES = ["release/6.1", "release/6.0"];

// The repositories this job syncs: every one that has Dependabot alerts, in one place.
//  - `bareTitlePrefix`: tickets are titled `[Dependabot #N]` (formbricks/formbricks, whose tickets predate
//    the other repositories); every other repository is `[Dependabot <name>#N]`.
//  - `releaseGate: { olderLines }`: the repository releases from `release/X.Y` branches whose root
//    pnpm-lock.yaml the gate can read with the automatic token, so it must be public; `olderLines` are the
//    older supported branches to name in the sub-ticket's text. Not gated: ee, hub and taxonomy release
//    from `main`; ios, android and flutter have a release branch for their latest tag but no root
//    pnpm-lock.yaml (Package.resolved, Gradle, pubspec.lock), where the gate would fail closed daily;
//    react-native fits the gate (release/3.3 has the lockfile) but is not enabled yet.
// Not synced, on purpose:
//  - formbricks/infra: Terraform bumps can be destructive, and Bhagya handles that repository's
//    Dependabot work by hand.
//  - formbricks/license-app: to be archived (ENG-7861).
const REPOSITORIES = [
  {
    repo: "formbricks/formbricks",
    bareTitlePrefix: true,
    releaseGate: { olderLines: OLDER_SUPPORTED_LINES },
  },
  { repo: "formbricks/ee" },
  { repo: "formbricks/hub" },
  { repo: "formbricks/taxonomy" },
  { repo: "formbricks/gitops" },
  { repo: "formbricks/ios" },
  { repo: "formbricks/android" },
  { repo: "formbricks/flutter" },
  // An SDK: no deployed image, so the latest release line is the one that holds tickets; no older lines.
  { repo: "formbricks/js", releaseGate: { olderLines: [] } },
  { repo: "formbricks/react-native" },
];

// Repositories whose alerts the token cannot read yet (403/404). They log a warning and are counted as
// `pending`, not `failed`, so the daily run is not red while access is being granted. Empty by default:
// remove a repository from here once the token can read it, and add one only with a ticket for the grant.
const PENDING_ACCESS = new Set([]);

// The part of every title prefix of one repository before its number, for the Linear `startsWith` filter.
const ticketStemFor = (config) => `[Dependabot ${config.bareTitlePrefix ? "" : config.repo.split("/")[1]}#`;

// `[Dependabot #12]` for formbricks/formbricks, `[Dependabot ee#12]` for the rest. The closing `]` keeps
// #1 from matching #10.
function titlePrefixFor(config, number) {
  return `${ticketStemFor(config)}${number}]`;
}

// Abort any outbound request that hangs, so a stuck connection can't tie up the
// runner until the workflow-level timeout.
const FETCH_TIMEOUT_MS = 30000;

function requireEnv(name, ...fallbacks) {
  for (const key of [name, ...fallbacks]) {
    if (process.env[key]) return process.env[key];
  }
  throw new Error(`Missing required env var: ${[name, ...fallbacks].join(" or ")}`);
}

// The Dependabot alerts endpoint uses cursor pagination (`before`/`after`),
// not `?page=`. The next-page cursor is returned in the response `Link` header
// as `<url>; rel="next"`. Walk that until there's no next link.
function parseNextLink(linkHeader) {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/);
    if (match) return match[1];
  }
  return null;
}

// Fetch every alert (all states) in one paginated walk, then partition in
// code. Cheaper than a separate request per state, and keeps the create and
// reconcile passes working off a single consistent snapshot.
async function fetchAllAlerts(repo, token) {
  const alerts = [];
  let url = `${GITHUB_API_ORIGIN}/repos/${repo}/dependabot/alerts?per_page=100`;
  while (url) {
    // The token goes only to api.github.com, even if a Link header says otherwise.
    if (!url.startsWith(`${GITHUB_API_ORIGIN}/`))
      throw new Error(`Refusing to follow a non-GitHub-API link for ${repo}`);
    const res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "formbricks-dependabot-to-linear",
      },
    });
    if (!res.ok) {
      const body = await res.text();
      throw Object.assign(
        new Error(`GitHub API ${res.status} fetching Dependabot alerts for ${repo}: ${body.slice(0, 500)}`),
        { status: res.status }
      );
    }
    const batch = await res.json();
    alerts.push(...batch);
    url = parseNextLink(res.headers.get("link"));
  }
  return alerts;
}

async function linearRequest(apiKey, query, variables) {
  const res = await fetch(LINEAR_API_URL, {
    method: "POST",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: {
      Authorization: apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) {
    throw new Error(`Linear API error: ${JSON.stringify(json.errors ?? json).slice(0, 500)}`);
  }
  return json.data;
}

// Returns the matching issue (id, workflow state) for a `[Dependabot #N]` prefix, or null. Used by
// both passes: the create pass skips when non-null, the reconcile pass inspects the state before
// closing. Sub-issues are read separately (loadChildren), only for a ticket the gate has to touch.
async function findIssue(apiKey, titlePrefix) {
  const data = await linearRequest(
    apiKey,
    `query ExistingIssue($teamId: ID!, $prefix: String!) {
      issues(filter: { team: { id: { eq: $teamId } }, title: { startsWith: $prefix } }, first: 1) {
        nodes { id identifier url state { id name type } }
      }
    }`,
    { teamId: LINEAR_TEAM_ID, prefix: titlePrefix }
  );
  return data.issues.nodes[0] ?? null;
}

// Sub-issues of a Dependabot ticket, read only when the gate has to create or close a backport
// sub-ticket: most resolved alerts belong to tickets already closed, and never get here. Paginated;
// `first: 50` and `labels(first: 20)` keep the query well under Linear's 10,000-point complexity cap.
async function loadChildren(apiKey, issueId) {
  const children = [];
  let after = null;
  do {
    const data = await linearRequest(
      apiKey,
      `query BackportChildren($id: String!, $after: String) {
        issue(id: $id) {
          children(first: 50, after: $after) {
            nodes { id identifier title state { id name type } labels(first: 20) { nodes { name } } }
            pageInfo { hasNextPage endCursor }
          }
        }
      }`,
      { id: issueId, after }
    );
    children.push(...data.issue.children.nodes);
    after = data.issue.children.pageInfo.hasNextPage ? data.issue.children.pageInfo.endCursor : null;
  } while (after);
  return children;
}

// Every ticket of one repository's alerts, keyed by its title prefix, read in a few pages instead of one
// ExistingIssue query per alert: ~1,600 alerts across the repositories would take most of the job's time
// budget one by one. `stem` is `[Dependabot #` or `[Dependabot ee#`; the key is the full `[Dependabot ee#12]`.
const TICKET_PREFIX = /^\[Dependabot [^\]#]*#\d+\]/;

async function loadTicketIndex(apiKey, stem) {
  const index = new Map();
  let after = null;
  do {
    const data = await linearRequest(
      apiKey,
      `query TicketIndex($teamId: ID!, $stem: String!, $after: String) {
        issues(filter: { team: { id: { eq: $teamId } }, title: { startsWith: $stem } }, first: 250, after: $after) {
          nodes { id identifier url title state { id name type } }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { teamId: LINEAR_TEAM_ID, stem, after }
    );
    for (const { title, ...issue } of data.issues.nodes) {
      const key = TICKET_PREFIX.exec(title)?.[0];
      if (key && !index.has(key)) index.set(key, issue);
    }
    after = data.issues.pageInfo.hasNextPage ? data.issues.pageInfo.endCursor : null;
  } while (after);
  return index;
}

// Resolve the team's target "done" state dynamically rather than hardcoding an
// ID: pick the first `completed`-type state (preferring one literally named
// "Done"). Falls back to a `canceled`-type state if the team has no completed
// state configured.
async function resolveDoneStateId(apiKey) {
  const data = await linearRequest(
    apiKey,
    `query TeamStates($teamId: String!) {
      team(id: $teamId) { states { nodes { id name type } } }
    }`,
    { teamId: LINEAR_TEAM_ID }
  );
  const states = data.team?.states?.nodes ?? [];
  const completed = states.filter((s) => s.type === "completed");
  const done =
    completed.find((s) => s.name.toLowerCase() === "done") ??
    completed[0] ??
    states.find((s) => s.type === "canceled");
  if (!done) throw new Error("No completed/canceled workflow state found for the Engineering team");
  return done.id;
}

// Move an issue to a workflow state. Shared by the reconcile pass (-> Done) and
// the create pass (reopen a stale closed ticket -> Triage when its alert is open).
async function setIssueState(apiKey, issueId, stateId) {
  const data = await linearRequest(
    apiKey,
    `mutation SetIssueState($id: String!, $stateId: String!) {
      issueUpdate(id: $id, input: { stateId: $stateId }) {
        success
        issue { identifier url }
      }
    }`,
    { id: issueId, stateId }
  );
  if (!data.issueUpdate.success) {
    throw new Error(`Linear issueUpdate returned success=false for issue ${issueId}`);
  }
  return data.issueUpdate.issue;
}

async function createIssue(
  apiKey,
  {
    title,
    description,
    priority,
    stateId = LINEAR_TRIAGE_STATE_ID,
    labelIds = [LINEAR_VULNERABILITY_LABEL_ID],
    parentId,
  }
) {
  const input = {
    teamId: LINEAR_TEAM_ID,
    stateId,
    labelIds,
    estimate: LINEAR_ESTIMATE_S,
    title,
    description,
    priority,
  };
  if (parentId) input.parentId = parentId;
  const data = await linearRequest(
    apiKey,
    `mutation CreateIssue($input: IssueCreateInput!) {
      issueCreate(input: $input) {
        success
        issue { identifier url }
      }
    }`,
    { input }
  );
  if (!data.issueCreate.success) {
    throw new Error(`Linear issueCreate returned success=false for: ${title}`);
  }
  return data.issueCreate.issue;
}

function buildIssue(alert, config) {
  const number = alert.number;
  const severity = alert.security_vulnerability?.severity ?? "medium";
  const priority = PRIORITY_BY_SEVERITY[severity] ?? 3;
  const pkg = alert.dependency?.package?.name ?? "unknown package";
  const ecosystem = alert.dependency?.package?.ecosystem ?? "";
  const ecosystemNote = ecosystem ? ` (${ecosystem})` : "";
  const advisory = alert.security_advisory ?? {};
  const vuln = alert.security_vulnerability ?? {};
  const summary = advisory.summary ?? "Security vulnerability";
  const ghsa = advisory.ghsa_id ?? "";
  const cve = advisory.cve_id ?? "";
  const patched = vuln.first_patched_version?.identifier ?? "no patched version yet";
  const range = vuln.vulnerable_version_range ?? "unknown";

  const titlePrefix = titlePrefixFor(config, number);
  const title = `${titlePrefix} ${pkg} — ${summary}`;

  const description = [
    `**Dependabot alert [${config.repo}#${number}](https://github.com/${config.repo}/security/dependabot/${number})**`,
    "",
    `- **Repository:** \`${config.repo}\``,
    `- **Package:** \`${pkg}\`${ecosystemNote}`,
    `- **Severity:** ${severity}`,
    ghsa ? `- **Advisory:** ${ghsa}` : null,
    cve ? `- **CVE:** ${cve}` : null,
    `- **Affected versions:** ${range}`,
    `- **Patched version:** ${patched}`,
    "",
    advisory.description ? advisory.description : null,
  ]
    .filter((line) => line !== null)
    .join("\n");

  return { titlePrefix, title, description, priority };
}

// ---- Release-line gate -------------------------------------------------------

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
function releaseBranchFor(tag) {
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
function isInVulnerableRange(version, range) {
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
function lockfileVersions(lockfile, pkg) {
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
function gatedAlert(alert) {
  if (alert.state !== "fixed") return null;
  const vuln = alert.security_vulnerability ?? {};
  const dependency = alert.dependency ?? {};
  if (!GATED_SEVERITIES.has(vuln.severity)) return null;
  if (dependency.scope !== "runtime" || dependency.package?.ecosystem !== "npm") return null;
  if (!isWorkspaceManifest(dependency.manifest_path)) return null;
  const pkg = dependency.package.name;
  // The alert carries the one range main matched. A release line on an older major can sit in another
  // range of the same advisory, so read every range the advisory lists for this package.
  const ranges = (alert.security_advisory?.vulnerabilities ?? [])
    .filter((v) => v.package?.name === pkg && v.package?.ecosystem === "npm")
    .map((v) => v.vulnerable_version_range);
  if (!ranges.includes(vuln.vulnerable_version_range)) ranges.push(vuln.vulnerable_version_range);
  return { pkg, ranges };
}

// The versions of the package a lockfile resolves inside any advisory range, or null when none.
function vulnerableVersions({ pkg, ranges }, lockfile) {
  const versions = lockfileVersions(lockfile, pkg).filter((version) =>
    // An unreadable range holds the ticket: a person decides, the script does not guess "clean".
    ranges.some((range) => isInVulnerableRange(version, range) !== false)
  );
  return versions.length > 0 ? versions : null;
}

/**
 * Decides whether a fixed alert must stay open for the release line. `releaseLine` is
 * `{ branch, tag, lockfile }` or null when the gate is off.
 * Returns null (close as before) or `{ branch, tag, pkg, versions }` naming what is still vulnerable.
 */
function releaseLineHold(alert, releaseLine) {
  const gated = releaseLine && gatedAlert(alert);
  const versions = gated && vulnerableVersions(gated, releaseLine.lockfile);
  if (!versions) return null;
  return { branch: releaseLine.branch, tag: releaseLine.tag, pkg: gated.pkg, versions };
}

/**
 * The older supported lines whose lockfile still resolves a vulnerable version. They are only named in
 * the backport sub-ticket's text as information: no label, no sub-ticket, no hold. Returns
 * `{ branch, pkg, versions }[]`.
 */
function olderLineExposures(alert, releaseLine) {
  const gated = releaseLine && gatedAlert(alert);
  if (!gated) return [];
  return releaseLine.older.flatMap(({ branch, lockfile }) => {
    const versions = vulnerableVersions(gated, lockfile);
    return versions ? [{ branch, pkg: gated.pkg, versions }] : [];
  });
}

const isClosedState = (state) => state.type === "completed" || state.type === "canceled";

const backportLabelFor = (branch) => `backport-${branch.replace("release/", "")}`;
const backportTitleFor = (branch, pkg) => `Backport to ${branch}: ${pkg}`;

function olderLinesInfo(older) {
  if (older.length === 0) return null;
  const named = older.map(
    ({ branch, versions }) => `\`${branch}\` (${versions.map((v) => "`" + v + "`").join(", ")})`
  );
  return `- **Still in range on older supported lines (information only; no label):** ${named.join(", ")}. A \`backport-X.Y\` label for those lines is the security owner's call.`;
}

function backportDescription(alert, hold, parent, older = []) {
  const vuln = alert.security_vulnerability ?? {};
  const patched = vuln.first_patched_version?.identifier ?? "none";
  const versions = hold.versions.map((v) => "`" + v + "`").join(", ");
  const parentLink = parent.identifier ? `[${parent.identifier}](${parent.url})` : "the Dependabot ticket";
  return [
    `Hygiene backport for ${parentLink}: the Dependabot alert is fixed on \`main\`, but \`${hold.branch}\` (latest release ${hold.tag}) still resolves a vulnerable version.`,
    "",
    `- **Package:** \`${hold.pkg}\``,
    `- **Still resolved on \`${hold.branch}\`:** ${versions}`,
    `- **Advisory covers:** \`${vuln.vulnerable_version_range}\` (patched in ${patched})`,
    `- **Upstream severity:** ${vuln.severity}`,
    olderLinesInfo(older),
    "",
    `Bump \`${hold.pkg}\` on \`${hold.branch}\`. Image scanners (AWS Inspector, Oneleet) count this at the upstream severity whatever our own rating is, and their SLA clock runs on the deployed image. This is a hygiene backport: release notes only, no Security Updates mail unless our rating calls for one.`,
    "",
    `Open the backport PR with \`Fixes\` for this ticket. If \`${hold.branch}\` no longer resolves a vulnerable version and this ticket is still open, the next sync closes it; ${parentLink} then closes too.`,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

// The sub-issue that backports this line under the Dependabot ticket: an open one first, matched by its
// `backport-X.Y` label or its title, so a re-run after a partial failure never creates a second one.
function backportChildFor(children, branch) {
  const label = backportLabelFor(branch);
  const prefix = `Backport to ${branch}:`;
  const matching = (children ?? []).filter(
    (child) => child.labels?.nodes?.some((node) => node.name === label) || child.title?.startsWith(prefix)
  );
  return matching.find((child) => !isClosedState(child.state)) ?? matching[0] ?? null;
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
  return file.text();
}

/**
 * The branch behind the latest stable release and its lockfile, plus the lockfile of each older
 * supported branch that exists (for the sub-ticket's text only), or null when the gate cannot apply:
 * no token, no release, a tag that is not SemVer, or no such branch (repositories that release from
 * main). Each case logs its reason. An API failure, or a branch without the lockfile, throws instead
 * (see readBranchLockfile).
 */
async function loadReleaseLine(repo, token, olderBranches = []) {
  if (!token) {
    console.log("Release-line gate off: GITHUB_TOKEN is not set.");
    return null;
  }
  const latest = await githubRequest(token, `repos/${repo}/releases/latest`);
  // Only repositories configured with a release gate get here, and each has published releases, so a 404
  // means the token cannot read the repository: fail closed instead of switching the gate off quietly.
  if (!latest.ok) throw new Error(`GitHub API ${latest.status} reading the latest release`);
  const tag = (await latest.json()).tag_name;
  const branch = releaseBranchFor(tag);
  if (!branch) {
    console.log(`Release-line gate off: latest release "${tag}" is not a SemVer tag.`);
    return null;
  }
  const lockfile = await readBranchLockfile(repo, token, branch);
  if (lockfile === null) {
    console.log(`Release-line gate off: no ${branch} branch (latest release ${tag}).`);
    return null;
  }
  console.log(`Release-line gate on: ${branch} (latest release ${tag}).`);
  const older = [];
  let olderFailed = 0;
  for (const olderBranch of olderBranches.filter((name) => name !== branch)) {
    // Older lines are information only in the sub-ticket text, so an error reading one must not stop
    // the deployed line's gate: it is logged and counted as a failure (the run stays red) and the
    // other lines still load.
    try {
      const olderLockfile = await readBranchLockfile(repo, token, olderBranch);
      if (olderLockfile === null) {
        console.log(`Older line skipped: no ${olderBranch} branch.`);
      } else {
        older.push({ branch: olderBranch, lockfile: olderLockfile });
      }
    } catch (err) {
      olderFailed += 1;
      console.error(`error  older line ${olderBranch}: ${err.message}; not named this run`);
    }
  }
  return { branch, tag, lockfile, older, olderFailed };
}

// Team labels and workspace labels (no team) both apply to an Engineering issue.
async function findLabelId(apiKey, name) {
  const data = await linearRequest(
    apiKey,
    `query Label($name: String!) {
      issueLabels(filter: { name: { eq: $name } }, first: 20) {
        nodes { id team { id } }
      }
    }`,
    { name }
  );
  const usable = data.issueLabels.nodes.filter((node) => !node.team || node.team.id === LINEAR_TEAM_ID);
  return usable[0]?.id ?? null;
}

/**
 * Creates the backport sub-ticket under the Dependabot ticket: `Backport to release/X.Y: <package>`, in
 * Todo, with the `backport-X.Y` label. One request, so a failure leaves no half-created ticket; the next
 * run finds a created one by its label or title (backportChildFor) and never creates a second.
 * With no such label in Linear the sub-ticket is created without it.
 */
async function createBackportTicket(linearKey, existing, alert, hold, titlePrefix, older = []) {
  const title = backportTitleFor(hold.branch, hold.pkg);
  const where = `${hold.pkg} ${hold.versions.join(", ")} on ${hold.branch}`;
  if (DRY_RUN) {
    console.log(`would create backport ${title} under ${titlePrefix} (${where})`);
    return;
  }
  const label = backportLabelFor(hold.branch);
  const labelId = await findLabelId(linearKey, label);
  if (!labelId)
    console.log(`       ${titlePrefix}: no "${label}" label in Linear; creating the backport without it`);
  const severity = alert.security_vulnerability?.severity;
  const result = await createIssue(linearKey, {
    title,
    description: backportDescription(alert, hold, existing, older),
    priority: PRIORITY_BY_SEVERITY[severity] ?? 3,
    stateId: LINEAR_TODO_STATE_ID,
    labelIds: labelId ? [labelId] : [],
    parentId: existing.id,
  });
  console.log(`backport ${result.identifier} ${result.url} (${where})`);
}

// Holds a ticket open for the release line: create its backport sub-ticket when missing. An existing one
// is left alone, open or closed: a ticket a person closed is never reopened, and one backport is enough.
async function holdForBackport(linearKey, existing, alert, hold, titlePrefix, older = []) {
  const child = backportChildFor(await loadChildren(linearKey, existing.id), hold.branch);
  const where = `${hold.pkg} ${hold.versions.join(", ")} on ${hold.branch}`;
  if (!child) {
    await createBackportTicket(linearKey, existing, alert, hold, titlePrefix, older);
    return;
  }
  const name = child.identifier ?? child.title;
  const note = isClosedState(child.state)
    ? `; backport ${name} is ${child.state.name}`
    : `; backport ${name}`;
  console.log(`hold   ${titlePrefix} (${where}${note})`);
}

// Closes the open backport sub-ticket for a branch whose lockfile is clean now, when its PR did not close
// it through `Fixes`.
async function closeBackportIfOpen(linearKey, existing, branch, doneState) {
  const child = backportChildFor(await loadChildren(linearKey, existing.id), branch);
  if (!child || isClosedState(child.state)) return;
  if (DRY_RUN) {
    console.log(`would close backport ${child.identifier ?? child.title} (${branch} is clean)`);
    return;
  }
  doneState.id ??= await resolveDoneStateId(linearKey);
  const result = await setIssueState(linearKey, child.id, doneState.id);
  console.log(`close  ${result.identifier} (backport; ${branch} is clean) ${result.url}`);
}

/**
 * Create pass for one open alert: a new Linear issue (idempotent by title prefix). Every alert here is
 * `state === "open"`, so a matching ticket that's already closed (completed/canceled) means the
 * vulnerability is still live without an active ticket — reopen it to Triage rather than skipping.
 * Active matches are left untouched so re-runs don't churn. Returns what it did, for the tally.
 */
async function syncOpenAlert(linearKey, issue, find = (prefix) => findIssue(linearKey, prefix)) {
  const existing = await find(issue.titlePrefix);
  const isClosed = existing && isClosedState(existing.state);

  if (existing && !isClosed) {
    console.log(`skip   ${issue.titlePrefix} (already in Linear)`);
    return "skipped";
  }
  if (DRY_RUN) {
    if (isClosed) {
      console.log(`would reopen ${issue.titlePrefix} (alert open; was "${existing.state.name}")`);
      return "reopened";
    }
    console.log(`would create ${JSON.stringify(issue.title)} [priority ${issue.priority}]`);
    return "created";
  }
  if (isClosed) {
    const result = await setIssueState(linearKey, existing.id, LINEAR_TRIAGE_STATE_ID);
    console.log(`reopen ${result.identifier} (alert open; was "${existing.state.name}") ${result.url}`);
    return "reopened";
  }
  const result = await createIssue(linearKey, issue);
  console.log(`create ${result.identifier} ${result.url}`);
  return "created";
}

/**
 * Reconcile pass for one resolved alert: close the matching open Linear issue, so a fixed/dismissed
 * alert doesn't leave a stale ticket behind. Issues already completed/canceled are skipped (no churn
 * on re-runs). A fixed alert the release-line gate still finds on the latest release's branch is held
 * open with its backport sub-ticket instead; a ticket someone already closed is never reopened by the
 * gate. When the branch is clean, an open backport sub-ticket is closed first, then the parent. Returns
 * "closed", "held", or null when there was nothing to do.
 */
async function closeResolvedAlert(
  linearKey,
  alert,
  titlePrefix,
  doneState,
  releaseLine,
  find = (prefix) => findIssue(linearKey, prefix)
) {
  const existing = await find(titlePrefix);
  if (!existing) return null; // never synced, nothing to close
  if (isClosedState(existing.state)) return null;
  const hold = releaseLineHold(alert, releaseLine);
  if (hold) {
    const older = olderLineExposures(alert, releaseLine);
    await holdForBackport(linearKey, existing, alert, hold, titlePrefix, older);
    return "held";
  }
  if (releaseLine && gatedAlert(alert)) {
    await closeBackportIfOpen(linearKey, existing, releaseLine.branch, doneState);
  }
  if (DRY_RUN) {
    console.log(`would close ${titlePrefix} (alert ${alert.state}; was "${existing.state.name}")`);
    return "closed";
  }
  doneState.id ??= await resolveDoneStateId(linearKey);
  const result = await setIssueState(linearKey, existing.id, doneState.id);
  console.log(`close  ${result.identifier} (alert ${alert.state}) ${result.url}`);
  return "closed";
}

/**
 * The reconcile pass. It runs after the create pass, so a GitHub failure while loading the release line
 * never stops new alerts from being ticketed. On that failure nothing is closed: closing unchecked is
 * what the gate exists to stop.
 */
async function reconcileResolved(linearKey, resolvedAlerts, loadLine, counts, config, find = undefined) {
  let releaseLine;
  try {
    releaseLine = await loadLine();
  } catch (err) {
    counts.failed += 1;
    console.error(`error  release-line gate: ${err.message}; skipping the reconcile pass`);
    return;
  }
  counts.failed += releaseLine?.olderFailed ?? 0;
  const doneState = { id: null };
  for (const alert of resolvedAlerts) {
    const titlePrefix = titlePrefixFor(config, alert.number);
    try {
      const outcome = await closeResolvedAlert(linearKey, alert, titlePrefix, doneState, releaseLine, find);
      if (outcome) counts[outcome] += 1;
    } catch (err) {
      counts.failed += 1;
      console.error(`error  ${titlePrefix}: ${err.message}`);
    }
  }
}

const emptyCounts = () => ({
  created: 0,
  reopened: 0,
  skipped: 0,
  closed: 0,
  held: 0,
  pending: 0,
  failed: 0,
});

const accessDenied = (err) => err.status === 403 || err.status === 404;

/**
 * Syncs one repository. A repository the token cannot read is a failure (or `pending` while it is on
 * PENDING_ACCESS) and never throws, so the others still run. Returns its counts.
 */
async function syncRepository(config, linearKey, ghToken) {
  const { repo } = config;
  const counts = emptyCounts();
  console.log(`::group::${repo}`);
  try {
    console.log(`Fetching Dependabot alerts for ${repo}${DRY_RUN ? " (dry run)" : ""}…`);
    let alerts;
    try {
      alerts = await fetchAllAlerts(repo, ghToken);
    } catch (err) {
      if (PENDING_ACCESS.has(repo) && accessDenied(err)) {
        counts.pending += 1;
        console.log(`::warning::${repo}: ${err.message}; access is pending, not synced`);
      } else {
        counts.failed += 1;
        console.error(`error  ${repo}: ${err.message}`);
      }
      return counts;
    }
    const openAlerts = alerts.filter((a) => a.state === "open");
    const resolvedAlerts = alerts.filter((a) => a.state !== "open");
    console.log(`Found ${openAlerts.length} open and ${resolvedAlerts.length} resolved alert(s).`);

    let tickets;
    try {
      tickets = await loadTicketIndex(linearKey, ticketStemFor(config));
    } catch (err) {
      counts.failed += 1;
      console.error(`error  ${repo}: reading existing Linear tickets: ${err.message}`);
      return counts;
    }
    const find = async (prefix) => tickets.get(prefix) ?? null;

    for (const alert of openAlerts) {
      const titlePrefix = titlePrefixFor(config, alert.number);
      try {
        counts[await syncOpenAlert(linearKey, buildIssue(alert, config), find)] += 1;
      } catch (err) {
        counts.failed += 1;
        console.error(`error  ${titlePrefix}: ${err.message}`);
      }
    }

    await reconcileResolved(
      linearKey,
      resolvedAlerts,
      config.releaseGate
        ? () => loadReleaseLine(repo, process.env.GITHUB_TOKEN, config.releaseGate.olderLines)
        : async () => {
            console.log("Release-line gate off: not configured for this repository.");
            return null;
          },
      counts,
      config,
      find
    );
    return counts;
  } finally {
    console.log("::endgroup::");
  }
}

const formatCounts = (c) =>
  `created=${c.created} reopened=${c.reopened} skipped=${c.skipped} closed=${c.closed} held=${c.held} pending=${c.pending} failed=${c.failed}`;

/**
 * Runs every repository in turn. Whatever one repository throws, it is counted as a failure and the
 * next still runs; each repository's counts are logged as it finishes, so a timeout leaves a record.
 * Returns the summed counts.
 */
async function syncAll(repositories, linearKey, ghToken) {
  const total = emptyCounts();
  for (const config of repositories) {
    let counts;
    try {
      counts = await syncRepository(config, linearKey, ghToken);
    } catch (err) {
      counts = { ...emptyCounts(), failed: 1 };
      console.error(`error  ${config.repo}: ${err.message}`);
    }
    console.log(`${config.repo}: ${formatCounts(counts)}`);
    for (const key of Object.keys(total)) total[key] += counts[key];
  }
  return total;
}

async function main() {
  const ghToken = requireEnv("DEPENDABOT_ALERTS_TOKEN");
  const linearKey = requireEnv("LINEAR_API_KEY", "LINEAR_ACCESS_KEY");

  const total = await syncAll(REPOSITORIES, linearKey, ghToken);
  console.log(`Done. ${formatCounts(total)}${DRY_RUN ? " (dry run)" : ""}`);
  if (total.failed > 0) process.exit(1);
}

// Shared by the container scanner; importing this module must never start a sync.
export {
  linearRequest,
  createIssue,
  setIssueState,
  resolveDoneStateId,
  LINEAR_TEAM_ID,
  LINEAR_TRIAGE_STATE_ID,
  LINEAR_TODO_STATE_ID,
  releaseBranchFor,
  isInVulnerableRange,
  lockfileVersions,
  releaseLineHold,
  olderLineExposures,
  REPOSITORIES,
  OLDER_SUPPORTED_LINES,
  titlePrefixFor,
  buildIssue,
  loadTicketIndex,
  fetchAllAlerts,
  syncRepository,
  syncAll,
  syncOpenAlert,
  reconcileResolved,
  backportLabelFor,
  backportTitleFor,
  backportDescription,
  backportChildFor,
  loadReleaseLine,
  closeResolvedAlert,
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
