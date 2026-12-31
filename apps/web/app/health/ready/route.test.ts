import { prisma } from "@/lib/__mocks__/database";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GET } from "./route";

const readyCatalog = {
  bootstrap_constraint: true,
  instance_setup_table: true,
  instance_setup_token_table: true,
};
const fixtures = vi.hoisted(() => ({ mode: "online", workers: true, behindApiServer: false }));
vi.mock("@/lib/env", () => ({
  env: {
    get FORMBRICKS_UPGRADE_MODE() {
      return fixtures.mode;
    },
    get FORMBRICKS_BEHIND_API_SERVER() {
      return fixtures.behindApiServer ? "1" : undefined;
    },
  },
}));
vi.mock("@/lib/jobs/config", () => ({ getJobsWorkerBootstrapConfig: () => ({ enabled: fixtures.workers }) }));
beforeEach(() => {
  prisma.$queryRaw.mockResolvedValue([readyCatalog]);
  fixtures.mode = "online";
  fixtures.workers = true;
  fixtures.behindApiServer = false;
  prisma.onlineUpgradeState.findUnique.mockResolvedValue({ completedPhases: ["prepare"] } as never);
  vi.stubGlobal("formbricksJobsRuntime", {});
  vi.stubGlobal("formbricksOnlinePauseDelivery", {});
  vi.stubGlobal("formbricksServerLifecycle", { draining: false });
});
afterEach(() => vi.unstubAllGlobals());

test("prepared replicas serve before feature activation", async () => {
  expect((await GET()).status).toBe(200);
});
test("required workers and independent revocation delivery must both be started", async () => {
  vi.stubGlobal("formbricksJobsRuntime", undefined);
  expect((await GET()).status).toBe(503);
  vi.stubGlobal("formbricksJobsRuntime", {});
  vi.stubGlobal("formbricksOnlinePauseDelivery", undefined);
  expect((await GET()).status).toBe(503);
});
test("behind the API server, which runs the workers, readiness does not wait for workers here", async () => {
  fixtures.behindApiServer = true;
  vi.stubGlobal("formbricksJobsRuntime", undefined);
  vi.stubGlobal("formbricksOnlinePauseDelivery", undefined);
  expect((await GET()).status).toBe(200);
  // The database checks still apply.
  prisma.onlineUpgradeState.findUnique.mockResolvedValue({ completedPhases: [] } as never);
  expect((await GET()).status).toBe(503);
});
test("missing preparation and draining replicas stay outside endpoints", async () => {
  prisma.onlineUpgradeState.findUnique.mockResolvedValueOnce(null);
  expect((await GET()).status).toBe(503);
  vi.stubGlobal("formbricksServerLifecycle", { draining: true });
  expect((await GET()).status).toBe(503);
});

test("requires a valid unique bootstrap index even with a preparation checkpoint", async () => {
  prisma.$queryRaw.mockResolvedValue([{ ...readyCatalog, bootstrap_constraint: false }]);
  expect((await GET()).status).toBe(503);
});
// ENG-7313: every page that asks whether the instance is fresh reads the setup marker, so a pod that
// starts before that migration must stay outside the load balancer.
test("requires the instance setup marker table even with a valid bootstrap index", async () => {
  prisma.$queryRaw.mockResolvedValue([{ ...readyCatalog, instance_setup_table: false }]);
  expect((await GET()).status).toBe(503);
});
// ENG-7531: finishing setup deletes the generated token in the transaction that writes the marker.
test("requires the setup token table", async () => {
  prisma.$queryRaw.mockResolvedValue([{ ...readyCatalog, instance_setup_token_table: false }]);
  expect((await GET()).status).toBe(503);
});
test("fails closed on catalog errors", async () => {
  prisma.$queryRaw.mockRejectedValue(new Error("connection lost"));
  expect((await GET()).status).toBe(503);
});
