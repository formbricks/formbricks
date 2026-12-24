import { afterEach, beforeEach, expect, vi } from "vitest";
import { replaceDashboardRow } from "../replace-service";

/**
 * The whole-dashboard write's decisions inside its transaction: the version check, which pages and
 * widgets it keeps, creates and removes, the per-page rules (a chart once per page, no overlaps), block
 * content, the page team-limit gate, and that a refused write writes nothing. The transaction client is a
 * stub; the real-database behaviour lives in `replace-operations.integration.test.ts`.
 */

vi.mock("server-only", () => ({}));

const { mockTransaction } = vi.hoisted(() => ({ mockTransaction: vi.fn() }));

vi.mock("@formbricks/database", () => ({ prisma: { $transaction: mockTransaction } }));

export const DASHBOARD_ID = "cldb000000000000000000001";
export const WORKSPACE_ID = "clws000000000000000000001";
export const PAGE_1 = "clpg000000000000000000001";
export const PAGE_2 = "clpg000000000000000000002";
export const LOCKED_AT = new Date("2026-06-01T12:00:00.000Z");

export const widgetA = {
  id: "clwg_a",
  pageId: PAGE_1,
  kind: "chart" as const,
  chartId: "clch_a",
  layout: { x: 0, y: 0, w: 4, h: 4 },
  order: 0,
};
export const widgetB = {
  id: "clwg_b",
  pageId: PAGE_1,
  kind: "chart" as const,
  chartId: "clch_b",
  layout: { x: 4, y: 0, w: 4, h: 4 },
  order: 1,
};
export const textOnPage2 = {
  id: "clwg_t",
  pageId: PAGE_2,
  kind: "text" as const,
  chartId: null,
  layout: { x: 0, y: 0, w: 9, h: 2 },
  order: 2,
};

export const stored = {
  name: "Board",
  updatedAt: LOCKED_AT,
  filters: [],
  pages: [
    {
      id: PAGE_1,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      name: "Overview",
      order: 0,
      teamLimited: false,
      teamLimits: [] as { teamId: string }[],
    },
    {
      id: PAGE_2,
      createdAt: new Date("2026-01-02T00:00:00.000Z"),
      name: "Details",
      order: 1,
      teamLimited: true,
      teamLimits: [{ teamId: "clteam_a" }],
    },
  ],
  widgets: [widgetA, widgetB, textOnPage2],
};

export const makeTx = ({
  locked = LOCKED_AT,
  found = stored,
  charts = [],
  teams = [],
}: {
  locked?: Date | null;
  found?: typeof stored | null;
  charts?: { id: string }[];
  teams?: { id: string }[];
} = {}) => {
  let created = 0;
  return {
    $queryRaw: vi.fn(() => Promise.resolve(locked ? [{ updatedAt: locked }] : [])),
    $executeRaw: vi.fn().mockResolvedValue(1),
    dashboard: {
      findUnique: vi.fn().mockResolvedValue(found),
      update: vi.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: DASHBOARD_ID, ...data })
      ),
    },
    dashboardPage: {
      create: vi.fn(() => Promise.resolve({ id: `clpg_new_${(created += 1).toString()}` })),
      update: vi.fn(() => Promise.resolve({ id: "x" })),
      deleteMany: vi.fn(() => Promise.resolve({ count: 1 })),
    },
    dashboardPageTeam: {
      deleteMany: vi.fn(() => Promise.resolve({ count: 1 })),
      createMany: vi.fn(() => Promise.resolve({ count: 1 })),
    },
    dashboardWidget: {
      deleteMany: vi.fn(() => Promise.resolve({ count: 1 })),
      update: vi.fn(() => Promise.resolve({ id: "x" })),
      createMany: vi.fn(() => Promise.resolve({ count: 1 })),
    },
    chart: { findMany: vi.fn().mockResolvedValue(charts) },
    team: { findMany: vi.fn().mockResolvedValue(teams) },
  };
};

type TTx = ReturnType<typeof makeTx>;

export const stub = (tx: TTx) => {
  mockTransaction.mockImplementation((callback: (client: TTx) => unknown) => Promise.try(callback, tx));
  return tx;
};

export const expectNothingWritten = (tx: TTx) => {
  expect(tx.dashboard.update).not.toHaveBeenCalled();
  expect(tx.dashboardPage.create).not.toHaveBeenCalled();
  expect(tx.dashboardPage.update).not.toHaveBeenCalled();
  expect(tx.dashboardPage.deleteMany).not.toHaveBeenCalled();
  expect(tx.dashboardWidget.deleteMany).not.toHaveBeenCalled();
  expect(tx.dashboardWidget.createMany).not.toHaveBeenCalled();
  expect(tx.dashboardWidget.update).not.toHaveBeenCalled();
  expect(tx.dashboardPageTeam.deleteMany).not.toHaveBeenCalled();
  expect(tx.dashboardPageTeam.createMany).not.toHaveBeenCalled();
  expect(tx.$executeRaw).not.toHaveBeenCalled();
};

/**
 * What a save wrote in its one UPDATE of existing widgets: ids, pages, layouts, orders and contents (null
 * where the content is kept), in order.
 */
export const placesWritten = (tx: TTx) => {
  expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  const [strings, ids, pageIds, layouts, orders, setContent, contents, dashboardId] = tx.$executeRaw.mock
    .calls[0] as unknown as [
    TemplateStringsArray,
    string[],
    string[],
    string[],
    (number | null)[],
    boolean[],
    (string | null)[],
    string,
  ];
  expect(strings.join("?")).toContain('w."dashboardId" = ?');
  return {
    ids,
    pageIds,
    layouts: layouts.map((layout) => JSON.parse(layout) as unknown),
    orders,
    contents: contents.map((content, index) =>
      setContent[index] ? (content === null ? null : (JSON.parse(content) as unknown)) : "kept"
    ),
    dashboardId,
  };
};

export const replace = (input: Partial<Parameters<typeof replaceDashboardRow>[0]> = {}) =>
  replaceDashboardRow({
    dashboardId: DASHBOARD_ID,
    workspaceId: WORKSPACE_ID,
    expectedUpdatedAt: LOCKED_AT,
    ...input,
  });

export const keepAll = [
  { widgetId: widgetA.id, layout: widgetA.layout },
  { widgetId: widgetB.id, layout: widgetB.layout },
  { widgetId: textOnPage2.id, layout: textOnPage2.layout },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: LOCKED_AT, toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});
