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
  PRIORITY_BY_SEVERITY,
  createIssue,
  findLabelIds,
  linearRequest,
  loadBackportTickets,
  loadTicketIndex,
  resolveDoneStateId,
  setIssueState,
} from "./linear-issues.mjs";
import {
  backportAlertRefs,
  backportDescription,
  backportLabelFor,
  backportTitleFor,
  isBackportFor,
  isClosedState,
  loadReleaseLine,
  mergedHold,
  mergedOlderExposures,
  releaseLineGroups,
} from "./release-line-gate.mjs";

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

// The backport goes under the most severe held alert's open Dependabot ticket, or under a closed one when
// all of them are closed. A closed ticket is not reopened: the sub-ticket carries the work.
function backportParent(group, ctx) {
  const parents = group.holds.map(({ alert }) => ctx.tickets.get(ctx.refFor(alert.number))).filter(Boolean);
  return parents.find((ticket) => !isClosedState(ticket.state)) ?? parents[0] ?? null;
}

const TODO = { name: "Todo", type: "unstarted" };

/**
 * Creates the package's backport sub-ticket for the line in the shape Hazel gives one at triage:
 * `Backport to [<repo> ]release/X.Y: <parent title>`, in Todo, size S, labelled `security` and the severity (and
 * `backport-X.Y` where the repository's shape sets it: formbricks/formbricks only), under a Dependabot
 * ticket of the package, listing the alerts it covers. Its priority is the parent's, which Hazel sets
 * from our own rating; the upstream severity stands in when the parent has none. One request, so a
 * failure leaves no half-created ticket. Without any Dependabot ticket (all archived) the package stands
 * in for the parent title, and the sub-ticket has no parent.
 */
async function createBackportTicket(linearKey, group, parent, ctx) {
  const { alert } = group.holds[0];
  const hold = mergedHold(group.holds);
  const { shape } = ctx;
  const title = backportTitleFor(group.branch, parent?.title ?? group.pkg, shape.repoName);
  const where = `${group.pkg} ${hold.versions.join(", ")} on ${group.branch}`;
  const under = parent ? ` under ${parent.identifier}` : "";
  const parentRef = parent ? { id: parent.id } : null;
  const severity = alert.security_vulnerability.severity;
  // Linear reports "no priority" as 0, so `||` and not `??`.
  const priority = parent?.priority || (PRIORITY_BY_SEVERITY[severity] ?? 3);
  if (ctx.dryRun) {
    console.log(`would create backport ${title}${under} [priority ${priority}] (${where})`);
    return { id: null, identifier: "(new)", title, description: "", state: TODO, parent: parentRef };
  }
  const names = [shape.label ? backportLabelFor(group.branch) : null, "security"];
  names.push(severity[0].toUpperCase() + severity.slice(1));
  const { ids: labelIds, missing } = await findLabelIds(linearKey, names.filter(Boolean), ctx.labels);
  // The line's `backport-X.Y` is the backport's scope: without it, fail and retry next run.
  if (names[0] && missing.includes(names[0]))
    throw new Error(`${title}: label ${names[0]} is missing in Linear`);
  if (missing.length)
    console.log(`       ${title}: left out labels missing in Linear: ${missing.join(", ")}`);
  if (!parent)
    console.log(`warn   ${title}: no Dependabot ticket to hang it under; created without a parent`);
  const alertRefs = group.holds
    .map((held) => held.alert.number)
    .sort((a, b) => a - b)
    .map(ctx.refFor);
  const older = mergedOlderExposures(group.holds, ctx.releaseLine);
  const result = await createIssue(linearKey, {
    title,
    description: backportDescription(alert, hold, parent, { alertRefs, older, shape }),
    priority,
    stateId: LINEAR_TODO_STATE_ID,
    labelIds,
    parentId: parent?.id,
  });
  console.log(`backport ${result.identifier} ${result.url}${under} (${where})`);
  return { ...result, title, description: "", state: TODO, parent: parentRef };
}

async function closeTicket(linearKey, ticket, ctx, why) {
  if (ctx.dryRun) {
    console.log(`would close ${ticket.identifier} (${why})`);
    return;
  }
  ctx.doneState.id ??= await resolveDoneStateId(linearKey);
  const result = await setIssueState(linearKey, ticket.id, ctx.doneState.id);
  console.log(`close  ${result.identifier} (${why}) ${result.url}`);
}

// The package's backports for the line, whoever opened them: Hazel at triage, a person, or this sync. A
// backport covers the alerts it lists and the alert of its parent; it is the package's when it covers one
// of the package's alerts. The line is read from the title, as the factory's backport lane reads it.
function packageBackports(group, ctx) {
  const parentAlert = new Map(
    [...ctx.tickets].filter(([, ticket]) => ticket).map(([ref, ticket]) => [ticket.id, ref])
  );
  const groupAlerts = new Set(group.alerts);
  return ctx.backports
    .filter((ticket) => isBackportFor(ticket, group.branch, ctx.shape.repoName))
    .map((ticket) => {
      const parentRef = parentAlert.get(ticket.parent?.id);
      const covers = new Set(backportAlertRefs(ticket));
      if (parentRef !== undefined) covers.add(parentRef);
      return { ticket, covers };
    })
    .filter(({ covers }) => [...covers].some((ref) => groupAlerts.has(ref)));
}

/**
 * Brings one package's backport sub-ticket for the line in step with the branch, and records which
 * Dependabot tickets it holds open. The package's backports are found by line and alert among every
 * backport ticket (packageBackports), whatever state the parent is in:
 * - branch clean: an open sub-ticket is closed (its PR did not close it through `Fixes`);
 * - branch vulnerable, sub-ticket open: the held alerts' tickets stay open;
 * - branch vulnerable, the alerts were covered by a backport that is now closed (a person canceled it, or
 *   its PR closed it): no second one for them, and their tickets close, so a canceled backport cannot
 *   hold them open forever;
 * - otherwise one is created for the alerts no backport covered yet, under an open ticket when there is one.
 */
async function syncBackport(linearKey, group, ctx) {
  const title = backportTitleFor(group.branch, group.pkg, ctx.shape.repoName);
  const found = packageBackports(group, ctx);
  const openOnes = found.filter(({ ticket }) => !isClosedState(ticket.state)).map(({ ticket }) => ticket);
  const open = openOnes[0];
  if (group.holds.length === 0) {
    for (const ticket of openOnes) {
      await closeTicket(linearKey, ticket, ctx, `backport; ${group.branch} is clean`);
      ticket.state = { name: "Done", type: "completed" };
      ctx.counts.backportsClosed += 1;
    }
    return;
  }
  const hold = (holds, note) => holds.forEach(({ alert }) => ctx.held.set(ctx.refFor(alert.number), note));
  if (open) {
    hold(group.holds, `backport ${open.identifier}`);
    return;
  }
  const covered = new Map();
  for (const { ticket, covers } of found) {
    for (const ref of covers) covered.set(ref, ticket);
  }
  const isCovered = ({ alert }) => covered.has(ctx.refFor(alert.number));
  for (const { alert } of group.holds.filter(isCovered)) {
    const decided = covered.get(ctx.refFor(alert.number));
    console.log(
      `skip   ${title} for ${titlePrefixFor(ctx.config, alert.number)}: ${decided.identifier} is ${decided.state.name}, so no second backport (${group.branch} still resolves it)`
    );
  }
  const uncovered = group.holds.filter((held) => !isCovered(held));
  if (uncovered.length === 0) return;
  const pending = { ...group, holds: uncovered };
  const created = await createBackportTicket(linearKey, pending, backportParent(pending, ctx), ctx);
  ctx.backports.push(created);
  ctx.counts.backportsOpened += 1;
  hold(uncovered, `backport ${created.identifier}`);
}

// A Dependabot ticket stays open while any backport sub-ticket under it is open, on any line: one opened
// for a line that is no longer the latest is not read by the gate any more, so a person closes it.
function openBackportNote(ticket, backports) {
  const child = backports.find(
    (backport) => backport.parent?.id === ticket.id && !isClosedState(backport.state)
  );
  return child ? `backport ${child.identifier} is still open` : null;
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
 * create pass read; `loadBackports` shares one read of the backport tickets across repositories.
 */
async function reconcileResolved(linearKey, resolvedAlerts, loadLine, counts, options = {}) {
  const { config = REPOSITORIES[0], dryRun = false } = options;
  if (resolvedAlerts.length === 0) return; // nothing to close or gate
  let releaseLine;
  let backports;
  let index;
  try {
    releaseLine = await loadLine();
    backports = await (options.loadBackports ?? (() => loadBackportTickets(linearKey)))();
    index = options.tickets ?? (await loadTicketIndex(linearKey, ticketStemFor(config)));
  } catch (err) {
    counts.failed += 1;
    console.error(`error  ${config.repo} reconcile: ${err.message}; skipping the reconcile pass`);
    return;
  }
  counts.failed += releaseLine?.olderFailed ?? 0;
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
  for (const group of releaseLineGroups(resolvedAlerts, releaseLine, refFor).values()) {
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
  const { dryRun = false, now = new Date(), loadBackports } = options;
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
      loadBackports,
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
  let backports;
  // A failed read is not cached: one Linear error costs one repository's reconcile pass.
  const loadBackports = () =>
    (backports ??= loadBackportTickets(linearKey).catch((err) => {
      backports = undefined;
      throw err;
    }));
  const shared = { ...options, loadBackports };
  for (const config of repositories) {
    let counts;
    try {
      counts = await syncRepository(config, linearKey, ghToken, shared);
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
