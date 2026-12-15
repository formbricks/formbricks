#!/usr/bin/env node
// Syncs GitHub Dependabot alerts into Linear issues, in BOTH directions.
// Runs daily in CI (.github/workflows/dependabot-to-linear.yml).
//
// Create pass: for each OPEN alert, one Engineering issue in Triage (if not
// already present), with the `vulnerability` label and a priority from severity.
// Reconcile pass: for each RESOLVED alert, close the matching issue (unless
// already completed/canceled).
//
// Release-line gate: a fixed critical/high runtime npm alert whose deployed
// release branch still resolves a vulnerable version gets one backport
// sub-ticket (`Backport to release/X.Y: <package>`, Todo, `backport-X.Y`).
// The parent stays open while the branch is vulnerable. See release-line-gate.mjs.
//
// Both passes are idempotent: issues are matched by a stable
// `[Dependabot #<number>]` title prefix, so re-running never creates duplicates
// and never re-closes an already-closed ticket.
//
// Env:
//   GITHUB_REPOSITORY      "owner/repo" (provided automatically in Actions)
//   DEPENDABOT_ALERTS_TOKEN  token with "Dependabot alerts: read" (the default
//                            GITHUB_TOKEN cannot read this API)
//   GITHUB_TOKEN           optional; reads the latest release and its branch's
//                            lockfile for the release-line gate. Without it the
//                            gate is off and every fixed alert closes as before.
//   LINEAR_API_KEY | LINEAR_ACCESS_KEY  Linear personal API key with BOTH
//                            `read` (to dedupe against existing issues) and
//                            `write` / `issues:create` (to create new ones).
//                            Generated at Settings → API → Personal API keys.
// Flags:
//   --dry-run  log what would be created without writing to Linear
import { pathToFileURL } from "node:url";
import {
  FETCH_TIMEOUT_MS,
  backportChildFor,
  backportDescription,
  backportLabelFor,
  backportTitleFor,
  gatedAlert,
  isClosedState,
  loadReleaseLine,
  releaseLineHold,
} from "./release-line-gate.mjs";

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
async function createBackportTicket(linearKey, existing, alert, hold, titlePrefix) {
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
    description: backportDescription(alert, hold, existing),
    priority: PRIORITY_BY_SEVERITY[severity] ?? 3,
    stateId: LINEAR_TODO_STATE_ID,
    labelIds: labelId ? [labelId] : [],
    parentId: existing.id,
  });
  console.log(`backport ${result.identifier} ${result.url} (${where})`);
}

// Holds a ticket open for the release line: create its backport sub-ticket when missing. An existing one
// is left alone, open or closed: a ticket a person closed is never reopened, and one backport is enough.
async function holdForBackport(linearKey, existing, alert, hold, titlePrefix) {
  const child = backportChildFor(await loadChildren(linearKey, existing.id), hold.branch);
  const where = `${hold.pkg} ${hold.versions.join(", ")} on ${hold.branch}`;
  if (!child) {
    await createBackportTicket(linearKey, existing, alert, hold, titlePrefix);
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

/**
 * Reconcile pass for one resolved alert: close the matching open Linear issue, so a fixed/dismissed
 * alert doesn't leave a stale ticket behind. Issues already completed/canceled are skipped (no churn
 * on re-runs). A fixed alert the release-line gate still finds on the latest release's branch is held
 * open with its backport sub-ticket instead; a ticket someone already closed is never reopened by the
 * gate. When the branch is clean, an open backport sub-ticket is closed first, then the parent. Returns
 * "closed", "held", or null when there was nothing to do.
 */
async function closeResolvedAlert(linearKey, alert, titlePrefix, doneState, releaseLine) {
  const existing = await findIssue(linearKey, titlePrefix);
  if (!existing) return null; // never synced, nothing to close
  if (isClosedState(existing.state)) return null;
  const hold = releaseLineHold(alert, releaseLine);
  if (hold) {
    await holdForBackport(linearKey, existing, alert, hold, titlePrefix);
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
async function reconcileResolved(linearKey, resolvedAlerts, loadLine, counts) {
  let releaseLine;
  try {
    releaseLine = await loadLine();
  } catch (err) {
    counts.failed += 1;
    console.error(`error  release-line gate: ${err.message}; skipping the reconcile pass`);
    return;
  }
  const doneState = { id: null };
  for (const alert of resolvedAlerts) {
    const titlePrefix = `[Dependabot #${alert.number}]`;
    try {
      const outcome = await closeResolvedAlert(linearKey, alert, titlePrefix, doneState, releaseLine);
      if (outcome) counts[outcome] += 1;
    } catch (err) {
      counts.failed += 1;
      console.error(`error  ${titlePrefix}: ${err.message}`);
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

  const counts = { created: 0, reopened: 0, skipped: 0, closed: 0, held: 0, failed: 0 };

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

  const { created, reopened, skipped, closed, held, failed } = counts;
  console.log(
    `Done. created=${created} reopened=${reopened} skipped=${skipped} closed=${closed} held=${held} failed=${failed}${DRY_RUN ? " (dry run)" : ""}`
  );
  if (failed > 0) process.exit(1);
}

export {
  releaseBranchFor,
  isInVulnerableRange,
  lockfileVersions,
  releaseLineHold,
  backportLabelFor,
  backportTitleFor,
  backportDescription,
  backportChildFor,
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
  closeResolvedAlert,
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
