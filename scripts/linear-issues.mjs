// Linear GraphQL helpers for the Dependabot-to-Linear sync: issue lookup, pagination, workflow states,
// issue creation and label lookup. Shared with the container scanner through dependabot-to-linear.mjs.
import { FETCH_TIMEOUT_MS, isClosedState } from "./release-line-gate.mjs";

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

// When several tickets carry one alert's prefix, the sync acts on an open one before a closed one, and on
// the newest within each: a closed duplicate must not hide the ticket people are working on.
const isBetterMatch = (candidate, current) => {
  const closed = isClosedState(candidate.state);
  if (closed !== isClosedState(current.state)) return !closed;
  return (candidate.createdAt ?? "") > (current.createdAt ?? "");
};

async function loadTicketIndex(apiKey, stem) {
  const index = new Map();
  let after = null;
  do {
    const data = await linearRequest(
      apiKey,
      `query TicketIndex($teamId: ID!, $stem: String!, $after: String) {
        issues(filter: { team: { id: { eq: $teamId } }, title: { startsWith: $stem } }, first: 250, after: $after) {
          nodes { id identifier url title createdAt state { id name type } }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { teamId: LINEAR_TEAM_ID, stem, after }
    );
    for (const { title, ...issue } of data.issues.nodes) {
      const key = TICKET_PREFIX.exec(title)?.[0];
      if (key && (!index.has(key) || isBetterMatch(issue, index.get(key)))) index.set(key, issue);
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

export {
  LINEAR_TEAM_ID,
  LINEAR_TRIAGE_STATE_ID,
  LINEAR_TODO_STATE_ID,
  PRIORITY_BY_SEVERITY,
  linearRequest,
  findIssue,
  loadChildren,
  loadTicketIndex,
  resolveDoneStateId,
  setIssueState,
  createIssue,
  findLabelId,
};
