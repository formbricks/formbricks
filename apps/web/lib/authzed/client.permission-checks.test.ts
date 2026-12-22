import { configMocks, envMock, retryMocks, sdkMocks } from "./__mocks__/client-dependencies";
import { v1 } from "@authzed/authzed-node";
import { Metadata, status } from "@grpc/grpc-js";
import { beforeEach, describe, expect, test } from "vitest";
import { closeAuthzedClient, getAuthzedClient } from "./client";
import { AUTHZED_MAX_RESOURCE_LOOKUP_RESULTS, AUTHZED_RESOURCE_LOOKUP_PAGE_SIZE } from "./constants";
import { AUTHZED_ERROR_CODES } from "./errors";

describe("AuthZed client facade", () => {
  beforeEach(() => {
    closeAuthzedClient();
    sdkMocks.close.mockReset();
    sdkMocks.checkPermission.mockReset();
    sdkMocks.checkBulkPermissions.mockReset();
    sdkMocks.deadlineInterceptor.mockClear();
    sdkMocks.deleteRelationships.mockReset();
    sdkMocks.diffSchema.mockReset();
    sdkMocks.lookupResources.mockReset();
    sdkMocks.newClient.mockReset();
    sdkMocks.readRelationships.mockReset();
    sdkMocks.readSchema.mockReset();
    sdkMocks.writeRelationships.mockReset();
    sdkMocks.writeSchema.mockReset();
    configMocks.isAuthzedEnabled.mockReset();
    retryMocks.execute.mockClear();
    envMock.AUTHZED_CONSISTENCY = undefined;
    envMock.AUTHZED_ENDPOINT = "spicedb:50051";
    envMock.AUTHZED_INSECURE = "true";
    envMock.AUTHZED_SYSTEM_KEY = "formbricks";
    envMock.AUTHZED_TOKEN = "private-token";
    sdkMocks.newClient.mockReturnValue({
      close: sdkMocks.close,
      promises: {
        checkBulkPermissions: sdkMocks.checkBulkPermissions,
        checkPermission: sdkMocks.checkPermission,
        deleteRelationships: sdkMocks.deleteRelationships,
        diffSchema: sdkMocks.diffSchema,
        lookupResources: sdkMocks.lookupResources,
        readRelationships: sdkMocks.readRelationships,
        readSchema: sdkMocks.readSchema,
        writeRelationships: sdkMocks.writeRelationships,
        writeSchema: sdkMocks.writeSchema,
      },
    });
    configMocks.isAuthzedEnabled.mockReturnValue(true);
  });

  test("fails a resource lookup whose cursor does not advance", async () => {
    const fullPage = Array.from({ length: AUTHZED_RESOURCE_LOOKUP_PAGE_SIZE }, (_unused, index) => ({
      afterResultCursor:
        index === AUTHZED_RESOURCE_LOOKUP_PAGE_SIZE - 1 ? { token: "stalled-cursor" } : undefined,
      permissionship: v1.LookupPermissionship.HAS_PERMISSION,
      resourceObjectId: `workspace-${index}`,
    }));
    sdkMocks.lookupResources.mockResolvedValue(fullPage);

    await expect(
      getAuthzedClient().lookupResources({
        permission: "read",
        resourceType: "workspace",
        subject: { objectId: "user-1", objectType: "user" },
      })
    ).rejects.toMatchObject({
      code: AUTHZED_ERROR_CODES.INTERNAL,
      operation: "lookup_resources",
      retryable: false,
    });
    expect(sdkMocks.lookupResources).toHaveBeenCalledTimes(2);
  });

  test("fails instead of returning a truncated lookup beyond the accumulation bound", async () => {
    let page = 0;
    sdkMocks.lookupResources.mockImplementation(() => {
      page += 1;
      return Promise.resolve(
        Array.from({ length: AUTHZED_RESOURCE_LOOKUP_PAGE_SIZE }, (_unused, index) => ({
          afterResultCursor:
            index === AUTHZED_RESOURCE_LOOKUP_PAGE_SIZE - 1 ? { token: `cursor-${page}` } : undefined,
          permissionship: v1.LookupPermissionship.HAS_PERMISSION,
          resourceObjectId: `workspace-${page}-${index}`,
        }))
      );
    });

    await expect(
      getAuthzedClient().lookupResources({
        permission: "read",
        resourceType: "workspace",
        subject: { objectId: "user-1", objectType: "user" },
      })
    ).rejects.toMatchObject({
      code: AUTHZED_ERROR_CODES.LIMIT_EXCEEDED,
      operation: "lookup_resources",
      retryable: false,
    });
    expect(sdkMocks.lookupResources).toHaveBeenCalledTimes(
      Math.floor(AUTHZED_MAX_RESOURCE_LOOKUP_RESULTS / AUTHZED_RESOURCE_LOOKUP_PAGE_SIZE) + 1
    );
  });

  test.each([v1.LookupPermissionship.CONDITIONAL_PERMISSION, v1.LookupPermissionship.UNSPECIFIED])(
    "rejects unsupported lookup permissionship %s",
    async (permissionship) => {
      sdkMocks.lookupResources.mockResolvedValue([{ permissionship, resourceObjectId: "workspace-1" }]);

      await expect(
        getAuthzedClient().lookupResources({
          permission: "read",
          resourceType: "workspace",
          subject: { objectId: "user-1", objectType: "user" },
        })
      ).rejects.toMatchObject({
        code: AUTHZED_ERROR_CODES.UNSUPPORTED,
        operation: "lookup_resources",
        retryable: false,
      });
    }
  );

  test("rejects malformed lookup requests before constructing response data", async () => {
    await expect(
      getAuthzedClient().lookupResources({
        permission: "",
        resourceType: "workspace",
        subject: { objectId: "user-1", objectType: "user" },
      })
    ).rejects.toMatchObject({
      attempts: 0,
      code: AUTHZED_ERROR_CODES.INVALID_REQUEST,
      operation: "lookup_resources",
    });
    expect(sdkMocks.lookupResources).not.toHaveBeenCalled();
  });

  test("does not let migration consistency weaken an authoritative permission check", async () => {
    sdkMocks.checkPermission.mockResolvedValue({
      permissionship: v1.CheckPermissionResponse_Permissionship.NO_PERMISSION,
    });

    await expect(
      getAuthzedClient().checkPermission({
        permission: "write",
        resource: { objectId: "workspace-1", objectType: "workspace" },
        subject: { objectId: "key-1", objectType: "api_key" },
      })
    ).resolves.toEqual({ allowed: false });

    expect(sdkMocks.checkPermission).toHaveBeenCalledWith(
      expect.objectContaining({
        consistency: {
          requirement: {
            fullyConsistent: true,
            oneofKind: "fullyConsistent",
          },
        },
      })
    );
  });

  test("uses fully-consistent permission checks when configured for enforcement", async () => {
    envMock.AUTHZED_CONSISTENCY = "fully_consistent";
    sdkMocks.checkPermission.mockResolvedValue({
      permissionship: v1.CheckPermissionResponse_Permissionship.HAS_PERMISSION,
    });

    await getAuthzedClient().checkPermission({
      permission: "read",
      resource: { objectId: "organization-1", objectType: "organization" },
      subject: { objectId: "user-1", objectType: "user" },
    });

    expect(sdkMocks.checkPermission).toHaveBeenCalledWith(
      expect.objectContaining({
        consistency: { requirement: { fullyConsistent: true, oneofKind: "fullyConsistent" } },
      })
    );
  });

  test.each(["minimize_latency", "fully_consistent"] as const)(
    "uses fully-consistent resource lookup when configured as %s",
    async (consistency) => {
      envMock.AUTHZED_CONSISTENCY = consistency;
      sdkMocks.lookupResources.mockResolvedValue([]);

      await getAuthzedClient().lookupResources({
        permission: "read",
        resourceType: "workspace",
        subject: { objectId: "user-1", objectType: "user" },
      });

      expect(sdkMocks.lookupResources).toHaveBeenCalledWith(
        expect.objectContaining({
          consistency: { requirement: { fullyConsistent: true, oneofKind: "fullyConsistent" } },
        })
      );
    }
  );

  test.each([
    v1.CheckPermissionResponse_Permissionship.CONDITIONAL_PERMISSION,
    v1.CheckPermissionResponse_Permissionship.UNSPECIFIED,
  ])("rejects unsupported permission result %s", async (permissionship) => {
    sdkMocks.checkPermission.mockResolvedValue({ permissionship });

    await expect(
      getAuthzedClient().checkPermission({
        permission: "read",
        resource: { objectId: "workspace-1", objectType: "workspace" },
        subject: { objectId: "user-1", objectType: "user" },
      })
    ).rejects.toMatchObject({ code: AUTHZED_ERROR_CODES.UNSUPPORTED, retryable: false });
  });

  test("normalizes SpiceDB's uninitialized-schema response to an empty successful schema", async () => {
    sdkMocks.readSchema.mockRejectedValue({ code: status.NOT_FOUND });

    await expect(getAuthzedClient().readSchema()).resolves.toEqual({ schemaText: "" });
    expect(retryMocks.execute).toHaveBeenCalledWith("read_schema", expect.any(Function));
  });

  test("returns only aggregate schema differences without SDK details", async () => {
    sdkMocks.diffSchema.mockResolvedValue({
      diffs: [
        { diff: { definitionAdded: { name: "private_definition" }, oneofKind: "definitionAdded" } },
        { diff: { definitionAdded: { name: "another_private_definition" }, oneofKind: "definitionAdded" } },
        {
          diff: {
            oneofKind: "permissionExprChanged",
            permissionExprChanged: { name: "private_permission" },
          },
        },
        { diff: { oneofKind: undefined } },
      ],
      readAt: { token: "private-revision" },
    });

    await expect(getAuthzedClient().diffSchema("definition user {}")).resolves.toEqual({
      differenceCount: 4,
      differenceKinds: {
        definition_added: 2,
        permission_expr_changed: 1,
        unknown: 1,
      },
    });
    expect(sdkMocks.diffSchema).toHaveBeenCalledWith({
      comparisonSchema: "definition user {}",
      consistency: {
        requirement: { fullyConsistent: true, oneofKind: "fullyConsistent" },
      },
    });
    expect(retryMocks.execute).toHaveBeenCalledWith("diff_schema", expect.any(Function));
  });

  test("writes the supplied schema through an explicitly retried schema operation", async () => {
    sdkMocks.writeSchema.mockResolvedValue({ writtenAt: { token: "private-revision" } });

    await expect(getAuthzedClient().writeSchema("definition user {}")).resolves.toBeUndefined();

    expect(sdkMocks.writeSchema).toHaveBeenCalledWith({ schema: "definition user {}" });
    expect(retryMocks.execute).toHaveBeenCalledWith("write_schema", expect.any(Function));
  });

  test("translates Formbricks relationship updates without exposing SDK responses", async () => {
    sdkMocks.writeRelationships.mockResolvedValue({ writtenAt: { token: "private-revision" } });

    await expect(
      getAuthzedClient().writeRelationships([
        {
          operation: "touch",
          relationship: {
            relation: "owner",
            resource: { objectId: "org-1", objectType: "organization" },
            subject: { objectId: "user-1", objectType: "user" },
          },
        },
        {
          operation: "delete",
          relationship: {
            relation: "manager",
            resource: { objectId: "org-1", objectType: "organization" },
            subject: { objectId: "user-1", objectType: "user", relation: "member" },
          },
        },
      ])
    ).resolves.toBeUndefined();

    expect(sdkMocks.writeRelationships).toHaveBeenCalledWith(
      {
        optionalPreconditions: [],
        updates: [
          {
            operation: 2,
            relationship: {
              optionalCaveat: undefined,
              optionalExpiresAt: undefined,
              relation: "owner",
              resource: { objectId: "org-1", objectType: "organization" },
              subject: {
                object: { objectId: "user-1", objectType: "user" },
                optionalRelation: "",
              },
            },
          },
          {
            operation: 3,
            relationship: {
              optionalCaveat: undefined,
              optionalExpiresAt: undefined,
              relation: "manager",
              resource: { objectId: "org-1", objectType: "organization" },
              subject: {
                object: { objectId: "user-1", objectType: "user" },
                optionalRelation: "member",
              },
            },
          },
        ],
      },
      expect.any(Metadata),
      {}
    );
    expect(retryMocks.execute).toHaveBeenCalledWith("write_relationships", expect.any(Function));
  });

  // A reconciling pass holds its writes to the time its row locks are certainly held.
  test("sends a write's deadline in place of the channel's", async () => {
    sdkMocks.writeRelationships.mockResolvedValue({});

    await getAuthzedClient().writeRelationships(
      [
        {
          operation: "touch",
          relationship: {
            relation: "owner",
            resource: { objectId: "org-1", objectType: "organization" },
            subject: { objectId: "user-1", objectType: "user" },
          },
        },
      ],
      { deadline: 1_234 }
    );

    expect(sdkMocks.writeRelationships).toHaveBeenCalledWith(expect.any(Object), expect.any(Metadata), {
      deadline: 1_234,
    });
  });

  test.each([0, 1_001])(
    "rejects a relationship batch with %i updates before an SDK request",
    async (batchSize) => {
      const updates = Array.from({ length: batchSize }, () => ({
        operation: "touch" as const,
        relationship: {
          relation: "owner",
          resource: { objectId: "org-1", objectType: "organization" },
          subject: { objectId: "user-1", objectType: "user" },
        },
      }));

      await expect(getAuthzedClient().writeRelationships(updates)).rejects.toMatchObject({
        attempts: 0,
        code: AUTHZED_ERROR_CODES.INVALID_REQUEST,
      });
      expect(sdkMocks.writeRelationships).not.toHaveBeenCalled();
    }
  );

  test("requires a narrowed relationship delete filter", async () => {
    await expect(
      getAuthzedClient().deleteRelationships({
        resourceId: "",
        resourceType: "organization",
      })
    ).rejects.toMatchObject({
      attempts: 0,
      code: AUTHZED_ERROR_CODES.INVALID_REQUEST,
    });
    expect(sdkMocks.deleteRelationships).not.toHaveBeenCalled();
  });
});
