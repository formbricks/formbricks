// Linear GraphQL helpers for the Dependabot-to-Linear sync: ticket index, backport sub-ticket index,
// workflow states, issue creation and label lookup. Shared with the container scanner through
// dependabot-to-linear.mjs.
import { BACKPORT_TITLE_STEM, FETCH_TIMEOUT_MS, isClosedState } from "./release-line-gate.mjs";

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

// A read Linear refuses for a moment is retried: a 429 (rate limit), a 5xx, or a network error. Linear
// sends `Retry-After` in seconds on a 429; a longer wait than the last delay below fails the read instead,
// as does a timeout (a hung API will not answer in seconds, and the job has 10 minutes). A mutation is
// never retried: a create that reached Linear before the error would be made twice.
const RETRY_DELAYS_MS = [1000, 3000];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class TransientLinearError extends Error {
  constructor(message, retryAfterMs) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }
}

async function linearAttempt(apiKey, query, variables) {
  let res;
  try {
    res = await fetch(LINEAR_API_URL, {
      method: "POST",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        Authorization: apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
    });
  } catch (err) {
    if (err.name === "TimeoutError") throw err;
    throw new TransientLinearError(`Linear API unreachable: ${err.message}`);
  }
  const json = await res.json().catch((err) => {
    if (err.name === "TimeoutError") throw err;
    return null;
  });
  const rateLimited = json?.errors?.some((e) => e.extensions?.code === "RATELIMITED");
  if (res.status === 429 || res.status >= 500 || rateLimited) {
    const seconds = Number(res.headers.get("retry-after"));
    const message = `Linear API ${res.status}: ${JSON.stringify(json?.errors ?? json).slice(0, 500)}`;
    throw new TransientLinearError(message, Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null);
  }
  if (!res.ok || !json || json.errors) {
    throw new Error(`Linear API error: ${JSON.stringify(json?.errors ?? json).slice(0, 500)}`);
  }
  return json.data;
}

// An attempt that took longer than this before failing is not retried: three slow failures per read
// across ten repositories would spend the job's 10 minutes.
const SLOW_ATTEMPT_MS = 5000;

async function linearRequest(apiKey, query, variables) {
  const delays = query.trimStart().startsWith("query") ? RETRY_DELAYS_MS : [];
  for (let attempt = 0; ; attempt += 1) {
    const started = Date.now();
    try {
      return await linearAttempt(apiKey, query, variables);
    } catch (err) {
      const wait = err.retryAfterMs ?? delays[attempt];
      const quick = Date.now() - started < SLOW_ATTEMPT_MS;
      const retryable = err instanceof TransientLinearError && attempt < delays.length && quick;
      if (!retryable || wait > RETRY_DELAYS_MS.at(-1)) throw err;
      console.log(`retry  ${err.message}; again in ${wait} ms`);
      await sleep(wait);
    }
  }
}

// Every ticket of one repository's alerts, keyed by its title prefix, read in a few pages instead of one
// query per alert: ~1,600 alerts across the repositories would take most of the job's time budget one by
// one. `stem` is `[Dependabot #` or `[Dependabot ee#`; the key is the full `[Dependabot ee#12]`, so `#1`
// never matches `#10`. Archived tickets are left out: one is never reopened, closed or given a backport.
const TICKET_PREFIX = /^\[Dependabot [^\]#]*#\d+\]/;

// A cursor that never advances must not spin until the job times out: 100 pages of 250 is 25,000 tickets.
const MAX_PAGES = 100;
const nextCursor = (pageInfo, page, what) => {
  if (!pageInfo.hasNextPage) return null;
  if (page + 1 >= MAX_PAGES) throw new Error(`${what}: more than ${MAX_PAGES} pages, stopping`);
  return pageInfo.endCursor;
};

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
  let page = 0;
  do {
    const data = await linearRequest(
      apiKey,
      `query TicketIndex($teamId: ID!, $stem: String!, $after: String) {
        issues(filter: { team: { id: { eq: $teamId } }, title: { startsWith: $stem } }, first: 250, after: $after) {
          nodes { id identifier url title priority createdAt state { id name type } labels(filter: { name: { eq: "Needs Human" } }, first: 1) { nodes { name } } }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { teamId: LINEAR_TEAM_ID, stem, after }
    );
    for (const issue of data.issues.nodes) {
      const key = TICKET_PREFIX.exec(issue.title)?.[0];
      if (key && (!index.has(key) || isBetterMatch(issue, index.get(key)))) index.set(key, issue);
    }
    after = nextCursor(data.issues.pageInfo, page++, "ticket index");
  } while (after);
  return index;
}

// Every `Backport to …` ticket of the team, open, closed or archived, with its parent and its
// description (which names the alerts it covers): one paginated read per run, so the gate can find a
// package's backport whatever state its Dependabot ticket is in. A few pages at most; `first: 250` with
// these fields stays well under Linear's 10,000-point complexity cap. Past MAX_PAGES the read fails, and
// with it the reconcile pass, rather than deciding on a partial list.
// An open backport someone archived is left out, with a warning: it no longer holds its Dependabot
// ticket, and it is no decision either, so a line that is still vulnerable gets a new backport. Only a
// cancel records "leave the line as it is"; an archive may come from Linear itself.
const isArchivedOpen = (ticket) => Boolean(ticket.archivedAt) && !isClosedState(ticket.state);
// Every repository reads the backports again; one warning per ticket per run is enough (GitHub shows ten
// warning annotations per step, and repeats would push out the others).
const warnedArchived = new Set();

// A GitHub Actions warning annotation. Text from Linear (identifiers, state names) is escaped as the
// workflow-command format asks, so a newline in it cannot start a command of its own.
const annotate = (message) =>
  console.log(
    `::warning::${String(message).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}`
  );

async function loadBackportTickets(apiKey) {
  const tickets = [];
  let after = null;
  let page = 0;
  do {
    const data = await linearRequest(
      apiKey,
      `query BackportTickets($teamId: ID!, $stem: String!, $after: String) {
        issues(filter: { team: { id: { eq: $teamId } }, title: { startsWith: $stem } }, first: 250, after: $after, includeArchived: true) {
          nodes { id identifier url title description trashed archivedAt state { id name type } parent { id } }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { teamId: LINEAR_TEAM_ID, stem: BACKPORT_TITLE_STEM, after }
    );
    // `includeArchived` also returns deleted tickets; a deleted backport decides nothing.
    for (const ticket of data.issues.nodes.filter((node) => !node.trashed)) {
      if (!isArchivedOpen(ticket)) tickets.push(ticket);
      else if (!warnedArchived.has(ticket.id)) {
        warnedArchived.add(ticket.id);
        annotate(`${ticket.identifier} is archived while ${ticket.state.name}; ignored`);
      }
    }
    after = nextCursor(data.issues.pageInfo, page++, "backport tickets");
  } while (after);
  return tickets;
}

// Resolve the team's target "done" state dynamically rather than hardcoding an ID: the first
// `completed`-type state, preferring one named "Done". There is no fallback to a canceled state: the gate
// reads a canceled backport as a person's decision to leave the line as it is, so the sync must never
// write one itself.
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
  const done = completed.find((s) => s.name.toLowerCase() === "done") ?? completed[0];
  if (!done) throw new Error("No completed workflow state found for the Engineering team");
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
  annotate,
  linearRequest,
  loadTicketIndex,
  loadBackportTickets,
  resolveDoneStateId,
  setIssueState,
  createIssue,
  findLabelId,
  findLabelIds,
};
