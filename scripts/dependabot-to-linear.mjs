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
// with the `backport-X.Y` label, in Todo (another gated repository: its name in
// the title, `Backport to js release/X.Y: <package>`, and no label, which is
// formbricks/formbricks' backport scope). The parent stays open while that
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
import {
  PENDING_ACCESS,
  REPOSITORIES,
  backportShapeFor,
  buildIssue,
  supportedOlderLines,
  ticketStemFor,
  titlePrefixFor,
} from "./dependabot-repos.mjs";
import {
  LINEAR_TEAM_ID,
  LINEAR_TODO_STATE_ID,
  LINEAR_TRIAGE_STATE_ID,
  PRIORITY_BY_SEVERITY,
  createIssue,
  findIssue,
  findLabelId,
  linearRequest,
  loadChildren,
  loadTicketIndex,
  resolveDoneStateId,
  setIssueState,
} from "./linear-issues.mjs";
import {
  FETCH_TIMEOUT_MS,
  GITHUB_API_ORIGIN,
  PRODUCT_BACKPORT,
  backportChildFor,
  backportDescription,
  backportLabelFor,
  backportTitleFor,
  gatedAlert,
  isClosedState,
  loadReleaseLine,
  olderLineExposures,
  releaseLineHold,
} from "./release-line-gate.mjs";

// Dry run is an explicit option on every pass (`{ dryRun }`), read from the command line in main only,
// so importing this module never decides it and tests can turn it on.
const dryRunFromArgv = () => process.argv.includes("--dry-run");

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
      // The body is logged: whatever it echoes, the token never reaches the log.
      const body = (await res.text()).slice(0, 500).replaceAll(token, "***");
      throw Object.assign(
        new Error(`GitHub API ${res.status} fetching Dependabot alerts for ${repo}: ${body}`),
        { status: res.status }
      );
    }
    const batch = await res.json();
    alerts.push(...batch);
    url = parseNextLink(res.headers.get("link"));
  }
  return alerts;
}

/**
 * Creates the backport sub-ticket under the Dependabot ticket: `Backport to release/X.Y: <package>`, in
 * Todo, with the `backport-X.Y` label where the repository's gate sets one (`shape.label`; only
 * formbricks/formbricks). One request, so a failure leaves no half-created ticket; the next run finds a
 * created one by its label or title (backportChildFor) and never creates a second.
 * With no such label in Linear the sub-ticket is created without it.
 */
async function createBackportTicket(linearKey, existing, alert, hold, titlePrefix, { older, shape, dryRun }) {
  const title = backportTitleFor(hold.branch, hold.pkg, shape.repoName);
  const where = `${hold.pkg} ${hold.versions.join(", ")} on ${hold.branch}`;
  if (dryRun) {
    console.log(`would create backport ${title} under ${titlePrefix} (${where})`);
    return;
  }
  const label = shape.label ? backportLabelFor(hold.branch) : null;
  const labelId = label ? await findLabelId(linearKey, label) : null;
  if (label && !labelId)
    console.log(`       ${titlePrefix}: no "${label}" label in Linear; creating the backport without it`);
  const severity = alert.security_vulnerability?.severity;
  const result = await createIssue(linearKey, {
    title,
    description: backportDescription(alert, hold, existing, older, shape),
    priority: PRIORITY_BY_SEVERITY[severity] ?? 3,
    stateId: LINEAR_TODO_STATE_ID,
    labelIds: labelId ? [labelId] : [],
    parentId: existing.id,
  });
  console.log(`backport ${result.identifier} ${result.url} (${where})`);
}

// Holds a ticket open for the release line: create its backport sub-ticket when missing. An existing one
// is left alone, open or closed: a ticket a person closed is never reopened, and one backport is enough.
async function holdForBackport(linearKey, existing, alert, hold, titlePrefix, gate) {
  const child = backportChildFor(await loadChildren(linearKey, existing.id), hold.branch, gate.shape);
  const where = `${hold.pkg} ${hold.versions.join(", ")} on ${hold.branch}`;
  if (!child) {
    await createBackportTicket(linearKey, existing, alert, hold, titlePrefix, gate);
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
async function closeBackportIfOpen(linearKey, existing, branch, doneState, { shape, dryRun }) {
  const child = backportChildFor(await loadChildren(linearKey, existing.id), branch, shape);
  if (!child || isClosedState(child.state)) return;
  if (dryRun) {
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
async function syncOpenAlert(
  linearKey,
  issue,
  find = (prefix) => findIssue(linearKey, prefix),
  { dryRun = false } = {}
) {
  const existing = await find(issue.titlePrefix);
  const isClosed = existing && isClosedState(existing.state);

  if (existing && !isClosed) {
    console.log(`skip   ${issue.titlePrefix} (already in Linear)`);
    return "skipped";
  }
  if (dryRun) {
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
  find = (prefix) => findIssue(linearKey, prefix),
  { dryRun = false } = {}
) {
  const existing = await find(titlePrefix);
  if (!existing) return null; // never synced, nothing to close
  if (isClosedState(existing.state)) return null;
  const hold = releaseLineHold(alert, releaseLine);
  // A release line loaded without a shape is formbricks/formbricks' (syncRepository always sets one).
  const shape = releaseLine?.backport ?? PRODUCT_BACKPORT;
  if (hold) {
    const older = olderLineExposures(alert, releaseLine);
    await holdForBackport(linearKey, existing, alert, hold, titlePrefix, { older, shape, dryRun });
    return "held";
  }
  if (releaseLine && gatedAlert(alert)) {
    await closeBackportIfOpen(linearKey, existing, releaseLine.branch, doneState, { shape, dryRun });
  }
  if (dryRun) {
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
async function reconcileResolved(
  linearKey,
  resolvedAlerts,
  loadLine,
  counts,
  config,
  find = undefined,
  options = {}
) {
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
      const outcome = await closeResolvedAlert(
        linearKey,
        alert,
        titlePrefix,
        doneState,
        releaseLine,
        find,
        options
      );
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
 * PENDING_ACCESS) and never throws, so the others still run. Returns its counts. `dryRun` logs what
 * would be written and sends no Linear mutation; `now` is the clock that decides which older lines are
 * still supported.
 */
async function syncRepository(config, linearKey, ghToken, { dryRun = false, now = new Date() } = {}) {
  const { repo } = config;
  const counts = emptyCounts();
  console.log(`::group::${repo}`);
  try {
    console.log(`Fetching Dependabot alerts for ${repo}${dryRun ? " (dry run)" : ""}…`);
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
        counts[await syncOpenAlert(linearKey, buildIssue(alert, config), find, { dryRun })] += 1;
      } catch (err) {
        counts.failed += 1;
        console.error(`error  ${titlePrefix}: ${err.message}`);
      }
    }

    await reconcileResolved(
      linearKey,
      resolvedAlerts,
      config.releaseGate
        ? async () => {
            const olderLines = supportedOlderLines(config.releaseGate.olderLines, now);
            const line = await loadReleaseLine(repo, process.env.GITHUB_TOKEN, olderLines);
            return line && { ...line, backport: backportShapeFor(config) };
          }
        : async () => {
            console.log("Release-line gate off: not configured for this repository.");
            return null;
          },
      counts,
      config,
      find,
      { dryRun }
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
async function syncAll(repositories, linearKey, ghToken, options = {}) {
  const total = emptyCounts();
  for (const config of repositories) {
    let counts;
    try {
      counts = await syncRepository(config, linearKey, ghToken, options);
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

  const dryRun = dryRunFromArgv();
  const total = await syncAll(REPOSITORIES, linearKey, ghToken, { dryRun });
  console.log(`Done. ${formatCounts(total)}${dryRun ? " (dry run)" : ""}`);
  if (total.failed > 0) process.exit(1);
}

export {
  releaseBranchFor,
  isInVulnerableRange,
  lockfileVersions,
  releaseLineHold,
  olderLineExposures,
  backportLabelFor,
  backportTitleFor,
  backportDescription,
  backportChildFor,
  loadReleaseLine,
} from "./release-line-gate.mjs";

export {
  OLDER_SUPPORTED_LINES,
  REPOSITORIES,
  supportedOlderLines,
  titlePrefixFor,
  buildIssue,
} from "./dependabot-repos.mjs";

// Shared by the container scanner; importing this module must never start a sync.
export {
  linearRequest,
  createIssue,
  setIssueState,
  resolveDoneStateId,
  LINEAR_TEAM_ID,
  LINEAR_TRIAGE_STATE_ID,
  LINEAR_TODO_STATE_ID,
  loadChildren,
  loadTicketIndex,
  fetchAllAlerts,
  syncRepository,
  syncAll,
  syncOpenAlert,
  reconcileResolved,
  closeResolvedAlert,
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
