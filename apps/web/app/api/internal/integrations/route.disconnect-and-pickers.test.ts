import {
  INTEGRATION_ID,
  STORED_KEY,
  USER_ID,
  WORKSPACE_ID,
  base,
  lastAudit,
  mocks,
  query,
  send,
  typeProps,
} from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import {
  AuthenticationError,
  AuthorizationError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  UnknownError,
} from "@formbricks/types/errors";
import { SlackApiError } from "@/lib/slack/errors";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { GET as CHANNELS } from "./[type]/channels/route";
import { GET as CONNECTION } from "./[type]/connection/route";
import { DELETE } from "./[type]/route";
import { GET as SPREADSHEET } from "./[type]/spreadsheets/[spreadsheetId]/route";

const remove = (type = "slack") => DELETE(send("DELETE", `${base}/${type}${query}`), typeProps(type));
const connection = (type = "googleSheets") =>
  CONNECTION(send("GET", `${base}/${type}/connection${query}`), typeProps(type));
const spreadsheet = (type = "googleSheets", id = "sheet-1") =>
  SPREADSHEET(send("GET", `${base}/${type}/spreadsheets/${id}${query}`), {
    params: Promise.resolve({ type, spreadsheetId: id }),
  });
const channels = (type = "slack") =>
  CHANNELS(send("GET", `${base}/${type}/channels${query}`), typeProps(type));
/** Every route asks for write access to the workspace named in the query, and only that one. */
const expectWorkspaceWriteChecked = () =>
  expect(mocks.assertCan).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "workspace.write", {
    type: "workspace",
    id: WORKSPACE_ID,
  });

describe("DELETE /api/internal/integrations/{type}", () => {
  test("disconnects the workspace's integration of that type, with a 204 and an audit entry", async () => {
    const response = await remove();

    expect(response.status).toBe(204);
    expect(mocks.getIntegrationByType).toHaveBeenCalledWith(WORKSPACE_ID, "slack");
    expect(mocks.deleteIntegration).toHaveBeenCalledWith(INTEGRATION_ID);
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.actions.integrationMutation, USER_ID);
    expect(lastAudit()).toMatchObject({
      action: "deleted",
      targetType: "integration",
      status: "success",
      targetId: INTEGRATION_ID,
    });
  });

  test("answers 404 when the workspace has no such integration", async () => {
    mocks.getIntegrationByType.mockResolvedValue(null);
    expect((await remove()).status).toBe(404);
    expect(mocks.deleteIntegration).not.toHaveBeenCalled();
  });

  test("refuses a caller without write access, before looking anything up", async () => {
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));
    expect((await remove()).status).toBe(403);
    expectWorkspaceWriteChecked();
    expect(mocks.getIntegrationByType).not.toHaveBeenCalled();
    expect(mocks.deleteIntegration).not.toHaveBeenCalled();
  });
});

describe("GET /api/internal/integrations/googleSheets/connection", () => {
  test.each([
    ["a working grant", () => undefined, "connected"],
    [
      "an expired grant",
      () => mocks.validateGoogleSheetsConnection.mockRejectedValue(new AuthenticationError("invalid_grant")),
      "reauthorization_required",
    ],
    ["no integration", () => mocks.getIntegrationByType.mockResolvedValue(null), "not_connected"],
  ])("reports %s", async (_label, arrange, status) => {
    arrange();
    const response = await connection();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ status });
  });

  test("refuses a caller without write access to the workspace, before reading the integration", async () => {
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));
    expect((await connection()).status).toBe(403);
    expectWorkspaceWriteChecked();
    expect(mocks.getIntegrationByType).not.toHaveBeenCalled();
    expect(mocks.validateGoogleSheetsConnection).not.toHaveBeenCalled();
  });

  test("is only for Google Sheets", async () => {
    expect((await connection("slack")).status).toBe(404);
  });
});

describe("GET /api/internal/integrations/googleSheets/spreadsheets/{spreadsheetId}", () => {
  test("reads the name with the workspace's stored integration", async () => {
    const stored = { id: INTEGRATION_ID, type: "googleSheets", config: { key: STORED_KEY } };
    mocks.getIntegrationByType.mockResolvedValue(stored);
    const response = await spreadsheet();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ id: "sheet-1", name: "Q4 feedback" });
    expect(mocks.getIntegrationByType).toHaveBeenCalledWith(WORKSPACE_ID, "googleSheets");
    expect(mocks.getSpreadsheetNameById).toHaveBeenCalledWith(stored, "sheet-1");
  });

  test.each([
    ["no integration", () => mocks.getIntegrationByType.mockResolvedValue(null), "not_connected"],
    [
      "an expired grant",
      () => mocks.getSpreadsheetNameById.mockRejectedValue(new AuthenticationError("invalid_grant")),
      "invalid_grant",
    ],
    [
      "a spreadsheet the grant can't open",
      () =>
        mocks.getSpreadsheetNameById.mockRejectedValue(
          new OperationNotAllowedError("insufficient_permission")
        ),
      "insufficient_permission",
    ],
    [
      "a grant without the Sheets scope",
      () =>
        mocks.getSpreadsheetNameById.mockRejectedValue(new OperationNotAllowedError("insufficient_scopes")),
      "insufficient_scopes",
    ],
  ])("answers 409 with the reason for %s", async (_label, arrange, reason) => {
    arrange();
    const response = await spreadsheet();

    expect(response.status).toBe(409);
    expect((await response.json()).details).toEqual({ reason });
  });

  test("refuses a caller without write access to the workspace, before reading the integration", async () => {
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));
    expect((await spreadsheet()).status).toBe(403);
    expectWorkspaceWriteChecked();
    expect(mocks.getIntegrationByType).not.toHaveBeenCalled();
    expect(mocks.getSpreadsheetNameById).not.toHaveBeenCalled();
  });

  test("answers 404 for a spreadsheet Google doesn't know", async () => {
    mocks.getSpreadsheetNameById.mockRejectedValue(new ResourceNotFoundError("Spreadsheet", "sheet-1"));
    const response = await spreadsheet();

    expect(response.status).toBe(404);
    expect((await response.json()).details).toEqual({ resource_type: "Spreadsheet", resource_id: "sheet-1" });
  });

  test("answers 500, not 502, for an error of ours", async () => {
    mocks.getSpreadsheetNameById.mockRejectedValue(new TypeError("Cannot read properties of undefined"));
    expect((await spreadsheet()).status).toBe(500);
  });

  test("answers 502 when Google fails, without relaying its text", async () => {
    mocks.getSpreadsheetNameById.mockRejectedValue(
      new UnknownError("Error while fetching spreadsheet data: boom")
    );
    const response = await spreadsheet();

    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).not.toContain("boom");
  });
});

describe("GET /api/internal/integrations/slack/channels", () => {
  test("lists the channels", async () => {
    const response = await channels();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual([{ id: "C123", name: "feedback" }]);
  });

  test.each(["invalid_auth", "missing_scope", "token_expired", "token_revoked"])(
    "asks for a reconnect when Slack answers %s",
    async (code) => {
      mocks.getSlackChannels.mockRejectedValue(new SlackApiError(code));
      const response = await channels();

      expect(response.status).toBe(409);
      expect((await response.json()).details).toEqual({ reason: "reauthorization_required" });
    }
  );

  test.each(["ratelimited", "http_503", "network_error"])(
    "answers 502 for the Slack failure %s",
    async (code) => {
      mocks.getSlackChannels.mockRejectedValue(new SlackApiError(code));
      expect((await channels()).status).toBe(502);
    }
  );

  test("answers 500, not 502, for an error of ours", async () => {
    mocks.getSlackChannels.mockRejectedValue(new TypeError("Cannot read properties of undefined"));
    expect((await channels()).status).toBe(500);
  });

  test("refuses a caller without write access to the workspace", async () => {
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));
    expect((await channels()).status).toBe(403);
    expectWorkspaceWriteChecked();
    expect(mocks.getSlackChannels).not.toHaveBeenCalled();
  });

  test("is only for Slack", async () => {
    expect((await channels("notion")).status).toBe(404);
  });
});
