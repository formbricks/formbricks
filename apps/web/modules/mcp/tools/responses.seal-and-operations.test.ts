import { RESPONSE_ID, WORKSPACE_ID, authInfo, call } from "./__mocks__/responses-setup";
import { describe, expect, test, vi } from "vitest";
import { successListResponse, successResponse } from "@/app/api/v3/lib/response";
import {
  batchSetV3ResponsesOutcome,
  createV3ResponseFromRawInput,
  getV3Response,
  listV3Responses,
  updateV3ResponseFromRawInput,
} from "@/app/api/v3/responses/lib/operations";
import { validateV3ResponseFromRawInput } from "@/app/api/v3/responses/lib/validate-operations";
import { mcpRequestStateCodec } from "../request-state";
import { withoutContactUserId } from "./responses";

/**
 * The seal is what makes the `resourceId` comparison meaningful: without it a client could author
 * any state it liked. Verified through the codec itself rather than asserted structurally.
 */
describe("the confirmation state is sealed", () => {
  const codecContext = { http: { authInfo }, mcpReq: { method: "tools/call" } } as never;

  test("a minted state round-trips for the same caller", async () => {
    const minted = await mcpRequestStateCodec.mint(
      { tool: "delete_response", resourceId: RESPONSE_ID },
      codecContext
    );

    await expect(mcpRequestStateCodec.verify(minted, codecContext)).resolves.toEqual({
      tool: "delete_response",
      resourceId: RESPONSE_ID,
    });
  });

  test("a state another caller minted is rejected", async () => {
    const minted = await mcpRequestStateCodec.mint(
      { tool: "delete_response", resourceId: RESPONSE_ID },
      codecContext
    );

    const otherCaller = {
      http: { authInfo: { ...authInfo, token: "key_2" } },
      mcpReq: { method: "tools/call" },
    } as never;

    await expect(mcpRequestStateCodec.verify(minted, otherCaller)).rejects.toThrow(/^bind$/);
  });

  test("a tampered state is rejected", async () => {
    const minted = await mcpRequestStateCodec.mint(
      { tool: "delete_response", resourceId: RESPONSE_ID },
      codecContext
    );
    const [version, body, mac] = minted.split(".");
    const forged = [
      version,
      Buffer.from(
        JSON.stringify({ p: { tool: "delete_response", resourceId: "clrsffffffffffffffffffff" } })
      ).toString("base64url"),
      mac,
    ].join(".");

    expect(forged).not.toBe(minted);
    expect(body).toEqual(expect.any(String));
    await expect(mcpRequestStateCodec.verify(forged, codecContext)).rejects.toThrow(/^mac$/);
  });
});

/**
 * A response's contact id and its tags are Responses data (D1). Only the contact's `userId`, a contact
 * attribute, needs Contacts and Contact attributes at Read, and comes back null without them.
 */
describe("a response's contact userId without Contacts and Contact attributes", () => {
  const tags = [{ id: "cltg000000000000000000001", name: "vip" }];
  const contact = { id: "clct000000000000000000001", userId: "ext-user-42" };
  const resource = {
    id: RESPONSE_ID,
    surveyId: "clsv000000000000000000001",
    data: { q1: "an answer" },
    contact,
    tags,
  };
  const listItem = {
    id: RESPONSE_ID,
    surveyId: "clsv000000000000000000001",
    data: { q1: "an answer" },
    tags,
  };

  /** An OAuth caller, which unlike an API key has a grant to withhold a permission with. */
  const oauthAuthInfo = (scopes: string[], permissions: Record<string, string>) => ({
    token: "oauth:user_1:client_1",
    clientId: "client_1",
    scopes,
    extra: {
      formbricksAuthentication: {
        user: { id: "user_1", email: "person@example.com", name: "Person" },
        expires: "2026-07-01T00:00:00.000Z",
      },
      requestId: "req_tool",
      authMethod: "oauth",
      grant: { access: "all", permissions },
    },
  });

  // An upgraded client's grant: Responses only, Tags and Audience at No access (story 41).
  const responsesOnly = oauthAuthInfo(["responses:read"], { responses: "read" });
  const responsesWrite = oauthAuthInfo(["responses:read", "responses:write"], { responses: "write" });
  const contactsOnly = oauthAuthInfo(["responses:read", "audience:read"], {
    responses: "read",
    contacts: "read",
  });
  const withAudience = oauthAuthInfo(["responses:read", "audience:read"], {
    responses: "read",
    contacts: "read",
    contactAttributes: "read",
  });

  const callerContext = (callerAuth: unknown) =>
    ({ http: { authInfo: callerAuth }, mcpReq: { method: "tools/call" } }) as never;

  const getAs = async (callerAuth: unknown) => {
    vi.mocked(getV3Response).mockResolvedValue(successResponse(resource, { requestId: "req_tool" }));
    const result = await call("get_response", { responseId: RESPONSE_ID }, callerContext(callerAuth));
    return (result.structuredContent as { data: unknown }).data;
  };

  test("get_response keeps the contact id and the tags, and nulls only the userId", async () => {
    expect(await getAs(responsesOnly)).toEqual({ ...resource, contact: { ...contact, userId: null } });
  });

  test("Contacts: Read alone is not enough for the userId: it is a contact attribute", async () => {
    expect(await getAs(contactsOnly)).toEqual({ ...resource, contact: { ...contact, userId: null } });
  });

  test("Contacts and Contact attributes at Read get the response untouched", async () => {
    expect(await getAs(withAudience)).toEqual(resource);
  });

  test("list_responses keeps each item's tags under Responses: Read alone", async () => {
    vi.mocked(listV3Responses).mockResolvedValue(
      successListResponse([listItem], { limit: 20, nextCursor: null }, { requestId: "req_tool" })
    );
    const result = await call(
      "list_responses",
      { workspaceId: WORKSPACE_ID, limit: 20 },
      callerContext(responsesOnly)
    );
    expect((result.structuredContent as { data: unknown[] }).data).toEqual([listItem]);
  });

  // An upgraded client wrote tags before grants (story 40): Responses: Write still does.
  test("create_response and update_response set tags under Responses: Write, and redact only the userId", async () => {
    vi.mocked(createV3ResponseFromRawInput).mockImplementation(() =>
      Promise.resolve(successResponse(resource, { requestId: "req_tool" }))
    );
    vi.mocked(updateV3ResponseFromRawInput).mockImplementation(() =>
      Promise.resolve(successResponse(resource, { requestId: "req_tool" }))
    );
    const redacted = { ...resource, contact: { ...contact, userId: null } };

    const created = await call(
      "create_response",
      { data: { surveyId: "clsv000000000000000000001", tags: [tags[0].id] } },
      callerContext(responsesWrite)
    );
    expect(created.isError).toBeFalsy();
    expect(created.structuredContent).toEqual({ data: redacted, requestId: "req_tool" });

    const updated = await call(
      "update_response",
      { responseId: RESPONSE_ID, data: { tags: [] } },
      callerContext(responsesWrite)
    );
    expect(updated.isError).toBeFalsy();
    expect(updated.structuredContent).toEqual({ data: redacted, requestId: "req_tool" });
    expect(updateV3ResponseFromRawInput).toHaveBeenCalledTimes(1);
  });

  // The dry run reports ids only: the contact's id and the tags it would apply, never a userId or an
  // attribute, so it needs no redaction under D1.
  test("validate_response passes the effects through, which name no userId", async () => {
    const effects = {
      language: null,
      contactId: contact.id,
      displayId: null,
      firesPipeline: true,
      countsTowardMeteredResponses: false,
      quotas: [],
    };
    vi.mocked(validateV3ResponseFromRawInput).mockResolvedValue(
      successResponse(
        { valid: true, operation: "create", invalid_params: [], effects },
        { requestId: "req_tool" }
      )
    );
    const result = await call(
      "validate_response",
      { operation: "create", data: { surveyId: "clsv000000000000000000001", contactId: contact.id } },
      callerContext(responsesWrite)
    );
    expect(JSON.stringify(result)).not.toContain("userId");
    expect((result.structuredContent as { data: { effects: unknown } }).data.effects).toEqual(effects);
  });
});

describe("withoutContactUserId", () => {
  test("leaves a response without a contact, or with a null userId, as the same object", () => {
    const anonymous = { id: "r", contact: null };
    expect(withoutContactUserId(anonymous)).toBe(anonymous);
    const unknownUser = { id: "r", contact: { id: "c", userId: null } };
    expect(withoutContactUserId(unknownUser)).toBe(unknownUser);
    expect(withoutContactUserId("not a response")).toBe("not a response");
  });
});

describe("the tools reach the operations", () => {
  test("reads pass the derived request id and the MCP instance through", async () => {
    await call("get_response", { responseId: RESPONSE_ID });

    expect(getV3Response).toHaveBeenCalledWith(
      expect.objectContaining({
        responseId: RESPONSE_ID,
        requestId: "req_tool",
        instance: "/api/mcp",
      })
    );
  });

  test("create and update hand the operation the raw document", async () => {
    await call("create_response", { data: { surveyId: "clsv000000000000000000001" } });
    expect(createV3ResponseFromRawInput).toHaveBeenCalledWith(
      expect.objectContaining({ body: { surveyId: "clsv000000000000000000001" } })
    );

    await call("update_response", { responseId: RESPONSE_ID, data: { finished: true } });
    expect(updateV3ResponseFromRawInput).toHaveBeenCalledWith(
      expect.objectContaining({ responseId: RESPONSE_ID, body: { finished: true } })
    );
  });

  test("validate passes the whole discriminated envelope", async () => {
    await call("validate_response", { operation: "create", data: { surveyId: "s" } });

    expect(validateV3ResponseFromRawInput).toHaveBeenCalledWith(
      expect.objectContaining({ body: { operation: "create", data: { surveyId: "s" } } })
    );
  });

  /** Marking Low quality is reversible (`outcome: null` restores), so it asks nothing and deletes nothing. */
  test("the outcome tool hands the operation the workspace, the ids and the outcome", async () => {
    const ids = [RESPONSE_ID, "clrs000000000000000000002"];

    const result = await call("set_responses_outcome", {
      workspaceId: WORKSPACE_ID,
      ids,
      outcome: "lowQuality",
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ data: { updated: 2 } });
    expect(batchSetV3ResponsesOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        ids,
        outcome: "lowQuality",
        requestId: "req_tool",
        instance: "/api/mcp",
      })
    );
  });
});
