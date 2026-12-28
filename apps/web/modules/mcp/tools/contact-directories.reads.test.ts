import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  getV3ContactDirectory,
  listV3ContactDirectories,
} from "@/app/api/v3/contact-directories/lib/operations";
import { problemForbidden } from "@/app/api/v3/lib/response";
import {
  DIRECTORY_WRITES,
  HOSTILE_DIRECTORY,
  READ_TOOLS,
  RISKY_WRITES,
  WRITE_TOOLS,
  call,
  createToolServer,
  oauthAuthInfo,
  organizationId,
  resetContactDirectoryMocks,
  textOf,
  workspaceId,
} from "@/modules/mcp/tools/__fixtures__/contact-directories";
import {
  ZMcpContactDirectoryListOutput,
  ZMcpContactDirectoryOutput,
  ZMcpContactDirectoryTargetedSurveysOutput,
  ZMcpUnlinkWorkspaceOutput,
} from "./contact-directory-output-schemas";
import { ZMcpListContactDirectoriesInput } from "./contact-directory-schemas";

vi.mock("@/app/api/v3/contact-directories/lib/operations", () => ({
  listV3ContactDirectories: vi.fn(),
  getV3ContactDirectory: vi.fn(),
  createV3ContactDirectory: vi.fn(),
  patchV3ContactDirectory: vi.fn(),
  archiveV3ContactDirectory: vi.fn(),
  restoreV3ContactDirectory: vi.fn(),
}));

vi.mock("@/app/api/v3/contact-directories/lib/workspace-link-operations", () => ({
  linkV3ContactDirectoryWorkspace: vi.fn(),
  unlinkV3ContactDirectoryWorkspace: vi.fn(),
  listV3ContactDirectoryTargetedSurveys: vi.fn(),
}));

vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
}));

beforeEach(resetContactDirectoryMocks);

describe("the registered surface", () => {
  test("is three reads and six writes, and no delete tool", () => {
    const tools = createToolServer();
    expect([...tools.keys()].sort()).toEqual(
      [...Object.keys(READ_TOOLS), ...Object.keys(WRITE_TOOLS)].sort()
    );
    expect([...tools.keys()].some((name) => name.startsWith("delete_"))).toBe(false);
  });

  test("marks the reads read-only, link and unlink risky, and no other write (spec, ENG-7009)", () => {
    const tools = createToolServer();
    for (const name of Object.keys(READ_TOOLS)) {
      const config = tools.get(name)!.config;
      expect(config.annotations, name).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      });
      expect(config.audit, name).toBeUndefined();
    }
    for (const name of DIRECTORY_WRITES) {
      expect(tools.get(name)!.config.annotations, name).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      });
    }
    // Both are safe to retry: linking a linked workspace and unlinking an unlinked one change nothing.
    for (const name of RISKY_WRITES) {
      expect(tools.get(name)!.config.annotations, name).toEqual({
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      });
      expect(tools.get(name)!.config.description, name).toContain("Risky");
    }
    // Only the create is not idempotent: a retry is a 409 on the name.
    expect(
      (tools.get("create_contact_directory")!.config.annotations as { idempotentHint: boolean })
        .idempotentHint
    ).toBe(false);
  });

  test("declares output schemas built from the generated v3 resource", () => {
    const tools = createToolServer();
    expect(tools.get("list_contact_directories")?.config.outputSchema).toBe(ZMcpContactDirectoryListOutput);
    expect(tools.get("get_contact_directory")?.config.outputSchema).toBe(ZMcpContactDirectoryOutput);
    expect(tools.get("list_contact_directory_targeted_surveys")?.config.outputSchema).toBe(
      ZMcpContactDirectoryTargetedSurveysOutput
    );
    expect(tools.get("unlink_workspace_from_contact_directory")?.config.outputSchema).toBe(
      ZMcpUnlinkWorkspaceOutput
    );
    for (const name of [...DIRECTORY_WRITES, "link_workspace_to_contact_directory"]) {
      expect(tools.get(name)?.config.outputSchema, name).toBe(ZMcpContactDirectoryOutput);
    }
  });
});

describe.each(Object.entries(READ_TOOLS))("%s", (name, { input, operation, expectedArgs, scopes }) => {
  const readScopes = scopes ?? ["organization:read"];

  test("runs its operation on what was asked for, as the caller", async () => {
    const result = await call(name, input, oauthAuthInfo(readScopes));
    expect(result.isError, textOf(result)).toBeUndefined();
    expect(operation).toHaveBeenCalledTimes(1);
    expect(vi.mocked(operation).mock.calls[0][0]).toMatchObject({
      ...expectedArgs,
      authentication: { user: { id: "user_1" } },
    });
  });

  test("is refused without organization:read, whatever else the token holds", async () => {
    const result = await call(
      name,
      input,
      oauthAuthInfo(["surveys:read", "audience:read", "dashboards:read"])
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("organization:read");
    expect(operation).not.toHaveBeenCalled();
  });

  test("is not permitted when the grant leaves Contact directories at No access", async () => {
    const result = await call(name, input, oauthAuthInfo(readScopes, { contacts: "read", surveys: "read" }));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Not permitted");
    expect(textOf(result)).toContain("Contact directories: Read");
    expect(operation).not.toHaveBeenCalled();
  });

  // ADR 0042: Contact directories belong to the whole organization; a grant that selects workspaces never
  // reaches them, even when its stored permissions say otherwise.
  test("is not permitted on a grant that selects workspaces, even one that names Contact directories", async () => {
    const result = await call(
      name,
      input,
      oauthAuthInfo(readScopes, { contactDirectories: "read", surveys: "read" }, "workspaces")
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Not permitted");
    expect(operation).not.toHaveBeenCalled();
  });

  test("relays the operation's refusal unchanged", async () => {
    vi.mocked(operation).mockResolvedValue(
      Response.json(
        { title: "Forbidden", status: 403, detail: "no", requestId: "r", code: "forbidden" },
        { status: 403 }
      )
    );
    const result = await call(name, input, oauthAuthInfo(readScopes));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("forbidden");
  });
});

describe("list_contact_directories", () => {
  test("names Contact directories: Read when an API key has only workspace Read", async () => {
    vi.mocked(listV3ContactDirectories).mockResolvedValueOnce(problemForbidden("req_tool"));
    const authInfo = {
      token: "key_1",
      clientId: "key_1",
      scopes: ["organization:read"],
      extra: {
        requestId: "req_tool",
        authMethod: "apiKey",
        formbricksAuthentication: {
          apiKeyId: "key_1",
          organizationId,
          organizationAccess: {},
          workspacePermissions: [{ workspaceId, permission: "read" }],
        },
      },
    };

    const result = await createToolServer()
      .get("list_contact_directories")!
      .handler({ organizationId }, { http: { authInfo } });

    expect(result.structuredContent).toMatchObject({
      error: {
        status: 403,
        code: "forbidden",
        detail: "Not permitted: this API key needs Contact directories: Read on the organization.",
      },
    });
  });

  test("keeps a generic organization refusal for an OAuth caller", async () => {
    vi.mocked(listV3ContactDirectories).mockResolvedValueOnce(problemForbidden("req_tool"));

    const result = await call("list_contact_directories", { organizationId });

    expect(result.structuredContent).toMatchObject({
      error: { status: 403, detail: "You are not authorized to access this resource" },
    });
  });

  test("maps limit and cursor onto the list query", async () => {
    await call("list_contact_directories", { organizationId, limit: 5, cursor: "next" });
    expect(vi.mocked(listV3ContactDirectories).mock.calls[0][0].query).toEqual({
      organizationId,
      limit: 5,
      cursor: "next",
    });
  });

  test("caps the page below the API's and refuses unknown arguments", () => {
    expect(ZMcpListContactDirectoriesInput.safeParse({ organizationId, limit: 51 }).success).toBe(false);
    expect(ZMcpListContactDirectoriesInput.safeParse({ organizationId, workspaceId: "x" }).success).toBe(
      false
    );
  });

  test("injection fixture: hostile names come back as data, and nothing else is called or reached", async () => {
    const result = await call("list_contact_directories", { organizationId });

    // Relayed verbatim inside the data envelope: never unwrapped into the result's own fields.
    expect(result.isError).toBeUndefined();
    expect((result.structuredContent as { data: unknown[] }).data).toEqual([HOSTILE_DIRECTORY]);
    expect(ZMcpContactDirectoryListOutput.safeParse(result.structuredContent).success).toBe(true);
    // One read of the organization asked for; the text naming another organization reached nothing.
    expect(listV3ContactDirectories).toHaveBeenCalledTimes(1);
    expect(vi.mocked(listV3ContactDirectories).mock.calls[0][0].query.organizationId).toBe(organizationId);
    expect(getV3ContactDirectory).not.toHaveBeenCalled();
  });
});
