import {
  API_KEY_ID,
  AUTHZED_ERROR_CODES,
  AuthzedError,
  ORGANIZATION_ID,
  clientMocks,
  createSnapshot,
  logger,
  prisma,
  reconcileApiKeyRelationships,
  resetApiKeyProjectionMocks,
  setStableSnapshot,
} from "./__mocks__/api-key-fixtures";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, describe, expect, test } from "vitest";

describe("API key relationship projection", () => {
  beforeEach(resetApiKeyProjectionMocks);

  test("projects the API key organization parent", async () => {
    await reconcileApiKeyRelationships({ apiKeyIds: [API_KEY_ID] });

    expect(clientMocks.writeRelationships.mock.calls.flatMap(([batch]) => batch)).toContainEqual({
      operation: "touch",
      relationship: {
        relation: "organization",
        resource: { objectId: API_KEY_ID, objectType: "api_key" },
        subject: { objectId: ORGANIZATION_ID, objectType: "organization" },
      },
    });
  });

  test("removes every previous parent and organization access edge before restoring current access", async () => {
    setStableSnapshot({
      organizationAccess: { accessControl: { read: true, write: false } },
    });

    await reconcileApiKeyRelationships({ apiKeyIds: [API_KEY_ID] });

    expect(clientMocks.deleteRelationships).toHaveBeenCalledWith({
      relation: "organization",
      resourceId: API_KEY_ID,
      resourceType: "api_key",
    });
    expect(clientMocks.deleteRelationships).toHaveBeenCalledWith({
      relation: "api_key_reader",
      resourceType: "organization",
      subject: { objectId: API_KEY_ID, objectType: "api_key" },
    });
    expect(clientMocks.deleteRelationships).toHaveBeenCalledWith({
      relation: "api_key_writer",
      resourceType: "organization",
      subject: { objectId: API_KEY_ID, objectType: "api_key" },
    });
    for (const relation of ["api_key_contact_directory_reader", "api_key_contact_directory_writer"]) {
      expect(clientMocks.deleteRelationships).toHaveBeenCalledWith({
        relation,
        resourceType: "organization",
        subject: { objectId: API_KEY_ID, objectType: "api_key" },
      });
    }
    expect(Math.max(...clientMocks.deleteRelationships.mock.invocationCallOrder)).toBeLessThan(
      clientMocks.writeRelationships.mock.invocationCallOrder[0]
    );
  });

  test.each([
    [false, false, []],
    [true, false, ["api_key_reader"]],
    [false, true, ["api_key_writer"]],
    [true, true, ["api_key_reader", "api_key_writer"]],
  ] as const)(
    "projects organization access read=%s write=%s independently",
    async (read, write, touchedRelations) => {
      setStableSnapshot({
        organizationAccess: {
          accessControl: {
            read,
            write,
          },
        },
      });

      await reconcileApiKeyRelationships({ apiKeyIds: [API_KEY_ID] });

      const organizationUpdates = clientMocks.writeRelationships.mock.calls
        .flatMap(([batch]) => batch)
        .filter(({ relationship }) => relationship.resource.objectType === "organization");
      expect(organizationUpdates).toHaveLength(2);
      expect(
        organizationUpdates
          .filter(({ operation }) => operation === "touch")
          .map(({ relationship }) => relationship.relation)
      ).toEqual(touchedRelations);
      expect(organizationUpdates.filter(({ operation }) => operation === "delete")).toHaveLength(
        2 - touchedRelations.length
      );
    }
  );

  describe("on the 6.2 schema, which lacks the contact directory relations", () => {
    const missingRelation = (relation: string) =>
      new AuthzedError({
        attempts: 1,
        cause: { details: `relation/permission \`${relation}\` not found under definition \`organization\`` },
        code: AUTHZED_ERROR_CODES.FAILED_PRECONDITION,
        operation: "write_relationships",
        retryable: false,
      });
    const namesAddedRelation = (relation: string | undefined) =>
      relation === "api_key_contact_directory_reader" || relation === "api_key_contact_directory_writer";

    test("still projects the key's parent, Access control and workspace relations", async () => {
      setStableSnapshot({
        organizationAccess: {
          accessControl: { read: true, write: false },
          contactDirectories: { read: true, write: false },
        },
      });
      clientMocks.deleteRelationships.mockImplementation((filter: { relation?: string }) => {
        if (namesAddedRelation(filter.relation)) return Promise.reject(missingRelation(filter.relation));
        return Promise.resolve();
      });
      clientMocks.writeRelationships.mockImplementation((batch) => {
        const added = batch.find(({ relationship }) => namesAddedRelation(relationship.relation));
        if (added) return Promise.reject(missingRelation(added.relationship.relation));
        return Promise.resolve();
      });

      const result = await reconcileApiKeyRelationships({ apiKeyIds: [API_KEY_ID] });

      expect(result).toMatchObject({ status: "projected" });
      const landed = clientMocks.writeRelationships.mock.calls
        .flatMap(([batch]) => batch)
        .filter(({ relationship }) => !namesAddedRelation(relationship.relation))
        .filter(({ operation }) => operation === "touch")
        .map(({ relationship }) => relationship.relation);
      expect(landed).toEqual(expect.arrayContaining(["organization", "api_key_reader", "reader"]));
      // Every batch naming a contact directory relation names nothing else.
      const contactDirectoryBatches = clientMocks.writeRelationships.mock.calls
        .map(([batch]) => batch.map(({ relationship }) => relationship.relation))
        .filter((relations) => relations.some(namesAddedRelation));
      expect(contactDirectoryBatches).not.toHaveLength(0);
      for (const relations of contactDirectoryBatches) {
        expect(new Set(relations).size).toBe(1);
      }
      expect(logger.warn).toHaveBeenCalled();
    });

    test("fails on any other refusal of a contact directory write", async () => {
      setStableSnapshot({
        organizationAccess: {
          accessControl: { read: false, write: false },
          contactDirectories: { read: true, write: false },
        },
      });
      clientMocks.writeRelationships.mockImplementation((batch) => {
        if (batch.some(({ relationship }) => namesAddedRelation(relationship.relation))) {
          return Promise.reject(missingRelation("api_key_reader"));
        }
        return Promise.resolve();
      });

      const result = await reconcileApiKeyRelationships({ apiKeyIds: [API_KEY_ID] });

      expect(result).not.toMatchObject({ status: "projected" });
    });
  });

  test.each([
    [{ read: true, write: false }, ["api_key_contact_directory_reader"]],
    [{ read: false, write: true }, ["api_key_contact_directory_writer"]],
    [undefined, []],
  ] as const)(
    "projects contact directory access %o beside access control",
    async (contactDirectories, touchedRelations) => {
      setStableSnapshot({
        organizationAccess: {
          accessControl: { read: false, write: false },
          ...(contactDirectories ? { contactDirectories } : {}),
        },
      });

      await reconcileApiKeyRelationships({ apiKeyIds: [API_KEY_ID] });

      const touched = clientMocks.writeRelationships.mock.calls
        .flatMap(([batch]) => batch)
        .filter(
          ({ operation, relationship }) =>
            operation === "touch" && relationship.resource.objectType === "organization"
        )
        .map(({ relationship }) => relationship.relation);
      expect(touched).toEqual(touchedRelations);
    }
  );

  test.each([
    undefined,
    null,
    [],
    {},
    { accessControl: null },
    { accessControl: { read: "true", write: 1 } },
  ])("treats malformed organization access as no access", async (organizationAccess) => {
    setStableSnapshot({ organizationAccess });

    await reconcileApiKeyRelationships({ apiKeyIds: [API_KEY_ID] });

    const organizationUpdates = clientMocks.writeRelationships.mock.calls
      .flatMap(([batch]) => batch)
      .filter(({ relationship }) => relationship.resource.objectType === "organization");
    expect(organizationUpdates).toHaveLength(2);
    expect(organizationUpdates.every(({ operation }) => operation === "delete")).toBe(true);
  });

  test.each([
    ["read", "reader"],
    ["write", "writer"],
    ["manage", "manager"],
  ] as const)(
    "projects a %s workspace scope and deletes its alternate grants",
    async (permission, relation) => {
      setStableSnapshot({ permission });

      await reconcileApiKeyRelationships({ apiKeyIds: [API_KEY_ID] });

      const workspaceUpdates = clientMocks.writeRelationships.mock.calls
        .flatMap(([batch]) => batch)
        .filter(({ relationship }) => relationship.resource.objectType === "workspace");
      expect(workspaceUpdates).toHaveLength(3);
      expect(workspaceUpdates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            operation: "touch",
            relationship: expect.objectContaining({
              relation,
              subject: { objectId: API_KEY_ID, objectType: "api_key" },
            }),
          }),
        ])
      );
      expect(workspaceUpdates.filter(({ operation }) => operation === "delete")).toHaveLength(2);
    }
  );

  test("projects multiple workspace scopes independently", async () => {
    mockedPrisma(prisma).apiKey.findMany.mockResolvedValue([
      {
        ...createSnapshot({ permission: null }),
        apiKeyWorkspaces: [
          { permission: "read", workspaceId: "workspace-a" },
          { permission: "manage", workspaceId: "workspace-b" },
        ],
      },
    ]);

    await reconcileApiKeyRelationships({ apiKeyIds: [API_KEY_ID] });

    const touchedWorkspaceRelations = clientMocks.writeRelationships.mock.calls
      .flatMap(([batch]) => batch)
      .filter(
        ({ operation, relationship }) =>
          operation === "touch" && relationship.resource.objectType === "workspace"
      )
      .map(({ relationship }) => relationship.relation);
    expect(touchedWorkspaceRelations).toEqual(["reader", "manager"]);
  });

  test("deletes a workspace scope observed before a concurrent source removal", async () => {
    const withScope = createSnapshot({ permission: "manage" });
    const withoutScope = createSnapshot({ permission: null });
    mockedPrisma(prisma)
      .apiKey.findMany.mockResolvedValueOnce([withScope])
      .mockResolvedValueOnce([withoutScope])
      .mockResolvedValueOnce([withoutScope])
      .mockResolvedValueOnce([withoutScope]);

    await expect(reconcileApiKeyRelationships({ apiKeyIds: [API_KEY_ID] })).resolves.toEqual({
      passes: 2,
      status: "projected",
    });

    const secondPassUpdates = clientMocks.writeRelationships.mock.calls[1][0];
    const workspaceUpdates = secondPassUpdates.filter(
      ({ relationship }) => relationship.resource.objectType === "workspace"
    );
    expect(workspaceUpdates).toHaveLength(3);
    expect(workspaceUpdates.every(({ operation }) => operation === "delete")).toBe(true);
  });
});
