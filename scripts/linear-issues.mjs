// Linear GraphQL helpers for the Dependabot-to-Linear sync: issue lookup, backport sub-ticket index,
// workflow states, issue creation and label lookup. Shared with the container scanner through
// dependabot-to-linear.mjs.
import { BACKPORT_TITLE_STEM, FETCH_TIMEOUT_MS } from "./release-line-gate.mjs";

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
// closing. Archived issues are left out: one is never reopened, closed or given a backport.
async function findIssue(apiKey, titlePrefix) {
  const data = await linearRequest(
    apiKey,
    `query ExistingIssue($teamId: ID!, $prefix: String!) {
      issues(filter: { team: { id: { eq: $teamId } }, title: { startsWith: $prefix } }, first: 1) {
        nodes { id identifier url title priority state { id name type } labels { nodes { name } } }
      }
    }`,
    { teamId: LINEAR_TEAM_ID, prefix: titlePrefix }
  );
  return data.issues.nodes[0] ?? null;
}

// Every `Backport to release/…` ticket of the team, open, closed or archived, with its parent and its
// description (which names the alerts it covers): one paginated read per run, so the gate can find a
// package's backport whatever state its Dependabot ticket is in. A few pages at most; `first: 250` with
// these fields stays well under Linear's 10,000-point complexity cap. Past MAX_BACKPORT_PAGES the read
// fails, and with it the reconcile pass, rather than deciding on a partial list.
const MAX_BACKPORT_PAGES = 20;

async function loadBackportTickets(apiKey) {
  const tickets = [];
  let after = null;
  let pages = 0;
  do {
    if (++pages > MAX_BACKPORT_PAGES)
      throw new Error(`more than ${MAX_BACKPORT_PAGES} pages of backport tickets`);
    const data = await linearRequest(
      apiKey,
      `query BackportTickets($teamId: ID!, $stem: String!, $after: String) {
        issues(filter: { team: { id: { eq: $teamId } }, title: { startsWith: $stem } }, first: 250, after: $after, includeArchived: true) {
          nodes { id identifier url title description trashed state { id name type } parent { id } }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { teamId: LINEAR_TEAM_ID, stem: BACKPORT_TITLE_STEM, after }
    );
    // `includeArchived` also returns deleted tickets; a deleted backport decides nothing.
    tickets.push(...data.issues.nodes.filter((ticket) => !ticket.trashed));
    after = data.issues.pageInfo.hasNextPage ? data.issues.pageInfo.endCursor : null;
  } while (after);
  return tickets;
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
        issue { id identifier url }
      }
    }`,
    { input }
  );
  if (!data.issueCreate.success) {
    throw new Error(`Linear issueCreate returned success=false for: ${title}`);
  }
  return data.issueCreate.issue;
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

// Several labels by name, each looked up once per run through `cache`. Returns the ids found and the
// names Linear has no usable label for.
async function findLabelIds(apiKey, names, cache = new Map()) {
  const ids = [];
  const missing = [];
  for (const name of names) {
    if (!cache.has(name)) cache.set(name, await findLabelId(apiKey, name));
    if (cache.get(name)) ids.push(cache.get(name));
    else missing.push(name);
  }
  return { ids, missing };
}

export {
  LINEAR_TEAM_ID,
  LINEAR_TRIAGE_STATE_ID,
  LINEAR_TODO_STATE_ID,
  PRIORITY_BY_SEVERITY,
  linearRequest,
  findIssue,
  loadBackportTickets,
  resolveDoneStateId,
  setIssueState,
  createIssue,
  findLabelId,
  findLabelIds,
};
