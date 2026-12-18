// Shared fixtures for the Dependabot-to-Linear sync tests: alerts, a lockfile, and an in-memory Linear.
import { vi } from "vitest";
import { reconcileResolved } from "./dependabot-to-linear.mjs";

const lockfile = `lockfileVersion: '9.0'

overrides:
  cross-spawn@7: 7.1.2
  dompurify: 3.5.0

packages:

  '@scope/pkg@1.2.3':
    resolution: {integrity: sha512-a}

  cross-spawn@7.0.6:
    resolution: {integrity: sha512-b}

  cross-spawn-extra@7.0.1:
    resolution: {integrity: sha512-c}

  dompurify@3.5.0:
    resolution: {integrity: sha512-d}

snapshots:

  '@scope/pkg@1.2.3(react@19.0.0)':
    dependencies:
      cross-spawn: 7.0.6

  cross-spawn@7.0.6:
    dependencies:
      which: 2.0.2
`;

const alert = (overrides: Record<string, unknown> = {}) => ({
  number: 1005,
  state: "fixed",
  dependency: {
    scope: "runtime",
    manifest_path: "pnpm-lock.yaml",
    package: { name: "cross-spawn", ecosystem: "npm" },
  },
  security_vulnerability: {
    severity: "critical",
    vulnerable_version_range: ">= 7.0.0, < 7.1.0",
    first_patched_version: { identifier: "7.1.0" },
  },
  ...overrides,
});

const releaseLine = {
  branch: "release/6.2",
  tag: "6.2.7",
  lockfile,
  older: [] as { branch: string; lockfile: string }[],
  olderUnread: [] as string[],
};
const withOlder = (...lines: [string, string][]) => ({
  ...releaseLine,
  older: lines.map(([branch, version]) => ({ branch, lockfile: lockfile.replaceAll("7.0.6", version) })),
});
const cleanLine = { ...releaseLine, lockfile: lockfile.replaceAll("7.0.6", "7.1.2") };

const OPEN = { id: "s", name: "In Review", type: "started" };
const DONE = { id: "d", name: "Done", type: "completed" };
const CANCELED = { id: "c", name: "Canceled", type: "canceled" };

type Ticket = {
  id: string;
  identifier: string;
  url: string;
  title: string;
  priority?: number;
  state: typeof OPEN;
  labels?: { nodes: { name: string }[] };
};
type Backport = {
  id: string;
  identifier: string;
  title: string;
  description: string;
  state: typeof OPEN;
  parent: { id: string } | null;
  trashed?: boolean;
  archivedAt?: string | null;
};

const ticket = (number: number, state = OPEN): Ticket => ({
  id: `issue-${number}`,
  identifier: `ENG-${number}`,
  url: `https://linear.app/formbricks/issue/ENG-${number}`,
  title: `[Dependabot #${number}] cross-spawn — ReDoS`,
  priority: 0,
  state,
  labels: { nodes: [] },
});
const hazelTitle = (number: number) => `Backport to release/6.2: [Dependabot #${number}] cross-spawn — ReDoS`;
const backport = (overrides: Partial<Backport> = {}): Backport => ({
  id: "backport-id",
  identifier: "ENG-2000",
  title: "Backport to release/6.2: cross-spawn",
  description: "- **Package:** `cross-spawn`\n- **Dependabot alerts:** #1005",
  state: { id: "t", name: "Todo", type: "unstarted" },
  parent: { id: "issue-1005" },
  ...overrides,
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Stub = {
  tickets?: Record<number, Ticket | null | "fail">;
  backports?: Backport[][];
  labels?: unknown[];
  missingLabels?: string[];
  failCreate?: boolean;
  failBackports?: boolean;
};

type Mutation = { name: string; variables: Record<string, unknown> };
type Vars = Record<string, string | undefined>;

const ticketIndexPage = (tickets: NonNullable<Stub["tickets"]>, query: string, variables: Vars) => {
  if (variables.stem !== "[Dependabot #") throw new Error(`unexpected stem ${variables.stem}`);
  // The parent's priority and link reach the backport: a query that stops selecting them must fail here.
  for (const field of ["title", "url", "priority", "state"]) {
    if (!query.includes(` ${field} `)) throw new Error(`ticket index does not select ${field}`);
  }
  // `Needs Human` on a ticket decides the backport's label: unread labels must fail, not read as none.
  // A nested connection without `first` costs 50x in Linear's complexity score: 250 tickets would pass the cap.
  if (!query.includes('labels(filter: { name: { eq: "Needs Human" } }, first: 1) { nodes { name } }'))
    throw new Error("ticket index does not read Needs Human with a bounded label page");
  const found = Object.values(tickets);
  if (found.includes("fail")) return json({ errors: [{ message: "index boom" }] });
  const nodes = found.filter(Boolean);
  return json({ data: { issues: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } });
};

const backportPage = (backports: Backport[][], failBackports: boolean, query: string, variables: Vars) => {
  if (!query.includes("includeArchived: true")) throw new Error("backport read skips archived tickets");
  // An archived open backport is ignored: a query that stops selecting archivedAt would read it as open.
  if (!query.includes(" archivedAt ")) throw new Error("backport read does not select archivedAt");
  if (failBackports) return json({ errors: [{ message: "backports boom" }] });
  const page = variables.after ? Number(variables.after) : 0;
  const hasNextPage = page + 1 < backports.length;
  const pageInfo = { hasNextPage, endCursor: hasNextPage ? String(page + 1) : null };
  return json({ data: { issues: { nodes: backports[page], pageInfo } } });
};

const mutationResult = (name: string, failCreate: boolean) => {
  if (name !== "CreateIssue") {
    return json({
      data: { issueUpdate: { success: true, issue: { identifier: "ENG-1", url: "https://linear.app/x" } } },
    });
  }
  if (failCreate) return json({ errors: [{ message: "create boom" }] });
  const issue = { id: "new-id", identifier: "ENG-3000", url: "https://linear.app/b" };
  return json({ data: { issueCreate: { success: true, issue } } });
};

// Routes Linear GraphQL calls by operation name and records the mutations. `backports` is a list of pages.
const stubLinear = ({
  tickets = {},
  backports = [[]],
  labels = [{ id: "label-id", team: null }],
  missingLabels = [],
  failCreate = false,
  failBackports = false,
}: Stub) => {
  const mutations: Mutation[] = [];
  const doneStates = { team: { states: { nodes: [{ id: "done-id", name: "Done", type: "completed" }] } } };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const { query, variables } = JSON.parse(init.body as string);
      if (query.includes("query TicketIndex")) return ticketIndexPage(tickets, query, variables);
      if (query.includes("query BackportTickets"))
        return backportPage(backports, failBackports, query, variables);
      if (query.includes("query Label")) {
        const found = missingLabels.includes(variables.name ?? "") ? [] : labels;
        const nodes = found.map((label) => ({
          ...(label as object),
          id: `${(label as { id: string }).id}:${variables.name}`,
        }));
        return json({ data: { issueLabels: { nodes } } });
      }
      if (query.includes("query TeamStates")) return json({ data: doneStates });
      const name = /mutation (\w+)/.exec(query)?.[1] ?? "unknown";
      mutations.push({ name, variables });
      return mutationResult(name, failCreate);
    })
  );
  return mutations;
};

const newCounts = () => ({ closed: 0, held: 0, backportsOpened: 0, backportsClosed: 0, failed: 0 });

const reconcile = async (
  alerts: unknown[],
  line: typeof releaseLine | null = releaseLine,
  { dryRun = false } = {}
) => {
  const counts = newCounts();
  await reconcileResolved("key", alerts, async () => line, counts, { dryRun });
  return counts;
};

const created = (mutations: { name: string; variables: Record<string, unknown> }[]) =>
  mutations.filter((m) => m.name === "CreateIssue").map((m) => m.variables.input as Record<string, unknown>);
const closedIds = (mutations: { name: string; variables: Record<string, unknown> }[]) =>
  mutations.filter((m) => m.name === "SetIssueState").map((m) => m.variables.id);

export {
  lockfile,
  alert,
  releaseLine,
  withOlder,
  cleanLine,
  OPEN,
  DONE,
  CANCELED,
  ticket,
  hazelTitle,
  backport,
  json,
  stubLinear,
  newCounts,
  reconcile,
  created,
  closedIds,
};
export type { Ticket, Backport, Stub };
