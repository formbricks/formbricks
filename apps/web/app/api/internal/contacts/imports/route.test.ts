import {
  DIRECTORY,
  ORG_ID,
  type TBody,
  URL,
  USER_ID,
  WORKSPACE_ID,
  body,
  importedContacts,
  mocks,
  post,
  problem,
} from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import { ResourceNotFoundError, TooManyRequestsError, ValidationError } from "@formbricks/types/errors";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";

const checkedActions = () => mocks.can.mock.calls.map(([, action, resource]) => [action, resource]);
const operationLimits = () =>
  mocks.applyRateLimit.mock.calls
    .filter(([config]) => config.namespace !== rateLimitConfigs.api.internal.namespace)
    .map(([config, identifier]) => [config.namespace, identifier]);

describe("POST /api/internal/contacts/imports: authorization, in the action's order", () => {
  test("authorizes a write on the workspace, then charges its budget, then checks the licence", async () => {
    const response = await post(body());

    expect(response.status).toBe(200);
    expect(checkedActions()).toEqual([["workspace.write", { type: "workspace", id: WORKSPACE_ID }]]);
    expect(operationLimits()).toEqual([[rateLimitConfigs.actions.stateMutation.namespace, WORKSPACE_ID]]);
    expect(mocks.getIsContactsEnabled).toHaveBeenCalledWith(ORG_ID);
    expect(mocks.applyRateLimit.mock.invocationCallOrder.at(-1)).toBeLessThan(
      mocks.getIsContactsEnabled.mock.invocationCallOrder[0]
    );
    expect(mocks.can.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.applyRateLimit.mock.invocationCallOrder.at(-1) as number
    );
  });

  test("answers the uniform 403 to a caller who can't write the workspace, before the budget and licence", async () => {
    mocks.can.mockResolvedValue(false);

    const response = await post(body());

    expect(response.status).toBe(403);
    expect((await problem(response)).detail).toBe("You are not authorized to access this resource");
    expect(operationLimits()).toEqual([]);
    expect(mocks.getIsContactsEnabled).not.toHaveBeenCalled();
    expect(mocks.createContactsFromCSV).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for a workspace that doesn't exist", async () => {
    mocks.getOrganizationIdFromWorkspaceId.mockRejectedValue(
      new ResourceNotFoundError("workspace", WORKSPACE_ID)
    );

    const response = await post(body());

    expect(response.status).toBe(403);
    expect((await problem(response)).detail).toBe("You are not authorized to access this resource");
    expect(mocks.can).not.toHaveBeenCalled();
    expect(mocks.createContactsFromCSV).not.toHaveBeenCalled();
  });

  test("answers 429 when the workspace's write budget is spent, before the licence", async () => {
    mocks.applyRateLimit.mockImplementation((config: { namespace: string }) => {
      if (config.namespace === rateLimitConfigs.actions.stateMutation.namespace) {
        return Promise.reject(
          new TooManyRequestsError("Maximum number of requests reached. Please try again later.", 60)
        );
      }
      return Promise.resolve();
    });

    expect((await post(body())).status).toBe(429);
    expect(mocks.getIsContactsEnabled).not.toHaveBeenCalled();
    expect(mocks.createContactsFromCSV).not.toHaveBeenCalled();
  });

  test("answers 403 with the licence message when Contacts aren't enabled", async () => {
    mocks.getIsContactsEnabled.mockResolvedValue(false);

    const response = await post(body());

    expect(response.status).toBe(403);
    expect((await problem(response)).detail).toBe("Contacts are not enabled for this organization");
    expect(mocks.createContactsFromCSV).not.toHaveBeenCalled();
  });

  test("audits a refusal as a failure on the workspace's organization, as the action did", async () => {
    mocks.can.mockResolvedValue(false);

    await post(body());

    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "createdFromCSV",
        targetType: "contact",
        organizationId: ORG_ID,
        status: "failure",
      })
    );
  });

  test("refuses a cross-site request (CSRF)", async () => {
    expect((await post(body(), { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect(mocks.createContactsFromCSV).not.toHaveBeenCalled();
  });

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect((await post(body())).status).toBe(401);
  });
});

describe("POST /api/internal/contacts/imports: the import", () => {
  test("imports the records, answers the contacts' ids, audits them and captures contact_created", async () => {
    const sent = body({ duplicateContactsAction: "update" });

    const response = await post(sent);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: {
        contacts: importedContacts.map(({ id }) => ({ id })),
        multiMatchCount: 0,
        leftOutCounts: { email: 0, userId: 0 },
      },
    });
    expect(mocks.createContactsFromCSV).toHaveBeenCalledWith(
      sent.csvData,
      WORKSPACE_ID,
      DIRECTORY,
      "update",
      sent.attributeMap
    );
    expect(mocks.contactCount).toHaveBeenCalledWith({ where: { directoryId: DIRECTORY.id } });
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "createdFromCSV",
        targetType: "contact",
        targetId: "unknown",
        organizationId: ORG_ID,
        status: "success",
        newObject: { contacts: importedContacts },
      })
    );
    expect(mocks.capturePostHogEvent).toHaveBeenCalledWith(
      USER_ID,
      "contact_created",
      {
        organization_id: ORG_ID,
        workspace_id: WORKSPACE_ID,
        existing_contact_count: 40,
        creation_method: "import",
        import_count: 2,
      },
      { organizationId: ORG_ID, workspaceId: WORKSPACE_ID }
    );
  });

  test("answers how many records matched several contacts of the directory", async () => {
    mocks.createContactsFromCSV.mockResolvedValue({
      contacts: importedContacts,
      multiMatchCount: 3,
      leftOutCounts: { email: 0, userId: 0 },
    });

    expect((await (await post(body())).json()).data.multiMatchCount).toBe(3);
  });

  test("refuses a workspace with no contact directory with the reason, before any write", async () => {
    const { ContactDirectoryMissingError, CONTACT_DIRECTORY_MISSING_MESSAGE } =
      await import("@/modules/ee/contacts/lib/contact-directory");
    mocks.requireWorkspaceContactDirectory.mockRejectedValue(new ContactDirectoryMissingError());

    const response = await post(body());

    expect(response.status).toBe(403);
    expect((await problem(response)).detail).toBe(CONTACT_DIRECTORY_MISSING_MESSAGE);
    expect(mocks.createContactsFromCSV).not.toHaveBeenCalled();
  });

  test("answers values that don't fit their attribute's type as validationErrors, with no event", async () => {
    const validationErrors = [{ key: "age", dataType: "number", invalidValues: ["old"] }];
    mocks.createContactsFromCSV.mockResolvedValue({ validationErrors });

    const response = await post(body());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { validationErrors } });
    expect(mocks.capturePostHogEvent).not.toHaveBeenCalled();
    const [[event]] = mocks.queueAuditEvent.mock.calls;
    expect(event).toMatchObject({ action: "createdFromCSV", status: "success" });
    expect(event.newObject).toBeUndefined();
  });

  test("answers the import's own refusal (the attribute key cap) as a 422 with its message", async () => {
    const message =
      "Importing these contacts adds 6 attribute keys, past the 150 a contact directory can have";
    mocks.createContactsFromCSV.mockRejectedValue(new ValidationError(message));

    const response = await post(body());

    expect(response.status).toBe(422);
    expect((await problem(response)).detail).toBe(message);
    expect(mocks.capturePostHogEvent).not.toHaveBeenCalled();
  });

  test("lets any other failure through as a 500 without its message", async () => {
    mocks.createContactsFromCSV.mockRejectedValue(new Error("connection reset"));

    const response = await post(body());

    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("connection reset");
  });
});

describe("POST /api/internal/contacts/imports: per-record validation", () => {
  // The identity column is the directory's matching key (email or userId), so the import checks it once
  // the directory is known and refuses a bad file with 422 and its reason, before anything is written.
  test("leaves the identity column to the import, which knows the directory's matching key", async () => {
    const csvData = [{ userId: "user-1" }];
    mocks.createContactsFromCSV.mockRejectedValue(
      new ValidationError("Missing email field for one or more records")
    );

    const response = await post(body({ csvData, attributeMap: { userId: "userId" } }));

    expect(response.status).toBe(422);
    expect((await problem(response)).detail).toBe("Missing email field for one or more records");
    expect(mocks.createContactsFromCSV.mock.calls[0][0]).toEqual(csvData);
  });

  test("refuses an attribute mapped twice", async () => {
    const response = await post(body({ attributeMap: { email: "email", mail: "email" } }));

    expect(response.status).toBe(400);
    expect((await problem(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "attributeMap", reason: "Attribute map contains duplicate values" }),
    ]);
  });

  test.each([
    ["an unknown body key", body({ ...{ extra: "x" } } as Partial<TBody>), URL],
    ["an unknown duplicate action", body({ duplicateContactsAction: "merge" }), URL],
    ["an unknown query key", body(), `${URL}&extra=1`],
    ["no workspace", body(), "http://localhost/api/internal/contacts/imports"],
  ])("refuses %s with 400", async (_label, payload, url) => {
    expect((await post(payload, { url })).status).toBe(400);
    expect(mocks.createContactsFromCSV).not.toHaveBeenCalled();
  });
});
