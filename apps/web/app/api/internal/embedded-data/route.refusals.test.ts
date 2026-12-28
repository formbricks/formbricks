import {
  FIELD_ID,
  ORG_ID,
  OTHER_WORKSPACE_ID,
  USAGE_ITEMS,
  WORKSPACE_ID,
  create,
  lastAudit,
  mocks,
  promote,
  remove,
  update,
} from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import {
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  TooManyRequestsError,
} from "@formbricks/types/errors";
import { EmbeddedDataInUseError, EmbeddedDataKeyConflictError } from "@/modules/embedded-data/types";

const EXISTING_ID = "clfield222222222222222222";

describe("refusals", () => {
  test("a delete blocked by surveys is a 409 naming them, and records no audit event", async () => {
    mocks.library.deleteSharedEmbeddedData.mockRejectedValue(
      new EmbeddedDataInUseError("Cannot delete a field that is used by a survey", USAGE_ITEMS)
    );
    const response = await remove();
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.detail).toBe("Cannot delete a field that is used by a survey");
    expect(body.details).toEqual({ reason: "in_use", usage: USAGE_ITEMS });
    expect(mocks.queueAuditEvent).not.toHaveBeenCalled();
  });

  test("a data type change blocked by responses is a 409 naming the surveys holding them", async () => {
    mocks.library.updateSharedEmbeddedData.mockRejectedValue(
      new EmbeddedDataInUseError("Responses already hold values of the old type", USAGE_ITEMS)
    );
    const response = await update({ dataType: "number" });

    expect(response.status).toBe(409);
    expect((await response.json()).details).toEqual({ reason: "in_use", usage: USAGE_ITEMS });
  });

  test("a promote onto a taken key is a 409 carrying the row holding it", async () => {
    mocks.library.promoteEmbeddedDataToShared.mockRejectedValue(
      new EmbeddedDataKeyConflictError(EXISTING_ID)
    );
    const response = await promote({ key: "plan_tier" });

    expect(response.status).toBe(409);
    expect((await response.json()).details).toEqual({ reason: "key_conflict", existingId: EXISTING_ID });
    expect(mocks.queueAuditEvent).not.toHaveBeenCalled();
  });

  test("a create onto a taken key is a 409 with no row to offer", async () => {
    mocks.library.createSharedEmbeddedData.mockRejectedValue(new EmbeddedDataKeyConflictError());
    const response = await create({ key: "plan_tier", name: "Plan tier", source: "ingested" });

    expect(response.status).toBe(409);
    expect((await response.json()).details).toEqual({ reason: "key_conflict", existingId: null });
  });

  test("an input the service refuses is a 400 with its message, and is audited as a failure", async () => {
    mocks.library.createSharedEmbeddedData.mockRejectedValue(
      new InvalidInputError("Key matches the name of a reserved field")
    );
    const response = await create({ key: "userId", name: "User", source: "ingested" });

    expect(response.status).toBe(400);
    expect((await response.json()).detail).toBe("Key matches the name of a reserved field");
    expect(lastAudit()).toMatchObject({ status: "failure" });
  });

  test("a create naming a survey is a 400: a library field belongs to no survey", async () => {
    const response = await create({
      key: "plan_tier",
      name: "Plan tier",
      source: "ingested",
      surveyId: "clsurv1111111111111111111",
    });

    expect(response.status).toBe(400);
    expect(mocks.library.createSharedEmbeddedData).not.toHaveBeenCalled();
  });

  test("a promote carrying anything but the key and description is a 400", async () => {
    const response = await promote({ key: "plan_tier", workspaceId: OTHER_WORKSPACE_ID });

    expect(response.status).toBe(400);
    expect(mocks.library.promoteEmbeddedDataToShared).not.toHaveBeenCalled();
  });

  test("a promote with a description over 1000 characters is a 400, like create and update", async () => {
    const response = await promote({ key: "plan_tier", description: "d".repeat(1001) });

    expect(response.status).toBe(400);
    expect(mocks.library.promoteEmbeddedDataToShared).not.toHaveBeenCalled();
  });

  test("an unexpected failure is a 500 that relays nothing, audited as a failure", async () => {
    mocks.library.createSharedEmbeddedData.mockRejectedValue(new Error("connection to db-7.internal lost"));
    const response = await create({ key: "plan_tier", name: "Plan tier", source: "ingested" });

    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("db-7.internal");
    expect(lastAudit()).toMatchObject({ action: "created", status: "failure", organizationId: ORG_ID });
  });

  test("a write during an online upgrade is a 503 saying so", async () => {
    mocks.library.updateSharedEmbeddedData.mockRejectedValue(
      new OperationNotAllowedError("This change is unavailable until the online upgrade completes")
    );
    const response = await update({ name: "Renamed" });

    expect(response.status).toBe(503);
    expect((await response.json()).detail).toBe(
      "This change is unavailable until the online upgrade completes"
    );
  });

  test("a row deleted mid-request answers the same 403 as one the caller can't reach", async () => {
    mocks.library.updateSharedEmbeddedData.mockRejectedValue(
      new ResourceNotFoundError("embeddedData", FIELD_ID)
    );
    expect((await update({ name: "Renamed" })).status).toBe(403);
  });

  test("the per-workspace write budget answers 429", async () => {
    mocks.applyRateLimit.mockRejectedValue(new TooManyRequestsError("Rate limit exceeded", 30));
    expect((await update({ name: "Renamed" })).status).toBe(429);
    expect(mocks.library.updateSharedEmbeddedData).not.toHaveBeenCalled();
  });

  test.each([
    ["a key change, which is immutable", () => update({ key: "other" })],
    ["a source change, which is immutable", () => update({ source: "computed" })],
    ["a create without a source", () => create({ key: "plan_tier", name: "Plan tier" })],
    ["a malformed workspace id", () => create({ key: "k", name: "n", source: "ingested" }, "not a cuid")],
    ["a malformed field id", () => remove("not a cuid")],
  ])("answers 400 for %s", async (_label, send) => {
    expect((await send()).status).toBe(400);
    expect(mocks.library.updateSharedEmbeddedData).not.toHaveBeenCalled();
    expect(mocks.library.createSharedEmbeddedData).not.toHaveBeenCalled();
    expect(mocks.library.deleteSharedEmbeddedData).not.toHaveBeenCalled();
  });

  test("refuses cross-site writes (CSRF)", async () => {
    const crossSite = { headers: { "sec-fetch-site": "cross-site" } };
    expect((await create({ key: "k", name: "n", source: "ingested" }, WORKSPACE_ID, crossSite)).status).toBe(
      403
    );
    expect((await remove(FIELD_ID, crossSite)).status).toBe(403);
    expect(mocks.library.createSharedEmbeddedData).not.toHaveBeenCalled();
    expect(mocks.library.deleteSharedEmbeddedData).not.toHaveBeenCalled();
  });
});
