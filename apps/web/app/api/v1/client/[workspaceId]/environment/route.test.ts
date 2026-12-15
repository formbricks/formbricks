import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GET } from "./route";

/**
 * `withV1ApiWrapper` is reduced to its handler: the logging, rate limiting and error mapping it adds are
 * orthogonal to the response body proved here.
 */
const mocks = vi.hoisted(() => ({
  getWorkspaceState: vi.fn(),
  resolveClientApiIds: vi.fn(),
  loggerInfo: vi.fn(),
}));

vi.mock("@/app/lib/api/with-api-logging", () => ({
  withV1ApiWrapper: ({ handler }: { handler: unknown }) => handler,
}));

vi.mock("@/app/api/v1/client/[workspaceId]/environment/lib/environmentState", () => ({
  getWorkspaceState: mocks.getWorkspaceState,
}));

vi.mock("@formbricks/logger", () => ({
  logger: { info: mocks.loggerInfo, warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/utils/resolve-client-id", () => ({
  resolveClientApiIds: mocks.resolveClientApiIds,
  // Every request here resolves the id; the warm read is proven in route.query-count.test.ts.
  getRememberedClientWorkspaceId: () => undefined,
}));

const workspaceId = "clworkspace000000000000001";

const callGet = async (query = ""): Promise<Response> => {
  const handler = GET as unknown as (args: {
    req: Request;
    props: { params: Promise<{ workspaceId: string }> };
  }) => Promise<{ response: Response }>;
  const { response } = await handler({
    req: new Request(`https://app.formbricks.test/api/v1/client/${workspaceId}/environment${query}`),
    props: { params: Promise.resolve({ workspaceId }) },
  });
  return response;
};

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-10-20T02:00:00.000Z") });
  vi.clearAllMocks();
  mocks.resolveClientApiIds.mockResolvedValue({ workspaceId });
  mocks.getWorkspaceState.mockResolvedValue({ data: { surveys: [], actionClasses: [] } });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GET /api/v1/client/[workspaceId]/environment", () => {
  test("tells the SDK when the server built the response, beside when to refetch it (ENG-3994)", async () => {
    const body = (await (await callGet()).json()) as { data: { expiresAt: string; serverTime: string } };

    expect(body.data.serverTime).toBe("2026-10-20T02:00:00.000Z");
    expect(body.data.expiresAt).toBe("2026-10-20T03:00:00.000Z");
  });
});

// ENG-7622 #9: a request with no `sdk` parameter comes from an Old SDK, which breaks on a display option,
// placement or overlay value it doesn't know. No such value exists yet, so these surveys use made-up ones.
describe("the Old SDK rule", () => {
  const survey = (id: string, fields: Record<string, unknown> = {}) => ({
    id,
    displayOption: "displayOnce",
    workspaceOverwrites: null,
    ...fields,
  });
  const serve = (surveys: unknown[], workspace: Record<string, unknown> = {}) => {
    const settings = { id: "ws", placement: "bottomRight", overlay: "none", ...workspace };
    mocks.getWorkspaceState.mockResolvedValue({
      data: { surveys, actionClasses: [], workspace: settings, project: settings },
    });
  };
  const surveyIdsIn = async (query: string): Promise<string[]> => {
    const body = (await (await callGet(query)).json()) as { data: { data: { surveys: { id: string }[] } } };
    return body.data.data.surveys.map((entry) => entry.id);
  };

  test("an Old SDK never gets a survey with a new display option; SDK Core does", async () => {
    serve([survey("known"), survey("new", { displayOption: "displayOnWeekdays" })]);

    expect(await surveyIdsIn("")).toEqual(["known"]);
    expect(await surveyIdsIn("?sdk=ios&core=1.0.0")).toEqual(["known", "new"]);
  });

  test("an Old SDK never gets a survey whose own placement or overlay is new", async () => {
    serve([
      survey("known", { workspaceOverwrites: { placement: "topLeft", overlay: "dark" } }),
      survey("new-placement", { workspaceOverwrites: { placement: "bottomCenter" } }),
      survey("new-overlay", { workspaceOverwrites: { overlay: "blur" } }),
    ]);

    expect(await surveyIdsIn("")).toEqual(["known"]);
    expect(await surveyIdsIn("?sdk=android")).toEqual(["known", "new-placement", "new-overlay"]);
  });

  test("a new workspace placement or overlay leaves out the surveys that inherit it, and never reaches an Old SDK", async () => {
    serve(
      [
        survey("inherits"),
        survey("overrides", { workspaceOverwrites: { placement: "center", overlay: "light" } }),
      ],
      {
        placement: "bottomCenter",
        overlay: "blur",
      }
    );

    const oldSdk = (await (await callGet()).json()) as {
      data: { data: { surveys: { id: string }[]; workspace: unknown; project: unknown } };
    };
    expect(oldSdk.data.data.surveys.map((entry) => entry.id)).toEqual(["overrides"]);
    expect(oldSdk.data.data.workspace).toMatchObject({ placement: "bottomRight", overlay: "none" });
    expect(oldSdk.data.data.project).toMatchObject({ placement: "bottomRight", overlay: "none" });

    const sdkCore = (await (await callGet("?sdk=web-shell")).json()) as {
      data: { data: { surveys: { id: string }[]; workspace: unknown } };
    };
    expect(sdkCore.data.data.surveys.map((entry) => entry.id)).toEqual(["inherits", "overrides"]);
    expect(sdkCore.data.data.workspace).toMatchObject({ placement: "bottomCenter", overlay: "blur" });
  });

  test("leaves every survey in today, when all values are ones Old SDKs know", async () => {
    serve([
      survey("a", { displayOption: "respondMultiple" }),
      survey("b", { displayOption: "displaySome", workspaceOverwrites: { placement: "topRight" } }),
    ]);

    expect(await surveyIdsIn("")).toEqual(["a", "b"]);
  });

  test("never changes the cached state it was handed", async () => {
    const data = {
      surveys: [survey("new", { displayOption: "displayOnWeekdays" })],
      actionClasses: [],
      workspace: { id: "ws", placement: "bottomCenter", overlay: "none" },
    };
    mocks.getWorkspaceState.mockResolvedValue({ data });

    await callGet();

    expect(data.surveys).toHaveLength(1);
    expect(data.workspace.placement).toBe("bottomCenter");
  });
});

// Spec section 8: `sdk` and `core` are read for logs only, so server logs count workspaces per shell.
describe("the sdk and core parameters", () => {
  test("are logged, bounded to what SDK Core sends", async () => {
    await callGet("?sdk=react-native&core=1.4.0");

    expect(mocks.loggerInfo).toHaveBeenCalledWith(
      { workspaceId, sdk: "react-native", core: "1.4.0" },
      "SDK Core environment request"
    );
  });

  test("an unknown platform or a malformed version is never logged as sent", async () => {
    await callGet(`?sdk=${encodeURIComponent("evil\nINFO forged")}&core=${"9".repeat(500)}`);

    expect(mocks.loggerInfo).toHaveBeenCalledWith(
      { workspaceId, sdk: "other", core: undefined },
      "SDK Core environment request"
    );
  });

  test("an Old SDK request logs nothing extra", async () => {
    await callGet();

    expect(mocks.loggerInfo).not.toHaveBeenCalled();
  });
});
