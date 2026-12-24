import {
  DEFAULT_KIT,
  UNAVAILABLE_KIT,
  count,
  create,
  definition,
  deleteFn,
  findMany,
  findUnique,
  getWorkspaceDefaultBrandKitId,
  lockBrandKitsForUse,
  makeRow,
  service,
  transaction,
  update,
  workspaceId,
} from "./__mocks__/workflows.service-setup";
import { describe, expect, test } from "vitest";
import { WorkflowConflictError, WorkflowForbiddenError } from "../errors";

const OTHER_KIT = "clkitother000000000000002";

const emailNode = definition.nodes[0];
const withEmailKits = (...kits: (string | undefined)[]) => ({
  ...definition,
  nodes: kits.map((brandKitId, index) => ({
    ...emailNode,
    id: `email-${index.toString()}`,
    config: { ...emailNode.config, ...(brandKitId ? { brandKitId } : {}) },
  })),
});
const storedKits = (written: { nodes: { config: unknown }[] }) =>
  written.nodes.map((node) => (node.config as { brandKitId?: string }).brandKitId);

describe("Send email steps' brand kits (ADR 0097)", () => {
  const scope = { workflowId: "cm9zr4t2b000208l8h2m1aq3c", workspaceId };

  test("a create stores the Workspace default kit on a step without one and keeps a picked kit", async () => {
    create.mockResolvedValue(makeRow());

    await service.createWorkflow(
      { workspaceId, name: "Notify", definition: withEmailKits(undefined, OTHER_KIT) },
      { createdBy: null }
    );

    expect(storedKits(create.mock.calls[0][0].data.definition)).toEqual([DEFAULT_KIT, OTHER_KIT]);
  });

  test("every kit a save may store, the default included, is share-locked at once in id order in the write's transaction", async () => {
    update.mockResolvedValue(makeRow());

    // Steps in the opposite of id order: locking them step by step could deadlock with a kit delete,
    // which locks its kits in id order.
    await service.updateWorkflow(scope, {
      definition: withEmailKits(UNAVAILABLE_KIT, OTHER_KIT, OTHER_KIT),
      storedDefinition: withEmailKits(UNAVAILABLE_KIT),
    });

    expect(lockBrandKitsForUse.mock.calls).toEqual([
      [transaction, { brandKitIds: [DEFAULT_KIT, OTHER_KIT, UNAVAILABLE_KIT], workspaceId }],
    ]);
  });

  test("a save that picks a kit not available in the workspace is a 400 naming the step's field, and writes nothing", async () => {
    const saving = service.updateWorkflow(scope, {
      definition: withEmailKits(OTHER_KIT, UNAVAILABLE_KIT),
      storedDefinition: withEmailKits(OTHER_KIT, OTHER_KIT),
    });

    await expect(saving).rejects.toMatchObject({
      status: 400,
      invalidParams: [
        {
          name: "definition.nodes.1.config.brandKitId",
          code: "invalid_reference",
          identifier: UNAVAILABLE_KIT,
        },
      ],
    });
    expect(update).not.toHaveBeenCalled();
  });

  test("a step that keeps a kit which has since become unavailable moves to the Workspace default kit", async () => {
    update.mockResolvedValue(makeRow());

    await service.updateWorkflow(scope, {
      definition: withEmailKits(UNAVAILABLE_KIT),
      storedDefinition: withEmailKits(UNAVAILABLE_KIT),
    });

    expect(storedKits(update.mock.calls[0][0].data.definition!)).toEqual([DEFAULT_KIT]);
  });

  test("a save that leaves a step's kit out keeps the kit the step has, so a new default never moves it", async () => {
    update.mockResolvedValue(makeRow());

    await service.updateWorkflow(scope, {
      definition: withEmailKits(undefined),
      storedDefinition: withEmailKits(OTHER_KIT),
    });

    expect(storedKits(update.mock.calls[0][0].data.definition!)).toEqual([OTHER_KIT]);
  });

  test("a save without a definition reads no kit", async () => {
    update.mockResolvedValue(makeRow());

    await service.updateWorkflow(scope, { name: "Renamed" });

    expect(getWorkspaceDefaultBrandKitId).not.toHaveBeenCalled();
    expect(lockBrandKitsForUse).not.toHaveBeenCalled();
  });

  test("a duplicate keeps its steps' kits, and a kit no longer available becomes the Workspace default kit", async () => {
    create.mockResolvedValue(makeRow());

    await service.duplicateWorkflow(makeRow({ definition: withEmailKits(OTHER_KIT, UNAVAILABLE_KIT) }), {
      createdBy: null,
    });

    expect(storedKits(create.mock.calls[0][0].data.definition)).toEqual([OTHER_KIT, DEFAULT_KIT]);
  });
});

describe("createWorkflow", () => {
  test("persists a draft with createdBy from the caller", async () => {
    const row = makeRow();
    create.mockResolvedValue(row);

    const result = await service.createWorkflow(
      { workspaceId, name: "Notify team", definition },
      { createdBy: "cm9zr52kh000508l8e3q7bw9j" }
    );

    const createArgs = create.mock.calls[0][0];
    expect(createArgs.data).toMatchObject({
      workspaceId,
      name: "Notify team",
      status: "draft",
      createdBy: "cm9zr52kh000508l8e3q7bw9j",
    });
    expect(createArgs.include).toEqual({
      runs: { take: 1, orderBy: { createdAt: "desc" } },
      creator: { select: { name: true } },
      _count: { select: { runs: { where: { isDryRun: false } } } },
      secrets: { select: { id: true, boundOrigin: true } },
      schedule: { select: { nextRunAt: true } },
    });
    expect(result).toBe(row);
  });

  test("stores createdBy as null for API-key callers", async () => {
    create.mockResolvedValue(makeRow());
    await service.createWorkflow({ workspaceId, name: "X", definition }, { createdBy: null });
    expect(create.mock.calls[0][0].data.createdBy).toBeNull();
  });
});

describe("listWorkflows", () => {
  test("excludes archived workflows by default and over-fetches by one", async () => {
    findMany.mockResolvedValue([makeRow()]);

    const page = await service.listWorkflows({
      workspaceId,
      limit: 20,
      sortBy: "updatedAt",
      includeTotalCount: false,
    });

    const findManyArgs = findMany.mock.calls[0][0];
    expect(findManyArgs.where).toMatchObject({ workspaceId, status: { not: "archived" } });
    expect(findManyArgs.take).toBe(21);
    expect(findManyArgs.orderBy).toEqual([{ updatedAt: "desc" }, { id: "desc" }]);
    expect(page.nextCursor).toBeNull();
    expect(page.workflows).toHaveLength(1);
  });

  test("counts only real runs for the Runs column, never Test runs", async () => {
    findMany.mockResolvedValue([makeRow()]);

    await service.listWorkflows({ workspaceId, limit: 20, sortBy: "updatedAt", includeTotalCount: false });

    expect(findMany.mock.calls[0][0].include._count).toEqual({
      select: { runs: { where: { isDryRun: false } } },
    });
  });

  test("honors an explicit status filter", async () => {
    findMany.mockResolvedValue([]);
    await service.listWorkflows({
      workspaceId,
      limit: 20,
      sortBy: "updatedAt",
      includeTotalCount: false,
      statusIn: ["draft", "disabled"],
    });
    expect(findMany.mock.calls[0][0].where).toMatchObject({ status: { in: ["draft", "disabled"] } });
  });

  test("applies a case-insensitive name filter", async () => {
    findMany.mockResolvedValue([]);
    await service.listWorkflows({
      workspaceId,
      limit: 20,
      sortBy: "name",
      includeTotalCount: false,
      nameContains: "csat",
    });
    const findManyArgs = findMany.mock.calls[0][0];
    expect(findManyArgs.where).toMatchObject({ name: { contains: "csat", mode: "insensitive" } });
    expect(findManyArgs.orderBy).toEqual([{ name: "asc" }, { id: "asc" }]);
  });

  test("returns a next cursor when there are more rows than the limit", async () => {
    const rows = [
      makeRow({ id: "cm9zr4t2b000208l8h2m1aq30", updatedAt: new Date("2026-06-12T09:30:00.000Z") }),
      makeRow({ id: "cm9zr4t2b000208l8h2m1aq31", updatedAt: new Date("2026-06-11T09:30:00.000Z") }),
      makeRow({ id: "cm9zr4t2b000208l8h2m1aq32", updatedAt: new Date("2026-06-10T09:30:00.000Z") }),
    ];
    findMany.mockResolvedValue(rows);

    const page = await service.listWorkflows({
      workspaceId,
      limit: 2,
      sortBy: "updatedAt",
      includeTotalCount: false,
    });

    expect(page.workflows).toHaveLength(2);
    expect(page.nextCursor).toEqual(expect.any(String));
  });

  test("does not count unless includeTotalCount is set", async () => {
    findMany.mockResolvedValue([makeRow()]);

    const page = await service.listWorkflows({
      workspaceId,
      limit: 20,
      sortBy: "updatedAt",
      includeTotalCount: false,
    });

    expect(count).not.toHaveBeenCalled();
    expect(page.totalCount).toBeNull();
  });

  test("counts the same filters without the cursor when includeTotalCount is set", async () => {
    findMany.mockResolvedValue([makeRow()]);
    count.mockResolvedValue(42);
    const first = await service.listWorkflows({
      workspaceId,
      limit: 1,
      sortBy: "updatedAt",
      includeTotalCount: false,
    });
    findMany.mockResolvedValue([
      makeRow({ id: "cm9zr4t2b000208l8h2m1aq30", updatedAt: new Date("2026-06-12T09:30:00.000Z") }),
      makeRow({ id: "cm9zr4t2b000208l8h2m1aq31", updatedAt: new Date("2026-06-11T09:30:00.000Z") }),
    ]);
    const withCursor = await service.listWorkflows({
      workspaceId,
      limit: 1,
      sortBy: "updatedAt",
      includeTotalCount: false,
    });
    expect(first.totalCount).toBeNull();
    // A later page must really carry a cursor, or this would not prove the count ignores it.
    expect(withCursor.nextCursor).not.toBeNull();

    const page = await service.listWorkflows({
      workspaceId,
      limit: 1,
      sortBy: "updatedAt",
      includeTotalCount: true,
      statusIn: ["draft"],
      cursor: withCursor.nextCursor ?? undefined,
    });

    expect(page.totalCount).toBe(42);
    expect(count).toHaveBeenCalledTimes(1);
    const countWhere = count.mock.calls[0][0].where;
    expect(countWhere).toEqual({ workspaceId, status: { in: ["draft"] } });
  });
});

describe("getWorkflowById", () => {
  test("loads a single row by id with its last run and its secrets' origins", async () => {
    const row = makeRow();
    findUnique.mockResolvedValue(row);

    expect(await service.getWorkflowById(row.id)).toBe(row);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: row.id },
      include: {
        runs: { take: 1, orderBy: { createdAt: "desc" } },
        creator: { select: { name: true } },
        _count: { select: { runs: { where: { isDryRun: false } } } },
        secrets: { select: { id: true, boundOrigin: true } },
        schedule: { select: { nextRunAt: true } },
      },
    });
  });

  test("returns null when the workflow does not exist", async () => {
    findUnique.mockResolvedValue(null);
    expect(await service.getWorkflowById("missing")).toBeNull();
  });
});

describe("updateWorkflow", () => {
  test("updates only the provided fields by composite key", async () => {
    update.mockResolvedValue(makeRow({ name: "Renamed" }));

    await service.updateWorkflow(
      { workflowId: "cm9zr4t2b000208l8h2m1aq3c", workspaceId },
      { name: "Renamed" }
    );

    const args = update.mock.calls[0][0];
    expect(args.where).toEqual({
      id_workspaceId: { id: "cm9zr4t2b000208l8h2m1aq3c", workspaceId },
    });
    expect(args.data).toEqual({ name: "Renamed" });
  });

  test("passes through an explicit null description but omits absent fields", async () => {
    update.mockResolvedValue(makeRow());
    await service.updateWorkflow(
      { workflowId: "cm9zr4t2b000208l8h2m1aq3c", workspaceId },
      { description: null }
    );
    expect(update.mock.calls[0][0].data).toEqual({ description: null });
  });

  describe("with an expectedUpdatedAt precondition (ENG-3080)", () => {
    const scope = { workflowId: "cm9zr4t2b000208l8h2m1aq3c", workspaceId };
    const expectedUpdatedAt = new Date("2026-06-12T09:30:00.000Z");
    const recordNotFound = (): Error & { code: string } =>
      Object.assign(new Error("Record to update not found"), { code: "P2025" });

    test("writes only if the row still carries that updatedAt", async () => {
      update.mockResolvedValue(makeRow({ name: "Renamed" }));

      await service.updateWorkflow(scope, { name: "Renamed", expectedUpdatedAt });

      const args = update.mock.calls[0][0];
      expect(args.where).toEqual({
        id_workspaceId: { id: scope.workflowId, workspaceId },
        updatedAt: expectedUpdatedAt,
      });
      expect(Object.keys(args.data).sort()).toEqual(["name", "updatedAt"]);
      expect(args.data.name).toBe("Renamed");
      expect(args.data.updatedAt).toBeInstanceOf(Date);
    });

    test("a guarded write moves updatedAt past the precondition even within the same millisecond", async () => {
      update.mockResolvedValue(makeRow());
      // A clock that has not moved past the read: the stored value must still change.
      const sameInstant = new Date(Date.now() + 60_000);

      await service.updateWorkflow(scope, { name: "Renamed", expectedUpdatedAt: sameInstant });

      const { data } = update.mock.calls[0][0];
      expect(data.updatedAt?.getTime()).toBe(sameInstant.getTime() + 1);
    });

    test("a guarded write with no fields still moves updatedAt on, so it can claim the row", async () => {
      update.mockResolvedValue(makeRow());

      await service.updateWorkflow(scope, { expectedUpdatedAt });

      const { data } = update.mock.calls[0][0];
      expect(Object.keys(data)).toEqual(["updatedAt"]);
      expect(data.updatedAt).toBeInstanceOf(Date);
    });

    test("a row that moved on since the read is a 409 naming its updatedAt now, not an overwrite", async () => {
      update.mockRejectedValue(recordNotFound());
      findUnique.mockResolvedValue(makeRow({ updatedAt: new Date("2026-06-13T08:00:00.000Z") }));

      const failure = service.updateWorkflow(scope, { name: "Renamed", expectedUpdatedAt });

      await expect(failure).rejects.toBeInstanceOf(WorkflowConflictError);
      await expect(failure).rejects.toThrow("updatedAt is now 2026-06-13T08:00:00.000Z");
    });

    test("a row deleted since the read is the 403 an unknown workflow gets", async () => {
      update.mockRejectedValue(recordNotFound());
      findUnique.mockResolvedValue(null);

      await expect(
        service.updateWorkflow(scope, { name: "Renamed", expectedUpdatedAt })
      ).rejects.toBeInstanceOf(WorkflowForbiddenError);
    });

    test("without a precondition a missing row fails as before", async () => {
      const error = recordNotFound();
      update.mockRejectedValue(error);

      await expect(service.updateWorkflow(scope, { name: "Renamed" })).rejects.toBe(error);
    });
  });
});

describe("duplicateWorkflow", () => {
  const uniqueViolation = (): Error & { code: string } =>
    Object.assign(new Error("Unique constraint failed"), { code: "P2002" });

  test("clones into a new draft with a default copy name", async () => {
    create.mockResolvedValue(makeRow());
    await service.duplicateWorkflow(makeRow({ name: "Original" }), { createdBy: "user_1" });

    expect(create.mock.calls[0][0].data).toMatchObject({
      workspaceId,
      name: "Original (copy)",
      status: "draft",
      createdBy: "user_1",
    });
  });

  test("retries past a taken copy name and persists '<name> (copy 2)'", async () => {
    const duplicated = makeRow({ name: "Original (copy 2)" });
    create.mockRejectedValueOnce(uniqueViolation()).mockResolvedValueOnce(duplicated);

    const result = await service.duplicateWorkflow(makeRow({ name: "Original" }), { createdBy: "user_1" });

    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0][0].data.name).toBe("Original (copy)");
    expect(create.mock.calls[1][0].data.name).toBe("Original (copy 2)");
    expect(result).toBe(duplicated);
  });

  test("rethrows a non-unique error without retrying", async () => {
    const boom = new Error("connection reset");
    create.mockRejectedValueOnce(boom);

    await expect(service.duplicateWorkflow(makeRow({ name: "Original" }), { createdBy: null })).rejects.toBe(
      boom
    );
    expect(create).toHaveBeenCalledTimes(1);
  });

  test("honors an explicit duplicate name with a single create", async () => {
    create.mockResolvedValue(makeRow());
    await service.duplicateWorkflow(makeRow({ name: "Original" }), { name: "Custom", createdBy: null });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].data.name).toBe("Custom");
  });

  test("does not retry an explicit name — a P2002 propagates to the caller", async () => {
    const conflict = uniqueViolation();
    create.mockRejectedValueOnce(conflict);

    await expect(
      service.duplicateWorkflow(makeRow({ name: "Original" }), { name: "Custom", createdBy: null })
    ).rejects.toBe(conflict);
    expect(create).toHaveBeenCalledTimes(1);
  });

  test("throws a conflict after exhausting all copy-name retries", async () => {
    // Every attempt collides, so the bounded retry loop gives up and surfaces a clean conflict.
    create.mockRejectedValue(uniqueViolation());

    await expect(
      service.duplicateWorkflow(makeRow({ name: "Original" }), { createdBy: null })
    ).rejects.toThrow("Could not find an available copy name for this workflow.");
    expect(create).toHaveBeenCalledTimes(50);
  });
});

describe("deleteWorkflow", () => {
  test("hard-deletes by composite key", async () => {
    deleteFn.mockResolvedValue({ id: "cm9zr4t2b000208l8h2m1aq3c" });
    await service.deleteWorkflow({ workflowId: "cm9zr4t2b000208l8h2m1aq3c", workspaceId });
    expect(deleteFn).toHaveBeenCalledWith({
      where: { id_workspaceId: { id: "cm9zr4t2b000208l8h2m1aq3c", workspaceId } },
    });
  });
});

describe("setStatus", () => {
  test("updates status by composite key", async () => {
    update.mockResolvedValue(makeRow({ status: "archived" }));
    await service.setStatus({ workflowId: "cm9zr4t2b000208l8h2m1aq3c", workspaceId }, "archived");
    const args = update.mock.calls[0][0];
    expect(args.where).toEqual({ id_workspaceId: { id: "cm9zr4t2b000208l8h2m1aq3c", workspaceId } });
    expect(args.data).toEqual({ status: "archived" });
  });
});
