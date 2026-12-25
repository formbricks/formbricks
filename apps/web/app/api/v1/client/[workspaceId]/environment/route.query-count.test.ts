import { beforeEach, describe, expect, test, vi } from "vitest";
import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { getWorkspaceStateData } from "./lib/data";
import { GET } from "./route";

/**
 * ENG-3703: a warm request reads the cached state without the workspace lookup. The route runs with the
 * real id resolution and state cache; only the database, Redis (an in-memory store) and the state's
 * build are stubbed, so the count below is the database work a request does.
 */
const store = vi.hoisted(() => new Map<string, unknown>());
const redis = vi.hoisted(() => ({ down: false }));

vi.mock("server-only", () => ({}));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  withV1ApiWrapper: ({ handler }: { handler: unknown }) => handler,
}));
vi.mock("@formbricks/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@formbricks/database", () => ({ prisma: { workspace: { findFirst: vi.fn() } } }));
vi.mock("@/lib/cache", () => ({
  cache: {
    get: vi.fn((key: string) =>
      Promise.resolve(
        redis.down
          ? { ok: false, error: { code: "redis_connection_error" } }
          : { ok: true, data: store.get(key) ?? null }
      )
    ),
    set: vi.fn((key: string, value: unknown) => {
      store.set(key, value);
      return Promise.resolve({ ok: true, data: undefined });
    }),
  },
}));
vi.mock("./lib/data", () => ({ getWorkspaceStateData: vi.fn() }));
vi.mock("./lib/app-setup", () => ({ markAppSetupCompleted: vi.fn() }));

const workspaceSettings = { id: "ws", placement: "bottomRight", overlay: "none" };

const callGet = async (id: string): Promise<Response> => {
  const handler = GET as unknown as (args: {
    req: Request;
    props: { params: Promise<{ workspaceId: string }> };
  }) => Promise<{ response: Response }>;
  const { response } = await handler({
    req: new Request(`https://app.formbricks.test/api/v1/client/${id}/environment?sdk=core`),
    props: { params: Promise.resolve({ workspaceId: id }) },
  });
  return response;
};

/** The database holds one workspace, reachable by its id and by its legacy environment id. */
const seedWorkspace = (workspaceId: string, legacyEnvironmentId: string) => {
  vi.mocked(prisma.workspace.findFirst).mockImplementation(((args: {
    where: { OR: [{ id: string }, { legacyEnvironmentId: string }] };
  }) => {
    const id = args.where.OR[0].id;
    return Promise.resolve(
      id === workspaceId || id === legacyEnvironmentId ? { id: workspaceId, organizationId: "org" } : null
    );
  }) as never);
};

beforeEach(() => {
  vi.clearAllMocks();
  store.clear();
  redis.down = false;
  vi.mocked(getWorkspaceStateData).mockResolvedValue({
    workspace: { appSetupCompleted: true, organizationId: "org", workspaceSettings },
    surveys: [],
    actionClasses: [],
    creatives: [],
  } as never);
});

describe("GET /environment database work (ENG-3703)", () => {
  test("repeated warm requests by workspace id look the workspace up once", async () => {
    seedWorkspace("clqcountworkspace00000001", "clqcountlegacyenv000000001");

    for (let i = 0; i < 3; i++) {
      expect((await callGet("clqcountworkspace00000001")).status).toBe(200);
    }

    expect(prisma.workspace.findFirst).toHaveBeenCalledTimes(1);
    expect(getWorkspaceStateData).toHaveBeenCalledTimes(1);
  });

  test("repeated warm requests by legacy environment id look the workspace up once", async () => {
    seedWorkspace("clqcountworkspace00000002", "clqcountlegacyenv000000002");

    for (let i = 0; i < 3; i++) {
      expect((await callGet("clqcountlegacyenv000000002")).status).toBe(200);
    }

    expect(prisma.workspace.findFirst).toHaveBeenCalledTimes(1);
    // Both ids share the workspace's one state entry.
    expect([...store.keys()]).toEqual([createCacheKey.workspace.state("clqcountworkspace00000002")]);
  });

  test("a deleted workspace is not found once its state is cleared", async () => {
    seedWorkspace("clqcountworkspace00000003", "clqcountlegacyenv000000003");
    expect((await callGet("clqcountworkspace00000003")).status).toBe(200);

    // Deleting the workspace removes its row and clears its cached state (`invalidateWorkspaceStates`).
    vi.mocked(prisma.workspace.findFirst).mockResolvedValue(null);
    store.clear();

    expect((await callGet("clqcountworkspace00000003")).status).toBe(404);
    expect((await callGet("clqcountworkspace00000003")).status).toBe(404);
    expect(prisma.workspace.findFirst).toHaveBeenCalledTimes(3);
  });

  test("an unknown id is looked up on every request and never served", async () => {
    vi.mocked(prisma.workspace.findFirst).mockResolvedValue(null);

    expect((await callGet("clqcountunknown0000000004")).status).toBe(404);
    expect((await callGet("clqcountunknown0000000004")).status).toBe(404);

    expect(prisma.workspace.findFirst).toHaveBeenCalledTimes(2);
    expect(getWorkspaceStateData).not.toHaveBeenCalled();
  });

  test("an expired state entry goes back through the lookup", async () => {
    seedWorkspace("clqcountworkspace00000005", "clqcountlegacyenv000000005");
    await callGet("clqcountworkspace00000005");
    store.clear();

    expect((await callGet("clqcountworkspace00000005")).status).toBe(200);

    expect(prisma.workspace.findFirst).toHaveBeenCalledTimes(2);
    expect(getWorkspaceStateData).toHaveBeenCalledTimes(2);
  });

  test("a warm read retires the outage copy, so a later outage never serves an older state", async () => {
    seedWorkspace("clqcountworkspace00000006", "clqcountlegacyenv000000006");
    const built = (surveyId: string) =>
      ({
        workspace: { appSetupCompleted: true, organizationId: "org", workspaceSettings },
        surveys: [{ id: surveyId }],
        actionClasses: [],
        creatives: [],
      }) as never;
    const surveyIds = async () =>
      (
        (await (await callGet("clqcountworkspace00000006")).json()) as {
          data: { data: { surveys: { id: string }[] } };
        }
      ).data.data.surveys.map(({ id }) => id);

    // An outage: state A is built and kept as the process's outage copy.
    redis.down = true;
    vi.mocked(getWorkspaceStateData).mockResolvedValue(built("a"));
    expect(await surveyIds()).toEqual(["a"]);

    // Redis is back with state B, served warm.
    redis.down = false;
    store.set(createCacheKey.workspace.state("clqcountworkspace00000006"), {
      data: { surveys: [{ id: "b" }] },
    });
    expect(await surveyIds()).toEqual(["b"]);

    // Redis fails again within the outage copy's 10 s: A must not come back.
    redis.down = true;
    vi.mocked(getWorkspaceStateData).mockResolvedValue(built("c"));
    expect(await surveyIds()).toEqual(["c"]);
  });
});
