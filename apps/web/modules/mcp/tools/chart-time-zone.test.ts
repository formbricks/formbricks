import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { getMcpChartReportingTimeZone } from "./chart-time-zone";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({
  prisma: {
    workspace: { findUnique: vi.fn() },
    chart: { findUnique: vi.fn() },
    dashboard: { findUnique: vi.fn() },
  },
}));

const organizationTimeZone = { organization: { select: { displayTimeZone: true } } };
const inTokyo = { organization: { displayTimeZone: "Asia/Tokyo" } };

describe("getMcpChartReportingTimeZone", () => {
  beforeEach(() => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue(inTokyo as never);
    vi.mocked(prisma.chart.findUnique).mockResolvedValue({ workspace: inTokyo } as never);
    vi.mocked(prisma.dashboard.findUnique).mockResolvedValue({ workspace: inTokyo } as never);
  });

  test("reads a workspace's organization zone in one query", async () => {
    expect(await getMcpChartReportingTimeZone({ workspaceId: "ws_1" })).toBe("Asia/Tokyo");
    expect(prisma.workspace.findUnique).toHaveBeenCalledExactlyOnceWith({
      where: { id: "ws_1" },
      select: organizationTimeZone,
    });
  });

  test("reads a chart's organization zone through its workspace", async () => {
    expect(await getMcpChartReportingTimeZone({ chartId: "chart_1" })).toBe("Asia/Tokyo");
    expect(prisma.chart.findUnique).toHaveBeenCalledExactlyOnceWith({
      where: { id: "chart_1" },
      select: { workspace: { select: organizationTimeZone } },
    });
  });

  test("reads a dashboard's organization zone through its workspace", async () => {
    expect(await getMcpChartReportingTimeZone({ dashboardId: "dash_1" })).toBe("Asia/Tokyo");
    expect(prisma.dashboard.findUnique).toHaveBeenCalledExactlyOnceWith({
      where: { id: "dash_1" },
      select: { workspace: { select: organizationTimeZone } },
    });
  });

  // The v3 operation answers the 404 or the refusal; the zone only has to be a valid one meanwhile.
  test.each([
    ["a missing chart", () => vi.mocked(prisma.chart.findUnique).mockResolvedValue(null)],
    [
      "an organization with no zone set",
      () =>
        vi
          .mocked(prisma.chart.findUnique)
          .mockResolvedValue({ workspace: { organization: { displayTimeZone: null } } } as never),
    ],
    [
      "an unsupported zone",
      () =>
        vi
          .mocked(prisma.chart.findUnique)
          .mockResolvedValue({ workspace: { organization: { displayTimeZone: "Mars/Olympus" } } } as never),
    ],
  ])("reads UTC for %s", async (_label, arrange) => {
    arrange();
    expect(await getMcpChartReportingTimeZone({ chartId: "chart_1" })).toBe("UTC");
  });
});
