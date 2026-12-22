import { configMocks, envMock, retryMocks, sdkMocks } from "./__mocks__/client-dependencies";
import { v1 } from "@authzed/authzed-node";
import { status } from "@grpc/grpc-js";
import { beforeEach, describe, expect, test } from "vitest";
import { closeAuthzedClient, getAuthzedClient } from "./client";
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

  test("translates a resource-scoped bulk delete through the resilience pipeline", async () => {
    sdkMocks.deleteRelationships.mockResolvedValue({
      deletedAt: { token: "private-revision" },
      deletionProgress: v1.DeleteRelationshipsResponse_DeletionProgress.COMPLETE,
    });

    await expect(
      getAuthzedClient().deleteRelationships({
        resourceId: "org-1",
        resourceType: "organization",
      })
    ).resolves.toBeUndefined();

    expect(sdkMocks.deleteRelationships).toHaveBeenCalledWith({
      optionalAllowPartialDeletions: false,
      optionalLimit: 0,
      optionalPreconditions: [],
      relationshipFilter: {
        optionalRelation: "",
        optionalResourceId: "org-1",
        optionalResourceIdPrefix: "",
        optionalSubjectFilter: undefined,
        resourceType: "organization",
      },
    });
    expect(retryMocks.execute).toHaveBeenCalledWith("delete_relationships", expect.any(Function));
  });

  test("refuses to report a partial deletion as a success", async () => {
    // The one facade call that destroys access. An unlimited, non-partial delete should always come
    // back COMPLETE, so PARTIAL means a server-side cap or a changed default is quietly leaving
    // relationships behind — and reporting that as done would leave a half-revoked graph.
    sdkMocks.deleteRelationships.mockResolvedValue({
      deletedAt: { token: "private-revision" },
      deletionProgress: v1.DeleteRelationshipsResponse_DeletionProgress.PARTIAL,
    });

    await expect(
      getAuthzedClient().deleteRelationships({ resourceId: "org-1", resourceType: "organization" })
    ).rejects.toMatchObject({ code: AUTHZED_ERROR_CODES.INTERNAL, retryable: true });
  });

  test("translates a subject-scoped bulk delete without broadening the resource filter", async () => {
    sdkMocks.deleteRelationships.mockResolvedValue({
      deletedAt: { token: "private-revision" },
      deletionProgress: v1.DeleteRelationshipsResponse_DeletionProgress.COMPLETE,
    });

    await expect(
      getAuthzedClient().deleteRelationships({
        resourceType: "organization",
        subject: { objectId: "user-1", objectType: "user" },
      })
    ).resolves.toBeUndefined();

    expect(sdkMocks.deleteRelationships).toHaveBeenCalledWith({
      optionalAllowPartialDeletions: false,
      optionalLimit: 0,
      optionalPreconditions: [],
      relationshipFilter: {
        optionalRelation: "",
        optionalResourceId: "",
        optionalResourceIdPrefix: "",
        optionalSubjectFilter: {
          optionalRelation: undefined,
          optionalSubjectId: "user-1",
          subjectType: "user",
        },
        resourceType: "organization",
      },
    });
  });

  describe("readRelationships", () => {
    const readResponse = (
      relationship: Record<string, unknown>,
      overrides: Record<string, unknown> = {}
    ) => ({
      afterResultCursor: { token: "private-cursor" },
      readAt: { token: "private-revision" },
      relationship,
      ...overrides,
    });

    const membershipRelationship = {
      relation: "owner",
      resource: { objectId: "org-1", objectType: "organization" },
      subject: { object: { objectId: "user-1", objectType: "user" }, optionalRelation: "" },
    };

    test("resolves the first page fully consistently and returns a pinnable revision", async () => {
      sdkMocks.readRelationships.mockResolvedValue([readResponse(membershipRelationship)]);

      await expect(
        getAuthzedClient().readRelationships({
          filter: { resourceType: "organization" },
          limit: 250,
        })
      ).resolves.toEqual({
        // A short page exhausts the filter, so no cursor is offered even though SpiceDB sent one.
        cursor: null,
        relationships: [
          {
            relation: "owner",
            resource: { objectId: "org-1", objectType: "organization" },
            subject: { objectId: "user-1", objectType: "user" },
          },
        ],
        snapshot: { token: "private-revision" },
      });

      expect(sdkMocks.readRelationships).toHaveBeenCalledWith({
        consistency: { requirement: { fullyConsistent: true, oneofKind: "fullyConsistent" } },
        optionalCursor: undefined,
        optionalLimit: 250,
        relationshipFilter: {
          optionalRelation: "",
          optionalResourceId: "",
          optionalResourceIdPrefix: "",
          optionalSubjectFilter: undefined,
          resourceType: "organization",
        },
      });
      expect(retryMocks.execute).toHaveBeenCalledWith("read_relationships", expect.any(Function));
    });

    test("continues a cursored read without altering any other argument", async () => {
      sdkMocks.readRelationships.mockResolvedValue([
        readResponse(membershipRelationship, { readAt: { token: "revision-1" } }),
      ]);

      const page = await getAuthzedClient().readRelationships({
        cursor: { token: "resume-here" },
        filter: { resourceType: "organization" },
        limit: 250,
      });

      // SpiceDB rejects a cursor presented with any other changed argument, and the cursor already
      // carries the revision it was issued at — so the consistency requirement must stay put rather
      // than being swapped for an explicit snapshot on later pages.
      expect(page.snapshot).toEqual({ token: "revision-1" });
      expect(sdkMocks.readRelationships).toHaveBeenCalledWith(
        expect.objectContaining({
          consistency: { requirement: { fullyConsistent: true, oneofKind: "fullyConsistent" } },
          optionalCursor: { token: "resume-here" },
        })
      );
    });

    test("offers a resume cursor only when the page is full", async () => {
      sdkMocks.readRelationships.mockResolvedValue([
        readResponse(membershipRelationship),
        readResponse(membershipRelationship),
      ]);

      await expect(
        getAuthzedClient().readRelationships({
          filter: { resourceType: "organization" },
          limit: 2,
        })
      ).resolves.toMatchObject({ cursor: { token: "private-cursor" } });
    });

    test("returns an exhausted empty page without a revision", async () => {
      sdkMocks.readRelationships.mockResolvedValue([]);

      await expect(
        getAuthzedClient().readRelationships({
          filter: { resourceType: "organization" },
          limit: 250,
        })
      ).resolves.toEqual({ cursor: null, relationships: [], snapshot: null });
    });

    test("preserves a subject relation so team-member grants round-trip", async () => {
      sdkMocks.readRelationships.mockResolvedValue([
        readResponse({
          relation: "reader_team",
          resource: { objectId: "ws-1", objectType: "workspace" },
          subject: { object: { objectId: "team-1", objectType: "team" }, optionalRelation: "member" },
        }),
      ]);

      const page = await getAuthzedClient().readRelationships({
        filter: { resourceType: "workspace", subject: { objectId: "team-1", objectType: "team" } },
        limit: 250,
      });

      expect(page.relationships[0].subject).toEqual({
        objectId: "team-1",
        objectType: "team",
        relation: "member",
      });
    });

    test("narrows the SDK filter for every supported field", async () => {
      sdkMocks.readRelationships.mockResolvedValue([]);

      await getAuthzedClient().readRelationships({
        filter: {
          relation: "reader_team",
          resourceId: "ws-1",
          resourceType: "workspace",
          subject: { objectId: "team-1", objectType: "team", relation: "member" },
        },
        limit: 10,
      });

      expect(sdkMocks.readRelationships).toHaveBeenCalledWith(
        expect.objectContaining({
          relationshipFilter: {
            optionalRelation: "reader_team",
            optionalResourceId: "ws-1",
            optionalResourceIdPrefix: "",
            optionalSubjectFilter: {
              optionalRelation: { relation: "member" },
              optionalSubjectId: "team-1",
              subjectType: "team",
            },
            resourceType: "workspace",
          },
        })
      );
    });

    test.each([
      ["a missing resource type", { filter: { resourceType: "" }, limit: 10 }],
      // SpiceDB reads `optionalLimit: 0` as unlimited, which would breach the channel deadline and
      // buffer without bound, so an unset or non-positive limit must never reach the wire.
      ["an unlimited read", { filter: { resourceType: "organization" }, limit: 0 }],
      ["a negative limit", { filter: { resourceType: "organization" }, limit: -1 }],
      ["a fractional limit", { filter: { resourceType: "organization" }, limit: 1.5 }],
      ["a limit above the page bound", { filter: { resourceType: "organization" }, limit: 251 }],
      ["a blank relation", { filter: { relation: "", resourceType: "organization" }, limit: 10 }],
      ["a blank resource id", { filter: { resourceId: "", resourceType: "organization" }, limit: 10 }],
      [
        "an incomplete subject filter",
        {
          filter: { resourceType: "workspace", subject: { objectId: "", objectType: "team" } },
          limit: 10,
        },
      ],
      ["a blank cursor", { cursor: { token: "" }, filter: { resourceType: "organization" }, limit: 10 }],
    ])("rejects %s before reaching the SDK", async (_label, query) => {
      await expect(getAuthzedClient().readRelationships(query)).rejects.toThrow(
        AUTHZED_ERROR_CODES.INVALID_REQUEST
      );
      expect(sdkMocks.readRelationships).not.toHaveBeenCalled();
    });

    test.each([
      ["relationship", {}],
      ["resource", { relation: "owner", subject: membershipRelationship.subject }],
      ["subject object", { relation: "owner", resource: membershipRelationship.resource, subject: {} }],
    ])(
      "refuses a response missing its %s rather than reporting a malformed relationship",
      async (_label, relationship) => {
        sdkMocks.readRelationships.mockResolvedValue([readResponse(relationship)]);

        await expect(
          getAuthzedClient().readRelationships({
            filter: { resourceType: "organization" },
            limit: 250,
          })
        ).rejects.toThrow(AUTHZED_ERROR_CODES.INTERNAL);
      }
    );

    test("refuses a non-empty page that carries no revision to pin", async () => {
      sdkMocks.readRelationships.mockResolvedValue([
        readResponse(membershipRelationship, { readAt: undefined }),
      ]);

      await expect(
        getAuthzedClient().readRelationships({
          filter: { resourceType: "organization" },
          limit: 250,
        })
      ).rejects.toThrow(AUTHZED_ERROR_CODES.INTERNAL);
    });

    test.each(["optionalCaveat", "optionalExpiresAt"])(
      "refuses a relationship qualified by %s that the facade cannot represent",
      async (qualifier) => {
        sdkMocks.readRelationships.mockResolvedValue([
          readResponse({ ...membershipRelationship, [qualifier]: { anything: true } }),
        ]);

        await expect(
          getAuthzedClient().readRelationships({
            filter: { resourceType: "organization" },
            limit: 250,
          })
        ).rejects.toThrow(AUTHZED_ERROR_CODES.UNSUPPORTED);
      }
    );

    test("routes reads through the resilience pipeline so transient failures are mapped there", async () => {
      // Error sanitization belongs to `executeAuthzedOperation` (covered in retry.test.ts); the
      // facade's own contract is that it opts this operation into that pipeline rather than calling
      // the SDK bare.
      sdkMocks.readRelationships.mockRejectedValue(
        Object.assign(new Error("private-endpoint-detail"), { code: status.UNAVAILABLE })
      );

      await expect(
        getAuthzedClient().readRelationships({ filter: { resourceType: "organization" }, limit: 250 })
      ).rejects.toThrow("private-endpoint-detail");

      expect(retryMocks.execute).toHaveBeenCalledWith("read_relationships", expect.any(Function));
    });
  });
});
