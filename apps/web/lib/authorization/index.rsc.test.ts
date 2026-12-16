import * as React from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { canUserNavigateWorkspace } from "@/lib/workspace/auth";
import { can } from ".";
import { getIssuedAuthorizationCheckCount, withAuthorizationSurface } from "./context";
import type { TAuthorizationActor } from "./contract";
import { authorizationCoordinator } from "./coordinator";

/**
 * ENG-7991 — `can()` decisions are memoized for one request, keyed by actor, action and resource.
 *
 * Runs in the `rsc` Vitest project for the reason `context.rsc.test.ts` gives: only the react-server
 * build implements `cache`, so only here does a request scope exist to memoize in. The scope is
 * installed the way that file installs it, so React's real `cache` runs.
 */
const reactServerInternals = (
  React as unknown as {
    __SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { A: unknown };
  }
).__SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

const enterRequestScope = (): void => {
  const roots = new Map<() => unknown, unknown>();
  reactServerInternals.A = {
    getCacheForType<T>(resourceType: () => T): T {
      if (!roots.has(resourceType)) roots.set(resourceType, resourceType());
      return roots.get(resourceType) as T;
    },
  };
};

const leaveRequestScope = (): void => {
  reactServerInternals.A = null;
};

vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("./metrics", () => ({ recordAuthorizationChecksPerRequest: vi.fn() }));
vi.mock("./coordinator", () => ({ authorizationCoordinator: { can: vi.fn() } }));

const evaluatorCan = vi.mocked(authorizationCoordinator.can);

const ALICE: TAuthorizationActor = { type: "user", id: "alice" };
const BOB: TAuthorizationActor = { type: "user", id: "bob" };
const WORKSPACE = { type: "workspace", id: "workspace1" } as const;

beforeEach(() => {
  leaveRequestScope();
  evaluatorCan.mockReset();
});

describe("can() — per-request memoization (ENG-7991)", () => {
  test("a repeated decision in one request reaches the evaluator once, and is still counted each time", async () => {
    enterRequestScope();
    evaluatorCan.mockResolvedValue(true);

    await withAuthorizationSurface("page", async () => {
      await expect(can(ALICE, "workspace.read", WORKSPACE)).resolves.toBe(true);
    });
    // The page asks again after the layout's helper returned — the getWorkspaceAuth shape.
    await expect(can(ALICE, "workspace.read", { type: "workspace", id: "workspace1" })).resolves.toBe(true);

    expect(evaluatorCan).toHaveBeenCalledTimes(1);
    expect(getIssuedAuthorizationCheckCount()).toBe(2);
  });

  test("concurrent identical decisions share one evaluator call", async () => {
    enterRequestScope();
    evaluatorCan.mockResolvedValue(false);

    await expect(
      Promise.all([can(ALICE, "workspace.read", WORKSPACE), can(ALICE, "workspace.read", WORKSPACE)])
    ).resolves.toEqual([false, false]);
    expect(evaluatorCan).toHaveBeenCalledTimes(1);
  });

  test("different actors, actions or resources never share an answer", async () => {
    enterRequestScope();
    evaluatorCan.mockImplementation(
      async (actor, action, resource) =>
        actor.type === "user" &&
        actor.id === "alice" &&
        action === "workspace.read" &&
        "id" in resource &&
        resource.id === "workspace1"
    );

    await expect(can(ALICE, "workspace.read", WORKSPACE)).resolves.toBe(true);
    await expect(can(BOB, "workspace.read", WORKSPACE)).resolves.toBe(false);
    await expect(can({ type: "apiKey", id: "alice" }, "workspace.read", WORKSPACE)).resolves.toBe(false);
    await expect(can(ALICE, "workspace.manage", WORKSPACE)).resolves.toBe(false);
    await expect(can(ALICE, "workspace.read", { type: "workspace", id: "workspace2" })).resolves.toBe(false);
    await expect(can(ALICE, "organization.read", { type: "organization", id: "workspace1" })).resolves.toBe(
      false
    );

    expect(evaluatorCan).toHaveBeenCalledTimes(6);
  });

  test("resources identified by more than an id are keyed on every field", async () => {
    enterRequestScope();
    evaluatorCan.mockImplementation(
      async (_actor, _action, resource) => "workspaceId" in resource && resource.workspaceId === "workspace1"
    );

    const assignment = (workspaceId: string) =>
      ({ type: "feedbackDirectoryAssignment", feedbackDirectoryId: "directory1", workspaceId }) as const;

    await expect(can(ALICE, "feedbackDirectoryAssignment.read", assignment("workspace1"))).resolves.toBe(
      true
    );
    await expect(can(ALICE, "feedbackDirectoryAssignment.read", assignment("workspace2"))).resolves.toBe(
      false
    );
    expect(evaluatorCan).toHaveBeenCalledTimes(2);
  });

  test("two requests never share a decision", async () => {
    enterRequestScope();
    evaluatorCan.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(can(ALICE, "workspace.read", WORKSPACE)).resolves.toBe(true);

    enterRequestScope();
    await expect(can(ALICE, "workspace.read", WORKSPACE)).resolves.toBe(false);
    expect(evaluatorCan).toHaveBeenCalledTimes(2);
  });

  test("outside a request scope every call reaches the evaluator, as before", async () => {
    evaluatorCan.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await expect(can(ALICE, "workspace.read", WORKSPACE)).resolves.toBe(true);
    await expect(can(ALICE, "workspace.read", WORKSPACE)).resolves.toBe(false);
    expect(evaluatorCan).toHaveBeenCalledTimes(2);
  });

  test("a thrown evaluator error is not memoized as a decision", async () => {
    enterRequestScope();
    evaluatorCan.mockRejectedValueOnce(new Error("spicedb unavailable")).mockResolvedValueOnce(true);

    await expect(can(ALICE, "workspace.read", WORKSPACE)).rejects.toThrow("spicedb unavailable");
    await expect(can(ALICE, "workspace.read", WORKSPACE)).resolves.toBe(true);
    expect(evaluatorCan).toHaveBeenCalledTimes(2);
  });

  test.each(["api_v3", "mcp"] as const)(
    "inside an explicit %s boundary every call still reaches the evaluator",
    async (surface) => {
      enterRequestScope();
      evaluatorCan.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

      await withAuthorizationSurface(surface, async () => {
        await expect(can(ALICE, "workspace.read", WORKSPACE)).resolves.toBe(true);
        await expect(can(ALICE, "workspace.read", WORKSPACE)).resolves.toBe(false);
      });
      expect(evaluatorCan).toHaveBeenCalledTimes(2);
    }
  );
});

describe("a user without access is still denied on every gate a workspace hard load memoizes (ENG-7991)", () => {
  // cuid2 ids: `canUserNavigateWorkspace` validates its inputs.
  const MEMBER = "uaccessmember000000000000";
  const OUTSIDER = "unoaccessuser00000000000";
  const workspace = { id: "wworkspace00000000000000", organizationId: "oorganization00000000000" };

  /** The grants SpiceDB would hold: the member reads the organization and the workspace, the outsider nothing. */
  const grants = (actorId: string, action: string, resourceId: string): boolean =>
    actorId === MEMBER &&
    ((action === "organization.read" && resourceId === workspace.organizationId) ||
      (action === "workspace.read" && resourceId === workspace.id));

  /**
   * One hard load as the workspace layout (`getWorkspaceLayoutData` → `canUserNavigateWorkspace`) and its
   * page (`getWorkspaceAuth` → `can(workspace.read)`) run it, in one request scope.
   */
  const hardLoad = async (userId: string) => {
    enterRequestScope();
    return withAuthorizationSurface("page", async () => {
      const layout = await canUserNavigateWorkspace(userId, workspace);
      const page = await can({ type: "user", id: userId }, "workspace.read", {
        type: "workspace",
        id: workspace.id,
      });
      return { layout, page };
    });
  };

  beforeEach(() => {
    evaluatorCan.mockImplementation(async (actor, action, resource) =>
      grants(actor.id, action, "id" in resource ? resource.id : "")
    );
  });

  test("the outsider is denied by the layout and by the page", async () => {
    await expect(hardLoad(OUTSIDER)).resolves.toEqual({ layout: false, page: false });
  });

  test("a member's allow in the same process does not leak to the outsider", async () => {
    await expect(hardLoad(MEMBER)).resolves.toEqual({ layout: true, page: true });
    // organization.read + workspace.read; the page's workspace.read is the memoized one.
    expect(evaluatorCan).toHaveBeenCalledTimes(2);

    await expect(hardLoad(OUTSIDER)).resolves.toEqual({ layout: false, page: false });
  });

  test("the outsider is denied even when a member was allowed earlier in the same request", async () => {
    enterRequestScope();
    await withAuthorizationSurface("page", async () => {
      await expect(canUserNavigateWorkspace(MEMBER, workspace)).resolves.toBe(true);
      await expect(canUserNavigateWorkspace(OUTSIDER, workspace)).resolves.toBe(false);
      await expect(
        can({ type: "user", id: OUTSIDER }, "workspace.read", { type: "workspace", id: workspace.id })
      ).resolves.toBe(false);
    });
  });
});
