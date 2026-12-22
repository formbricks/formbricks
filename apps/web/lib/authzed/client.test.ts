import { configMocks, envMock, retryMocks, sdkMocks } from "./__mocks__/client-dependencies";
import { v1 } from "@authzed/authzed-node";
import { beforeEach, describe, expect, test } from "vitest";
import { isMcpReachMissingFromSchema } from "@/lib/authorization/mcp-reach";
import { closeAuthzedClient, configureAuthzedClientForBulkWork, getAuthzedClient } from "./client";
import { AUTHZED_CHANNEL_OPTIONS, AUTHZED_RESOURCE_LOOKUP_PAGE_SIZE } from "./constants";
import { AUTHZED_ERROR_CODES, AuthzedError } from "./errors";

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

  test("does not construct an SDK client until the facade is requested", () => {
    expect(sdkMocks.newClient).not.toHaveBeenCalled();
  });

  test("throws a typed disabled error without constructing the SDK client", () => {
    configMocks.isAuthzedEnabled.mockReturnValue(false);

    expect(() => getAuthzedClient()).toThrow(AuthzedError);
    expect(() => getAuthzedClient()).toThrow(AUTHZED_ERROR_CODES.DISABLED);
    expect(sdkMocks.newClient).not.toHaveBeenCalled();
  });

  test.each([
    [undefined, 0],
    ["false", 0],
    ["0", 0],
    ["true", 2],
    ["1", 2],
  ] as const)("selects the expected SDK security mode for %s", (insecure, expectedSecurity) => {
    envMock.AUTHZED_INSECURE = insecure;

    getAuthzedClient();

    expect(sdkMocks.newClient).toHaveBeenCalledWith(
      envMock.AUTHZED_TOKEN,
      envMock.AUTHZED_ENDPOINT,
      expectedSecurity,
      undefined,
      { ...AUTHZED_CHANNEL_OPTIONS, interceptors: [{ timeoutMs: 1_000 }] }
    );
    expect(sdkMocks.deadlineInterceptor).toHaveBeenCalledWith(1_000);
  });

  test("exposes authoritative consistency and preserves the configured token only inside the SDK", () => {
    envMock.AUTHZED_TOKEN = " token-with-significant-spacing ";

    const client = getAuthzedClient();

    expect(client.consistency).toBe("fully_consistent");
    expect(client.systemKey).toBe("formbricks");
    expect(sdkMocks.newClient).toHaveBeenCalledWith(
      " token-with-significant-spacing ",
      "spicedb:50051",
      2,
      undefined,
      { ...AUTHZED_CHANNEL_OPTIONS, interceptors: [{ timeoutMs: 1_000 }] }
    );
    expect(client).not.toHaveProperty("token");
  });

  test("does not let migration consistency weaken authoritative checks", () => {
    envMock.AUTHZED_CONSISTENCY = "minimize_latency";
    expect(getAuthzedClient().consistency).toBe("fully_consistent");
  });

  test("reuses the facade singleton without retaining public SDK or credential fields", () => {
    const first = getAuthzedClient();
    const second = getAuthzedClient();

    expect(first).toBe(second);
    expect(sdkMocks.newClient).toHaveBeenCalledTimes(1);
    expect(Object.keys(first).sort()).toEqual([
      "checkBulkPermissions",
      "checkPermission",
      "checkPermissionBatch",
      "consistency",
      "deleteRelationships",
      "diffSchema",
      "lookupResources",
      "readRelationships",
      "readSchema",
      "systemKey",
      "writeRelationships",
      "writeSchema",
    ]);
    expect(first).not.toHaveProperty("token");
    expect(first).not.toHaveProperty("promises");
    expect(first).not.toHaveProperty("close");
  });

  test("gives a bulk-configured process the long deadline on every call it makes", () => {
    // The deadline belongs to the channel, and every projector reaches the channel through
    // `getAuthzedClient()` rather than being handed one — so a command that both sweeps and writes gets
    // the bulk deadline on its writes too. That is the intent: the alternative is a sweep that dies on
    // its first slow page.
    configureAuthzedClientForBulkWork();

    getAuthzedClient();

    expect(sdkMocks.deadlineInterceptor).toHaveBeenCalledWith(30_000);
    expect(sdkMocks.newClient).toHaveBeenCalledWith(
      envMock.AUTHZED_TOKEN,
      envMock.AUTHZED_ENDPOINT,
      2,
      undefined,
      { ...AUTHZED_CHANNEL_OPTIONS, interceptors: [{ timeoutMs: 30_000 }] }
    );
  });

  test("refuses to widen the deadline once a client exists, rather than silently leaving it short", () => {
    getAuthzedClient();

    expect(() => configureAuthzedClientForBulkWork()).toThrow(AuthzedError);
    expect(() => configureAuthzedClientForBulkWork()).toThrow(AUTHZED_ERROR_CODES.FAILED_PRECONDITION);
  });

  test("forgets the bulk deadline on close, so it cannot leak into a later client", () => {
    configureAuthzedClientForBulkWork();
    getAuthzedClient();

    closeAuthzedClient();
    getAuthzedClient();

    expect(sdkMocks.deadlineInterceptor).toHaveBeenLastCalledWith(1_000);
  });

  test("closes, resets, and reconstructs the internal client", () => {
    const first = getAuthzedClient();

    closeAuthzedClient();
    const second = getAuthzedClient();

    expect(sdkMocks.close).toHaveBeenCalledTimes(1);
    expect(sdkMocks.newClient).toHaveBeenCalledTimes(2);
    expect(second).not.toBe(first);
  });

  test("returns only the Formbricks schema wrapper through the resilience pipeline", async () => {
    sdkMocks.readSchema.mockResolvedValue({
      readAt: { token: "revision" },
      schemaText: "definition user {}",
    });

    await expect(getAuthzedClient().readSchema()).resolves.toEqual({
      schemaText: "definition user {}",
    });
    expect(sdkMocks.readSchema).toHaveBeenCalledWith({});
    expect(retryMocks.execute).toHaveBeenCalledWith("read_schema", expect.any(Function));
  });

  test("checks permission with fully-consistent authority and returns only the decision", async () => {
    sdkMocks.checkPermission.mockResolvedValue({
      checkedAt: { token: "private-revision" },
      permissionship: v1.CheckPermissionResponse_Permissionship.HAS_PERMISSION,
    });

    await expect(
      getAuthzedClient().checkPermission({
        permission: "read",
        resource: { objectId: "workspace-1", objectType: "workspace" },
        subject: { objectId: "user-1", objectType: "user" },
      })
    ).resolves.toEqual({ allowed: true });

    expect(sdkMocks.checkPermission).toHaveBeenCalledWith({
      consistency: { requirement: { fullyConsistent: true, oneofKind: "fullyConsistent" } },
      context: undefined,
      permission: "read",
      resource: { objectId: "workspace-1", objectType: "workspace" },
      subject: {
        object: { objectId: "user-1", objectType: "user" },
        optionalRelation: "",
      },
      withTracing: false,
    });
    expect(retryMocks.execute).toHaveBeenCalledWith("check_permission", expect.any(Function));
  });

  describe("checkBulkPermissions (ENG-3282)", () => {
    const check = {
      permission: "read",
      resourceIds: ["survey-1", "survey-2"],
      resourceType: "survey",
      subject: { objectId: "user-1", objectType: "user" },
    } as const;
    const pair = (objectId: string, permissionship: number) => ({
      request: {
        permission: "read",
        resource: { objectId, objectType: "survey" },
        subject: { object: { objectId: "user-1", objectType: "user" }, optionalRelation: "" },
      },
      response: { item: { permissionship }, oneofKind: "item" },
    });

    test("returns the allowed subset in one fully consistent call", async () => {
      sdkMocks.checkBulkPermissions.mockResolvedValue({
        pairs: [
          pair("survey-1", v1.CheckPermissionResponse_Permissionship.HAS_PERMISSION),
          pair("survey-2", v1.CheckPermissionResponse_Permissionship.NO_PERMISSION),
        ],
      });

      await expect(getAuthzedClient().checkBulkPermissions(check)).resolves.toEqual(new Set(["survey-1"]));
      expect(sdkMocks.checkBulkPermissions).toHaveBeenCalledWith(
        expect.objectContaining({
          consistency: { requirement: { fullyConsistent: true, oneofKind: "fullyConsistent" } },
          items: [
            expect.objectContaining({
              permission: "read",
              resource: { objectId: "survey-1", objectType: "survey" },
            }),
            expect.objectContaining({
              permission: "read",
              resource: { objectId: "survey-2", objectType: "survey" },
            }),
          ],
        })
      );
    });

    test("fails whole on a per-item error rather than reading it as a denial", async () => {
      sdkMocks.checkBulkPermissions.mockResolvedValue({
        pairs: [
          pair("survey-1", v1.CheckPermissionResponse_Permissionship.HAS_PERMISSION),
          { request: {}, response: { error: { code: 5 }, oneofKind: "error" } },
        ],
      });

      await expect(getAuthzedClient().checkBulkPermissions(check)).rejects.toThrow(AuthzedError);
    });

    test("fails whole when the answers do not line up with the items", async () => {
      sdkMocks.checkBulkPermissions.mockResolvedValue({
        pairs: [pair("survey-2", v1.CheckPermissionResponse_Permissionship.HAS_PERMISSION)],
      });

      await expect(getAuthzedClient().checkBulkPermissions(check)).rejects.toThrow(AuthzedError);
    });

    test("refuses more items than one call may carry, and asks nothing for none", async () => {
      await expect(
        getAuthzedClient().checkBulkPermissions({
          ...check,
          resourceIds: Array.from({ length: 251 }, (_unused, index) => `s-${index.toString()}`),
        })
      ).rejects.toThrow(AUTHZED_ERROR_CODES.INVALID_REQUEST);
      await expect(getAuthzedClient().checkBulkPermissions({ ...check, resourceIds: [] })).resolves.toEqual(
        new Set()
      );
      expect(sdkMocks.checkBulkPermissions).not.toHaveBeenCalled();
    });
  });

  describe("multi-subject permission batches", () => {
    const checks = ["member", "billing"].map((id) => ({
      permission: "response_read_v2",
      resource: { objectId: "survey-1", objectType: "survey" },
      subject: { objectId: id, objectType: "user" },
    }));
    const pair = (index: number, permissionship: number) => ({
      request: { ...checks[index], subject: { object: checks[index].subject, optionalRelation: "" } },
      response: { oneofKind: "item", item: { permissionship } },
    });
    test("checks multiple subjects in one fully consistent request", async () => {
      sdkMocks.checkBulkPermissions.mockResolvedValue({ pairs: [pair(0, 2), pair(1, 1)] });
      await expect(getAuthzedClient().checkPermissionBatch(checks)).resolves.toEqual([true, false]);
      expect(sdkMocks.checkBulkPermissions).toHaveBeenCalledOnce();
      expect(sdkMocks.checkBulkPermissions).toHaveBeenCalledWith(
        expect.objectContaining({
          consistency: { requirement: { fullyConsistent: true, oneofKind: "fullyConsistent" } },
          items: checks.map((check) => ({
            ...check,
            subject: { object: check.subject, optionalRelation: "" },
            context: undefined,
          })),
        })
      );
    });
    test.each([
      [pair(1, 2), pair(0, 1)],
      [pair(0, 2)],
      [pair(0, 2), { ...pair(1, 1), request: undefined }],
      [pair(0, 2), { ...pair(1, 1), response: { oneofKind: "error", error: { code: 5 } } }],
      [pair(0, 2), pair(1, 3)],
      [pair(0, 2), { ...pair(1, 1), request: { ...pair(1, 1).request, permission: "read" } }],
    ])("fails closed on mismatched, missing, failed, or caveated results", async (...pairs) => {
      sdkMocks.checkBulkPermissions.mockResolvedValue({ pairs });
      await expect(getAuthzedClient().checkPermissionBatch(checks)).rejects.toThrow(AuthzedError);
    });
    // The previous release's schema: SpiceDB fails the item, not the call (bulkcheck.go), with
    // FAILED_PRECONDITION naming the missing permission. A permanent failure the caller can read, never
    // a retried "malformed response".
    test("raises a failed item as its own status, naming the missing schema element", async () => {
      const reach = { ...checks[1], permission: "mcp_reach" };
      sdkMocks.checkBulkPermissions.mockResolvedValue({
        pairs: [
          pair(0, 2),
          {
            request: { ...reach, subject: { object: reach.subject, optionalRelation: "" } },
            response: {
              oneofKind: "error",
              error: {
                code: 9,
                message: "relation/permission `mcp_reach` not found under definition `survey`",
                details: [],
              },
            },
          },
        ],
      });

      const error = await getAuthzedClient()
        .checkPermissionBatch([checks[0], reach])
        .catch((thrown: unknown) => thrown);

      expect(error).toBeInstanceOf(AuthzedError);
      expect(error).toMatchObject({ code: AUTHZED_ERROR_CODES.FAILED_PRECONDITION, retryable: false });
      expect(isMcpReachMissingFromSchema(error)).toBe(true);
      expect(sdkMocks.checkBulkPermissions).toHaveBeenCalledOnce();
    });
    test("bounds batches and skips empty requests", async () => {
      await expect(getAuthzedClient().checkPermissionBatch([])).resolves.toEqual([]);
      await expect(
        getAuthzedClient().checkPermissionBatch(Array.from({ length: 251 }, () => checks[0]))
      ).rejects.toThrow(AuthzedError);
      expect(sdkMocks.checkBulkPermissions).not.toHaveBeenCalled();
    });
  });

  test("looks up resources with permission-check consistency and returns sorted unique IDs", async () => {
    sdkMocks.lookupResources.mockResolvedValue([
      {
        afterResultCursor: { token: "private-cursor" },
        lookedUpAt: { token: "private-revision" },
        permissionship: v1.LookupPermissionship.HAS_PERMISSION,
        resourceObjectId: "workspace-2",
      },
      {
        permissionship: v1.LookupPermissionship.HAS_PERMISSION,
        resourceObjectId: "workspace-1",
      },
      {
        permissionship: v1.LookupPermissionship.HAS_PERMISSION,
        resourceObjectId: "workspace-2",
      },
    ]);

    await expect(
      getAuthzedClient().lookupResources({
        permission: "read",
        resourceType: "workspace",
        subject: { objectId: "user-1", objectType: "user" },
      })
    ).resolves.toEqual({ resourceIds: ["workspace-1", "workspace-2"] });

    expect(sdkMocks.lookupResources).toHaveBeenCalledWith({
      consistency: { requirement: { fullyConsistent: true, oneofKind: "fullyConsistent" } },
      context: undefined,
      optionalCursor: undefined,
      optionalLimit: AUTHZED_RESOURCE_LOOKUP_PAGE_SIZE,
      permission: "read",
      resourceObjectType: "workspace",
      subject: {
        object: { objectId: "user-1", objectType: "user" },
        optionalRelation: "",
      },
    });
    expect(retryMocks.execute).toHaveBeenCalledWith("lookup_resources", expect.any(Function));
  });

  test("pages resource lookups with a bounded stream allocation and an advancing cursor", async () => {
    const firstPage = Array.from({ length: AUTHZED_RESOURCE_LOOKUP_PAGE_SIZE }, (_unused, index) => ({
      afterResultCursor:
        index === AUTHZED_RESOURCE_LOOKUP_PAGE_SIZE - 1 ? { token: "lookup-cursor-1" } : undefined,
      permissionship: v1.LookupPermissionship.HAS_PERMISSION,
      resourceObjectId: `workspace-${index}`,
    }));
    sdkMocks.lookupResources.mockResolvedValueOnce(firstPage).mockResolvedValueOnce([
      {
        permissionship: v1.LookupPermissionship.HAS_PERMISSION,
        resourceObjectId: "workspace-final",
      },
    ]);

    const result = await getAuthzedClient().lookupResources({
      permission: "read",
      resourceType: "workspace",
      subject: { objectId: "user-1", objectType: "user" },
    });

    expect(result.resourceIds).toHaveLength(AUTHZED_RESOURCE_LOOKUP_PAGE_SIZE + 1);
    expect(sdkMocks.lookupResources).toHaveBeenCalledTimes(2);
    expect(sdkMocks.lookupResources.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        optionalCursor: undefined,
        optionalLimit: AUTHZED_RESOURCE_LOOKUP_PAGE_SIZE,
      })
    );
    expect(sdkMocks.lookupResources.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        optionalCursor: { token: "lookup-cursor-1" },
        optionalLimit: AUTHZED_RESOURCE_LOOKUP_PAGE_SIZE,
      })
    );
    expect(retryMocks.execute).toHaveBeenCalledTimes(2);
  });
});
