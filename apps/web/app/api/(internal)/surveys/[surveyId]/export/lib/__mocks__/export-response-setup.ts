import { beforeEach, vi } from "vitest";
import { sampleSurvey } from "@/lib/analysis-export/__fixtures__/sample-export";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

const mocks = vi.hoisted(() => ({
  count: vi.fn(),
  attributeKeys: vi.fn(),
  openStandardExport: vi.fn(),
  openAnalysisExport: vi.fn(),
  cap: { value: undefined as number | undefined },
}));

vi.mock("../export-limits", () => ({
  get EXCEL_EXPORT_MAX_CELLS() {
    return mocks.cap.value;
  },
}));

vi.mock("@formbricks/database", () => ({
  prisma: { response: { count: mocks.count }, contactAttributeKey: { findMany: mocks.attributeKeys } },
}));
vi.mock("@/lib/response/standard-export", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/response/standard-export")>()),
  openStandardExport: mocks.openStandardExport,
}));
vi.mock("@/lib/response/where-clause", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/response/where-clause")>()),
  buildWhereClause: () => ({ finished: true }),
}));
vi.mock("@/lib/analysis-export", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analysis-export")>()),
  openAnalysisExport: mocks.openAnalysisExport,
}));
export const withId = { ...sampleSurvey, id: "survey1" };

export const analysisPlan = (display: "codes" | "both", output: "csv" | "xlsx") =>
  ({
    kind: "analysis",
    format: output === "xlsx" ? "xlsx" : "csv",
    display,
    output,
    include: { datamap: false, unmappedValues: false, spssSyntax: false },
  }) as const;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.attributeKeys.mockResolvedValue([]);
  mocks.cap.value = undefined;
});

export { mocks };
