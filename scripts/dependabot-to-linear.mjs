#!/usr/bin/env node
// Syncs GitHub Dependabot alerts into Linear issues, in BOTH directions.
// Runs daily in CI (.github/workflows/dependabot-to-linear.yml).
//
// Create pass: for each OPEN alert, one Engineering issue in Triage (if not
// already present), with the `vulnerability` label and a priority from severity.
// Reconcile pass: for each RESOLVED alert, close the matching issue (unless
// already completed/canceled).
//
// Release-line gate: a package with fixed critical/high runtime npm alerts that
// the deployed release branch still resolves gets one backport sub-ticket for
// that line (`Backport to release/X.Y: <parent title>`, Todo, `backport-X.Y`), even
// when its Dependabot tickets are already closed. Open Dependabot tickets stay
// open while their backport is open. See release-line-gate.mjs.
//
// Both passes are idempotent: issues are matched by a stable
// `[Dependabot #<number>]` title prefix, so re-running never creates duplicates
// and never re-closes an already-closed ticket.
//
// Env:
//   GITHUB_REPOSITORY      "owner/repo" (provided automatically in Actions)
//   DEPENDABOT_ALERTS_TOKEN  token with "Dependabot alerts: read" (the default
//                            GITHUB_TOKEN cannot read this API)
//   GITHUB_TOKEN           reads the latest release and its branch's lockfile
//                            for the release-line gate. Without it the reconcile
//                            pass fails and closes nothing.
//   LINEAR_API_KEY | LINEAR_ACCESS_KEY  Linear personal API key with BOTH
//                            `read` (to dedupe against existing issues) and
//                            `write` / `issues:create` (to create new ones).
//                            Generated at Settings → API → Personal API keys.
// Flags:
//   --dry-run  log what would be created without writing to Linear
import { pathToFileURL } from "node:url";
import {
  LINEAR_TEAM_ID,
  LINEAR_TODO_STATE_ID,
  LINEAR_TRIAGE_STATE_ID,
  PRIORITY_BY_SEVERITY,
  createIssue,
  findIssue,
  findLabelIds,
  linearRequest,
  loadBackportTickets,
  resolveDoneStateId,
  setIssueState,
} from "./linear-issues.mjs";
import {
  FETCH_TIMEOUT_MS,
  backportAlertNumbers,
  backportDescription,
  backportLabelFor,
  backportTitleFor,
  isBackportFor,
  isClosedState,
  loadReleaseLine,
  mergedHold,
  releaseLineGroups,
} from "./release-line-gate.mjs";

const DRY_RUN = process.argv.includes("--dry-run");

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
  let url = `https://api.github.com/repos/${repo}/dependabot/alerts?per_page=100`;
  while (url) {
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
      throw new Error(`GitHub API ${res.status} fetching Dependabot alerts: ${body.slice(0, 500)}`);
    }
    const batch = await res.json();
    alerts.push(...batch);
    url = parseNextLink(res.headers.get("link"));
  }
  return alerts;
}

function buildIssue(alert) {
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

  const titlePrefix = `[Dependabot #${number}]`;
  const title = `${titlePrefix} ${pkg} — ${summary}`;

  const description = [
    `**Dependabot alert [#${number}](${alert.html_url})**`,
    "",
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

/**
 * Create pass for one open alert: a new Linear issue (idempotent by title prefix). Every alert here is
 * `state === "open"`, so a matching ticket that's already closed (completed/canceled) means the
 * vulnerability is still live without an active ticket — reopen it to Triage rather than skipping.
 * Active matches are left untouched so re-runs don't churn. Returns what it did, for the tally.
 */
async function syncOpenAlert(linearKey, issue) {
  const existing = await findIssue(linearKey, issue.titlePrefix);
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
    console.log(`would create ${issue.title} [priority ${issue.priority}]`);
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

// The Dependabot ticket of every resolved alert, looked up one by one. A failed lookup is counted and that
// alert is left out of the pass: nothing is closed, and no backport is created for its package, this run.
async function findTickets(linearKey, alerts, counts) {
  const tickets = new Map();
  for (const alert of alerts) {
    const titlePrefix = `[Dependabot #${alert.number}]`;
    try {
      tickets.set(alert.number, await findIssue(linearKey, titlePrefix));
    } catch (err) {
      counts.failed += 1;
      console.error(`error  ${titlePrefix}: ${err.message}`);
    }
  }
  return tickets;
}

// The backport goes under the most severe held alert's open Dependabot ticket, or under a closed one when
// all of them are closed. A closed ticket is not reopened: the sub-ticket carries the work.
function backportParent(group, tickets) {
  const parents = group.holds.map(({ alert }) => tickets.get(alert.number)).filter(Boolean);
  return parents.find((ticket) => !isClosedState(ticket.state)) ?? parents[0] ?? null;
}

const TODO = { name: "Todo", type: "unstarted" };

/**
 * Creates the package's backport sub-ticket for the line in the shape Hazel gives one at triage:
 * `Backport to release/X.Y: <parent title>`, in Todo, size S, labelled `backport-X.Y`, `security` and the
 * severity, under a Dependabot ticket of the package, and listing the alerts it covers. Its priority is the
 * parent's, which Hazel sets from our own rating; the upstream severity stands in when the parent has none. One request, so a
 * failure leaves no half-created ticket; the next run finds a created one under its parent and never
 * creates a second. Without any Dependabot ticket (all archived) the package stands in for the parent
 * title, and the sub-ticket has no parent.
 */
async function createBackportTicket(linearKey, group, parent, labelCache) {
  const { alert } = group.holds[0];
  const hold = mergedHold(group.holds);
  const title = backportTitleFor(group.branch, parent?.title ?? group.pkg);
  const where = `${group.pkg} ${hold.versions.join(", ")} on ${group.branch}`;
  const under = parent ? ` under ${parent.identifier}` : "";
  const parentRef = parent ? { id: parent.id } : null;
  const severity = alert.security_vulnerability.severity;
  // Linear reports "no priority" as 0, so `||` and not `??`.
  const priority = parent?.priority || (PRIORITY_BY_SEVERITY[severity] ?? 3);
  if (DRY_RUN) {
    console.log(`would create backport ${title}${under} [priority ${priority}] (${where})`);
    return { id: null, identifier: "(new)", title, description: "", state: TODO, parent: parentRef };
  }
  // Hazel's labels: the line's `backport-X.Y` (the backport's scope: without it, fail and retry), then
  // `security` and the severity, left out when missing.
  const names = [backportLabelFor(group.branch), "security", severity[0].toUpperCase() + severity.slice(1)];
  const { ids: labelIds, missing } = await findLabelIds(linearKey, names, labelCache);
  if (missing.includes(names[0])) throw new Error(`${title}: label ${names[0]} is missing in Linear`);
  if (missing.length)
    console.log(`       ${title}: left out labels missing in Linear: ${missing.join(", ")}`);
  if (!parent)
    console.log(`warn   ${title}: no Dependabot ticket to hang it under; created without a parent`);
  const alertNumbers = group.holds.map((held) => held.alert.number).sort((a, b) => a - b);
  const result = await createIssue(linearKey, {
    title,
    description: backportDescription(alert, hold, parent, alertNumbers),
    priority,
    stateId: LINEAR_TODO_STATE_ID,
    labelIds,
    parentId: parent?.id,
  });
  console.log(`backport ${result.identifier} ${result.url}${under} (${where})`);
  return { ...result, title, description: "", state: TODO, parent: parentRef };
}

async function closeTicket(linearKey, ticket, doneState, why) {
  if (DRY_RUN) {
    console.log(`would close ${ticket.identifier} (${why})`);
    return;
  }
  doneState.id ??= await resolveDoneStateId(linearKey);
  const result = await setIssueState(linearKey, ticket.id, doneState.id);
  console.log(`close  ${result.identifier} (${why}) ${result.url}`);
}

// The package's backports for the line, whoever opened them: Hazel at triage, a person, or this sync. A
// backport covers the alerts it lists and the alert of its parent; it is the package's when it covers one
// of the package's alerts. The line is read from the title, as the factory's backport lane reads it.
function packageBackports(group, ctx) {
  const parentAlert = new Map(
    [...ctx.tickets].filter(([, ticket]) => ticket).map(([number, ticket]) => [ticket.id, number])
  );
  const groupAlerts = new Set(group.alerts);
  return ctx.backports
    .filter((ticket) => isBackportFor(ticket, group.branch))
    .map((ticket) => {
      const parentNumber = parentAlert.get(ticket.parent?.id);
      const covers = new Set(backportAlertNumbers(ticket));
      if (parentNumber !== undefined) covers.add(parentNumber);
      return { ticket, covers };
    })
    .filter(({ covers }) => [...covers].some((number) => groupAlerts.has(number)));
}

/**
 * Brings one package's backport sub-ticket for the line in step with the branch, and records which
 * Dependabot tickets it holds open. The package's backports are found by line and parent among every
 * backport ticket (packageBackports), whatever state the parent is in:
 * - branch clean: an open sub-ticket is closed (its PR did not close it through `Fixes`);
 * - branch vulnerable, sub-ticket open: the held alerts' tickets stay open;
 * - branch vulnerable, the alerts were covered by a backport that is now closed (a person canceled it, or
 *   its PR closed it): no second one for them, and their tickets close, so a canceled backport cannot
 *   hold them open forever;
 * - otherwise one is created for the alerts no backport covered yet, under an open ticket when there is one.
 */
async function syncBackport(linearKey, group, ctx) {
  const title = backportTitleFor(group.branch, group.pkg);
  const found = packageBackports(group, ctx);
  const openOnes = found.filter(({ ticket }) => !isClosedState(ticket.state)).map(({ ticket }) => ticket);
  const open = openOnes[0];
  if (group.holds.length === 0) {
    for (const ticket of openOnes) {
      await closeTicket(linearKey, ticket, ctx.doneState, `backport; ${group.branch} is clean`);
      ticket.state = { name: "Done", type: "completed" };
      ctx.counts.backportsClosed += 1;
    }
    return;
  }
  const hold = (holds, note) => holds.forEach(({ alert }) => ctx.held.set(alert.number, note));
  if (open) {
    hold(group.holds, `backport ${open.identifier}`);
    return;
  }
  const covered = new Map();
  for (const { ticket, covers } of found) {
    for (const number of covers) covered.set(number, ticket);
  }
  const uncovered = group.holds.filter(({ alert }) => !covered.has(alert.number));
  for (const { alert } of group.holds.filter(({ alert: held }) => covered.has(held.number))) {
    const decided = covered.get(alert.number);
    console.log(
      `skip   ${title} for [Dependabot #${alert.number}]: ${decided.identifier} is ${decided.state.name}, so no second backport (${group.branch} still resolves it)`
    );
  }
  if (uncovered.length === 0) return;
  if (uncovered.some(({ alert }) => !ctx.tickets.has(alert.number))) {
    hold(uncovered, "a ticket lookup failed; the backport is created next run");
    return;
  }
  const pending = { ...group, holds: uncovered };
  const parent = backportParent(pending, ctx.tickets);
  const created = await createBackportTicket(linearKey, pending, parent, ctx.labels);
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
  const titlePrefix = `[Dependabot #${alert.number}]`;
  const note = ctx.held.get(alert.number) ?? openBackportNote(ticket, ctx.backports);
  if (note) {
    console.log(`hold   ${titlePrefix} (${note})`);
    return "held";
  }
  if (DRY_RUN) {
    console.log(`would close ${titlePrefix} (alert ${alert.state}; was "${ticket.state.name}")`);
    return "closed";
  }
  ctx.doneState.id ??= await resolveDoneStateId(linearKey);
  const result = await setIssueState(linearKey, ticket.id, ctx.doneState.id);
  console.log(`close  ${result.identifier} (alert ${alert.state}) ${result.url}`);
  return "closed";
}

/**
 * The reconcile pass. It runs after the create pass, so a failure while loading the release line or the
 * backport tickets never stops new alerts from being ticketed. On that failure nothing is closed: closing
 * unchecked is what the gate exists to stop. Backports are synced first, one per package, then each
 * resolved alert's ticket is closed or held.
 */
async function reconcileResolved(linearKey, resolvedAlerts, loadLine, counts) {
  let releaseLine;
  let backports;
  try {
    releaseLine = await loadLine();
    backports = await loadBackportTickets(linearKey);
  } catch (err) {
    counts.failed += 1;
    console.error(`error  release-line gate: ${err.message}; skipping the reconcile pass`);
    return;
  }
  const tickets = await findTickets(linearKey, resolvedAlerts, counts);
  const ctx = { tickets, backports, doneState: { id: null }, held: new Map(), labels: new Map(), counts };
  for (const group of releaseLineGroups(resolvedAlerts, releaseLine).values()) {
    try {
      await syncBackport(linearKey, group, ctx);
    } catch (err) {
      counts.failed += 1;
      console.error(`error  ${backportTitleFor(group.branch, group.pkg)}: ${err.message}`);
      for (const { alert } of group.holds)
        ctx.held.set(alert.number, "its backport failed; retried next run");
    }
  }
  for (const alert of resolvedAlerts) {
    if (!tickets.has(alert.number)) continue; // the lookup failed and was counted
    try {
      const outcome = await closeResolvedTicket(linearKey, alert, tickets.get(alert.number), ctx);
      if (outcome) counts[outcome] += 1;
    } catch (err) {
      counts.failed += 1;
      console.error(`error  [Dependabot #${alert.number}]: ${err.message}`);
    }
  }
}

async function main() {
  const repo = requireEnv("GITHUB_REPOSITORY");
  const ghToken = requireEnv("DEPENDABOT_ALERTS_TOKEN");
  const linearKey = requireEnv("LINEAR_API_KEY", "LINEAR_ACCESS_KEY");

  console.log(`Fetching Dependabot alerts for ${repo}${DRY_RUN ? " (dry run)" : ""}…`);
  const alerts = await fetchAllAlerts(repo, ghToken);
  const openAlerts = alerts.filter((a) => a.state === "open");
  const resolvedAlerts = alerts.filter((a) => a.state !== "open");
  console.log(`Found ${openAlerts.length} open and ${resolvedAlerts.length} resolved alert(s).`);

  const counts = {
    created: 0,
    reopened: 0,
    skipped: 0,
    closed: 0,
    held: 0,
    backportsOpened: 0,
    backportsClosed: 0,
    failed: 0,
  };

  for (const alert of openAlerts) {
    const issue = buildIssue(alert);
    try {
      counts[await syncOpenAlert(linearKey, issue)] += 1;
    } catch (err) {
      counts.failed += 1;
      console.error(`error  ${issue.titlePrefix}: ${err.message}`);
    }
  }

  await reconcileResolved(
    linearKey,
    resolvedAlerts,
    () => loadReleaseLine(repo, process.env.GITHUB_TOKEN),
    counts
  );

  const { created, reopened, skipped, closed, held, backportsOpened, backportsClosed, failed } = counts;
  console.log(
    `Done. created=${created} reopened=${reopened} skipped=${skipped} closed=${closed} held=${held} backports opened=${backportsOpened} closed=${backportsClosed} failed=${failed}${DRY_RUN ? " (dry run)" : ""}`
  );
  if (failed > 0) process.exit(1);
}

export {
  releaseBranchFor,
  isInVulnerableRange,
  lockfileVersions,
  releaseLineHold,
  releaseLineGroups,
  backportLabelFor,
  backportTitleFor,
  backportDescription,
  loadReleaseLine,
} from "./release-line-gate.mjs";

// Shared by the container scanner; importing this module must never start a sync.
export {
  linearRequest,
  createIssue,
  setIssueState,
  resolveDoneStateId,
  LINEAR_TEAM_ID,
  LINEAR_TRIAGE_STATE_ID,
  LINEAR_TODO_STATE_ID,
  reconcileResolved,
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
