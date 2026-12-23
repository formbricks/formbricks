import {
  BASE,
  CONTACT_ID,
  ORG_ID,
  WORKSPACE_ID,
  checkedActions,
  createLink,
  mocks,
  props,
  send,
  storedContact,
} from "./__mocks__/route-setup";
import { NextRequest } from "next/server";
import { describe, expect, test } from "vitest";
import {
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  TooManyRequestsError,
  ValidationError,
} from "@formbricks/types/errors";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { MAX_CONTACT_ATTRIBUTES_PER_REQUEST } from "@/lib/constants";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { ContactIdentityTooLongError } from "@/modules/ee/contacts/lib/attributes";
import { CONTACT_IN_SHARED_DIRECTORY_ERROR_CODE } from "@/modules/ee/contacts/lib/contact-delete-errors";
import { CONTACT_ATTRIBUTE_VALUE_MAX_LENGTH } from "../schemas";
import { PUT } from "./attributes/route";
import { DELETE } from "./route";

// The workspace the page acts from: a contact belongs to a directory several workspaces may share.
const IN_WORKSPACE = `?workspaceId=${WORKSPACE_ID}`;
const remove = (headers: Record<string, string> = SAME_ORIGIN_HEADERS, query = IN_WORKSPACE) =>
  DELETE(new NextRequest(`${BASE}${query}`, { method: "DELETE", headers }), props);
const saveAttributes = (body: unknown, query = IN_WORKSPACE) =>
  PUT(send("PUT", `${BASE}/attributes${query}`, body), props);
const operationLimits = () =>
  mocks.applyRateLimit.mock.calls
    .filter(([config]) => config.namespace !== rateLimitConfigs.api.internal.namespace)
    .map(([config, identifier]) => [config.namespace, identifier]);

describe("the contact write gate, shared by every route", () => {
  test.each([
    ["DELETE", () => remove()],
    ["PUT attributes", () => saveAttributes({ attributes: { email: "ada@example.com" } })],
    ["POST personal-links", () => createLink()],
  ])("%s authorizes the request's workspace, then the budget, then the licence", async (_label, call) => {
    await call();
    expect(checkedActions()[0]).toEqual(["workspace.write", { type: "workspace", id: WORKSPACE_ID }]);
    expect(operationLimits()).toEqual([[rateLimitConfigs.actions.stateMutation.namespace, WORKSPACE_ID]]);
    expect(mocks.getIsContactsEnabled).toHaveBeenCalledWith(ORG_ID);
  });

  test("answers the uniform 403 to a caller who can't write the workspace, before the budget and licence", async () => {
    mocks.can.mockResolvedValue(false);

    const response = await remove();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(operationLimits()).toEqual([]);
    expect(mocks.getIsContactsEnabled).not.toHaveBeenCalled();
    expect(mocks.deleteContactInWorkspace).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for a workspace that doesn't exist, before authorizing", async () => {
    mocks.getOrganizationIdFromWorkspaceId.mockRejectedValue(
      new ResourceNotFoundError("workspace", WORKSPACE_ID)
    );

    const response = await remove();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(mocks.can).not.toHaveBeenCalled();
  });

  test.each([
    ["DELETE", () => remove()],
    ["PUT attributes", () => saveAttributes({ attributes: { email: "ada@example.com" } })],
  ])(
    "%s answers the uniform 403 for a contact that isn't in the workspace's directory, or doesn't exist",
    async (_label, call) => {
      mocks.getContactInWorkspace.mockResolvedValue(null);

      const response = await call();

      expect(response.status).toBe(403);
      expect((await response.json()).detail).toBe("You are not authorized to access this resource");
      expect(mocks.getContactInWorkspace).toHaveBeenCalledWith(CONTACT_ID, WORKSPACE_ID);
      expect(mocks.deleteContactInWorkspace).not.toHaveBeenCalled();
      expect(mocks.updateContactAttributes).not.toHaveBeenCalled();
    }
  );

  test.each([
    ["DELETE", () => remove(SAME_ORIGIN_HEADERS, "")],
    ["PUT attributes", () => saveAttributes({ attributes: {} }, "")],
  ])("%s answers 400 without the workspace the page acts from", async (_label, call) => {
    expect((await call()).status).toBe(400);
    expect(mocks.can).not.toHaveBeenCalled();
  });

  test("refuses where Contacts isn't licensed, with the reason, after the budget", async () => {
    mocks.getIsContactsEnabled.mockResolvedValue(false);

    const response = await remove();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("Contacts are not enabled for this organization");
    expect(operationLimits()).toHaveLength(1);
    expect(mocks.deleteContactInWorkspace).not.toHaveBeenCalled();
  });

  test("answers 429 when the workspace's write budget is spent", async () => {
    mocks.applyRateLimit.mockImplementation((config: { namespace: string }) => {
      if (config.namespace === rateLimitConfigs.actions.stateMutation.namespace) {
        return Promise.reject(
          new TooManyRequestsError("Maximum number of requests reached. Please try again later.", 60)
        );
      }
      return Promise.resolve();
    });

    expect((await remove()).status).toBe(429);
    expect(mocks.getIsContactsEnabled).not.toHaveBeenCalled();
    expect(mocks.deleteContactInWorkspace).not.toHaveBeenCalled();
  });

  test("refuses a cross-site request (CSRF)", async () => {
    expect((await remove({ "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(mocks.deleteContactInWorkspace).not.toHaveBeenCalled();
  });

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect((await remove()).status).toBe(401);
  });
});

describe("DELETE /api/internal/contacts/{contactId}", () => {
  test("deletes the contact and audits it with the deleted contact", async () => {
    const response = await remove();

    expect(response.status).toBe(204);
    expect(mocks.deleteContactInWorkspace).toHaveBeenCalledWith(CONTACT_ID, WORKSPACE_ID);
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "deleted",
        targetType: "contact",
        targetId: CONTACT_ID,
        organizationId: ORG_ID,
        status: "success",
        oldObject: storedContact,
      })
    );
  });

  test("refuses a contact other workspaces share, with the code the page translates", async () => {
    const { ContactInSharedDirectoryError } = await import("@/modules/ee/contacts/lib/contacts");
    mocks.deleteContactInWorkspace.mockRejectedValue(new ContactInSharedDirectoryError());

    const response = await remove();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe(CONTACT_IN_SHARED_DIRECTORY_ERROR_CODE);
  });

  test("answers the uniform 403 for a contact deleted meanwhile", async () => {
    mocks.deleteContactInWorkspace.mockRejectedValue(new ResourceNotFoundError("contact", CONTACT_ID));
    expect((await remove()).status).toBe(403);
  });

  test("answers another refusal with its own reason", async () => {
    mocks.deleteContactInWorkspace.mockRejectedValue(new OperationNotAllowedError("Not now"));
    expect((await (await remove()).json()).detail).toBe("Not now");
  });
});

describe("PUT /api/internal/contacts/{contactId}/attributes", () => {
  test("saves the attributes, answers the save's messages and audits the attributes as saved", async () => {
    const messages = [{ code: "email_already_exists", params: {} }];
    mocks.updateContactAttributes.mockResolvedValue({
      updatedAttributes: { email: "ada@example.com", plan: "pro" },
      messages,
    });

    const response = await saveAttributes({
      attributes: { email: "ada@example.com", plan: "pro", seats: 3 },
    });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ contactId: CONTACT_ID, messages });
    expect(mocks.updateContactAttributes).toHaveBeenCalledWith(CONTACT_ID, WORKSPACE_ID, {
      email: "ada@example.com",
      plan: "pro",
      seats: 3,
    });
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "contact",
        targetId: CONTACT_ID,
        organizationId: ORG_ID,
        status: "success",
        newObject: { contactId: CONTACT_ID, attributes: { email: "ada@example.com", plan: "pro" } },
      })
    );
  });

  test("answers no messages when everything was saved as sent", async () => {
    const response = await saveAttributes({ attributes: { email: "ada@example.com" } });
    expect((await response.json()).data.messages).toEqual([]);
  });

  test("answers the uniform 403 for a contact deleted meanwhile", async () => {
    mocks.updateContactAttributes.mockRejectedValue(new ResourceNotFoundError("contact", CONTACT_ID));

    expect((await saveAttributes({ attributes: {} })).status).toBe(403);
  });

  test("answers 422 with the service's reason for a save it can't take", async () => {
    mocks.updateContactAttributes.mockRejectedValue(new InvalidInputError("Invalid attributes"));

    const response = await saveAttributes({ attributes: { email: "ada@example.com" } });

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe("Invalid attributes");
  });

  // ENG-1744: an identity over 500 characters that isn't the contact's own is refused by the save.
  test("answers 400 with the save's reason for an overlong identity", async () => {
    mocks.updateContactAttributes.mockRejectedValue(
      new ContactIdentityTooLongError("userId must be at most 500 characters")
    );

    const response = await saveAttributes({ attributes: { userId: "u".repeat(501) } });

    expect(response.status).toBe(400);
    expect((await response.json()).detail).toBe("userId must be at most 500 characters");
  });

  // Mapped by where it was raised: any other `ValidationError` stays a server fault.
  test("answers 500 for any other validation error from the save", async () => {
    mocks.updateContactAttributes.mockRejectedValue(new ValidationError("Validation failed: stored row"));

    expect((await saveAttributes({ attributes: { plan: "pro" } })).status).toBe(500);
  });

  test.each([
    ["no attributes", {}],
    ["attributes that aren't a map", { attributes: ["email"] }],
    ["an object value", { attributes: { plan: { tier: "pro" } } }],
    ["a value past the cap", { attributes: { plan: "a".repeat(CONTACT_ATTRIBUTE_VALUE_MAX_LENGTH + 1) } }],
    ["a value with a NUL character", { attributes: { plan: "pro\u0000" } }],
    ["a key past the cap", { attributes: { ["a".repeat(256)]: "pro" } }],
    [
      "more attributes than a request may carry",
      {
        attributes: Object.fromEntries(
          Array.from({ length: MAX_CONTACT_ATTRIBUTES_PER_REQUEST + 1 }, (_, index) => [`key_${index}`, "v"])
        ),
      },
    ],
    ["an unknown key", { attributes: {}, contactId: CONTACT_ID }],
  ])("answers 400 for %s", async (_label, body) => {
    expect((await saveAttributes(body)).status).toBe(400);
    expect(mocks.updateContactAttributes).not.toHaveBeenCalled();
  });
});
