#!/usr/bin/env node
// Syncs GitHub Dependabot alerts into Linear issues, in BOTH directions, for every repository in
// REPOSITORIES. Runs daily in CI (.github/workflows/dependabot-to-linear.yml).
//
// Create pass: for each OPEN alert, one Engineering issue in Triage (if not already present), with the
// `vulnerability` label and a priority from severity; a closed one is reopened to Triage.
// Reconcile pass: for each RESOLVED alert, close the matching issue (unless already completed/canceled).
//
// Release-line gate (repositories with `releaseGate`): a package whose fixed critical/high runtime npm
// alerts the latest release's branch still resolves gets one backport sub-ticket in Hazel's shape, and
// its open tickets stay open meanwhile. Older lines are only named in its text. See release-line-gate.mjs.
//
// A failing repository does not stop the others. Both passes are idempotent, matching issues by title
// prefix (`[Dependabot #N]` for formbricks/formbricks, `[Dependabot <repo>#N]` for the rest).
//
// Env:
//   DEPENDABOT_ALERTS_TOKEN  "Dependabot alerts: read" on EVERY repository in REPOSITORIES (the default
//                            GITHUB_TOKEN cannot read this API). Sent only to api.github.com.
//   GITHUB_TOKEN           reads the latest release and its branches' lockfile for the gate (public
//                            repositories only). Without it a gated repository's reconcile pass fails
//                            and closes nothing.
//   LINEAR_API_KEY | LINEAR_ACCESS_KEY  Linear personal API key with `read` and `write`.
// Flags:
//   --dry-run  log what would be written without writing to Linear
import { pathToFileURL } from "node:url";
import { openBackportNote, syncBackport } from "./dependabot-backports.mjs";
import {
  PENDING_ACCESS,
  REPOSITORIES,
  alertRefFor,
  backportShapeFor,
  buildIssue,
  fetchAllAlerts,
  supportedOlderLines,
  ticketStemFor,
  titlePrefixFor,
} from "./dependabot-repos.mjs";
import {
  LINEAR_TEAM_ID,
  LINEAR_TODO_STATE_ID,
  LINEAR_TRIAGE_STATE_ID,
  createIssue,
  linearRequest,
  loadBackportTickets,
  loadTicketIndex,
  resolveDoneStateId,
  setIssueState,
} from "./linear-issues.mjs";
import { backportTitleFor, isClosedState, loadReleaseLine, releaseLineGroups } from "./release-line-gate.mjs";

// Dry run is an option, read from the command line in main only, so importing this module never sets it.
const dryRunFromArgv = () => process.argv.includes("--dry-run");

function requireEnv(name, ...fallbacks) {
  for (const key of [name, ...fallbacks]) {
    if (process.env[key]) return process.env[key];
  }
  throw new Error(`Missing required env var: ${[name, ...fallbacks].join(" or ")}`);
}

/**
 * Create pass for one open alert (idempotent by title prefix). The alert is open, so a matching ticket
 * that's already closed means the vulnerability is live without an active ticket: reopen it to Triage.
 * Active matches are left untouched so re-runs don't churn. Returns what it did, for the tally.
 */
async function syncOpenAlert(linearKey, issue, find, { dryRun = false } = {}) {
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
 * Closes one resolved alert's open Dependabot ticket, unless a backport holds it. Tickets already
 * completed/canceled are skipped (no churn on re-runs). Returns "closed", "held", or null when there was
 * nothing to do.
 */
async function closeResolvedTicket(linearKey, alert, ticket, ctx) {
  if (!ticket || isClosedState(ticket.state)) return null;
  const titlePrefix = titlePrefixFor(ctx.config, alert.number);
  const note = ctx.held.get(ctx.refFor(alert.number)) ?? openBackportNote(ticket, ctx.backports);
  if (note) {
    console.log(`hold   ${titlePrefix} (${note})`);
    return "held";
  }
  if (ctx.dryRun) {
    console.log(`would close ${titlePrefix} (alert ${alert.state}; was "${ticket.state.name}")`);
    return "closed";
  }
  ctx.doneState.id ??= await resolveDoneStateId(linearKey);
  const result = await setIssueState(linearKey, ticket.id, ctx.doneState.id);
  console.log(`close  ${result.identifier} (alert ${alert.state}) ${result.url}`);
  return "closed";
}

/**
 * The reconcile pass for one repository. It runs after the create pass, so a failure while loading the
 * release line, the ticket index or the backport tickets never stops new alerts from being ticketed. On
 * that failure nothing is closed: closing unchecked is what the gate exists to stop. Backports are synced
 * first, one per package, then each resolved alert's ticket is closed or held. `tickets` is the index the
 * create pass read. The backport tickets are read here, per repository, so a later repository never acts
 * on a list read before an earlier one's pass (a person may have canceled or added one meanwhile).
 */
async function reconcileResolved(linearKey, resolvedAlerts, loadLine, counts, options = {}) {
  const { config = REPOSITORIES[0], dryRun = false } = options;
  if (resolvedAlerts.length === 0) return; // nothing to close or gate
  let releaseLine;
  let backports;
  let index;
  try {
    releaseLine = await loadLine();
    backports = await loadBackportTickets(linearKey);
    index = options.tickets ?? (await loadTicketIndex(linearKey, ticketStemFor(config)));
  } catch (err) {
    counts.failed += 1;
    console.error(`error  ${config.repo} reconcile: ${err.message}; skipping the reconcile pass`);
    return;
  }
  counts.failed += releaseLine?.olderUnread?.length ?? 0;
  const refFor = (number) => alertRefFor(config, number);
  const tickets = new Map(
    resolvedAlerts.map((alert) => [
      refFor(alert.number),
      index.get(titlePrefixFor(config, alert.number)) ?? null,
    ])
  );
  const ctx = {
    config,
    refFor,
    shape: backportShapeFor(config),
    releaseLine,
    tickets,
    backports,
    doneState: { id: null },
    held: new Map(),
    labels: new Map(),
    counts,
    dryRun,
  };
  const groups = [...releaseLineGroups(resolvedAlerts, releaseLine, refFor).values()];
  // Every alert the line was checked clean for, whatever its package: a backport's other alerts count.
  ctx.checkedClean = new Set(
    groups.flatMap(({ alerts, holds }) => {
      const held = new Set(holds.map(({ alert }) => refFor(alert.number)));
      return alerts.filter((ref) => !held.has(ref));
    })
  );
  for (const group of groups) {
    try {
      await syncBackport(linearKey, group, ctx);
    } catch (err) {
      counts.failed += 1;
      console.error(
        `error  ${backportTitleFor(group.branch, group.pkg, ctx.shape.repoName)}: ${err.message}`
      );
      for (const { alert } of group.holds)
        ctx.held.set(refFor(alert.number), "its backport failed; retried next run");
    }
  }
  for (const alert of resolvedAlerts) {
    try {
      const outcome = await closeResolvedTicket(linearKey, alert, tickets.get(refFor(alert.number)), ctx);
      if (outcome) counts[outcome] += 1;
    } catch (err) {
      counts.failed += 1;
      console.error(`error  ${titlePrefixFor(config, alert.number)}: ${err.message}`);
    }
  }
}

const emptyCounts = () => ({
  created: 0,
  reopened: 0,
  skipped: 0,
  closed: 0,
  held: 0,
  backportsOpened: 0,
  backportsClosed: 0,
  pending: 0,
  failed: 0,
});

const accessDenied = (err) => err.status === 403 || err.status === 404;

// The release line of a gated repository with its older supported lines, or null (gate off) otherwise.
function releaseLineLoader(config, now) {
  if (!config.releaseGate) {
    return async () => {
      console.log("Release-line gate off: not configured for this repository.");
      return null;
    };
  }
  const olderLines = supportedOlderLines(config.releaseGate.olderLines, now);
  return () => loadReleaseLine(config.repo, process.env.GITHUB_TOKEN, olderLines);
}

/**
 * Syncs one repository. A repository the token cannot read is a failure (or `pending` while it is on
 * PENDING_ACCESS) and never throws, so the others still run. Returns its counts. `now` decides which
 * older lines are still supported.
 */
async function syncRepository(config, linearKey, ghToken, options = {}) {
  const { dryRun = false, now = new Date() } = options;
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
      const issue = buildIssue(alert, config);
      try {
        counts[await syncOpenAlert(linearKey, issue, find, { dryRun })] += 1;
      } catch (err) {
        counts.failed += 1;
        console.error(`error  ${issue.titlePrefix}: ${err.message}`);
      }
    }
    await reconcileResolved(linearKey, resolvedAlerts, releaseLineLoader(config, now), counts, {
      config,
      tickets,
      dryRun,
    });
    return counts;
  } finally {
    console.log("::endgroup::");
  }
}

const formatCounts = (c) =>
  `created=${c.created} reopened=${c.reopened} skipped=${c.skipped} closed=${c.closed} held=${c.held} backports opened=${c.backportsOpened} closed=${c.backportsClosed} pending=${c.pending} failed=${c.failed}`;

// Runs every repository in turn; whatever one throws counts as a failure and the next still runs. Each
// repository's counts are logged as it finishes, so a timeout leaves a record. Returns the summed counts.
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
  loadTicketIndex,
  fetchAllAlerts,
  syncRepository,
  syncAll,
  reconcileResolved,
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
