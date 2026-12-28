import { describe, expect, test } from "vitest";
import type { TIntegrationType } from "@formbricks/types/integration";
import { getIntegrationDetails } from "./utils";

describe("getIntegrationDetails", () => {
  const mockT = (key: string) => key;

  test("n8n has no in-app connection details", () => {
    expect(
      getIntegrationDetails("n8n", mockT as Parameters<typeof getIntegrationDetails>[1])
    ).toBeUndefined();
  });

  test("rejects unrecognized integrations instead of treating them like n8n", () => {
    const type = "unsupported" as TIntegrationType;
    expect(() => getIntegrationDetails(type, mockT as Parameters<typeof getIntegrationDetails>[1])).toThrow(
      "Unhandled integration type"
    );
  });

  test("returns correct details for googleSheets integration", () => {
    const details = getIntegrationDetails(
      "googleSheets",
      mockT as Parameters<typeof getIntegrationDetails>[1]
    );

    expect(details).toEqual({
      text: "workspace.integrations.google_sheets.google_sheets_integration_description",
      docsLink: "https://formbricks.com/docs/integrations/google-sheets",
      connectButtonLabel: "workspace.integrations.google_sheets.connect_with_google_sheets",
      notConfiguredText: "workspace.integrations.google_sheets.google_sheet_integration_is_not_configured",
    });
  });

  test("returns correct details for airtable integration", () => {
    const details = getIntegrationDetails("airtable", mockT as Parameters<typeof getIntegrationDetails>[1]);

    expect(details).toEqual({
      text: "workspace.integrations.airtable.airtable_integration_description",
      docsLink: "https://formbricks.com/docs/integrations/airtable",
      connectButtonLabel: "workspace.integrations.airtable.connect_with_airtable",
      notConfiguredText: "workspace.integrations.airtable.airtable_integration_is_not_configured",
    });
  });

  test("returns correct details for notion integration", () => {
    const details = getIntegrationDetails("notion", mockT as Parameters<typeof getIntegrationDetails>[1]);

    expect(details).toEqual({
      text: "workspace.integrations.notion.notion_integration_description",
      docsLink: "https://formbricks.com/docs/integrations/notion",
      connectButtonLabel: "workspace.integrations.notion.connect_with_notion",
      notConfiguredText: "workspace.integrations.notion.notion_integration_is_not_configured",
    });
  });

  test("returns correct details for slack integration", () => {
    const details = getIntegrationDetails("slack", mockT as Parameters<typeof getIntegrationDetails>[1]);

    expect(details).toEqual({
      text: "workspace.integrations.slack.slack_integration_description",
      docsLink: "https://formbricks.com/docs/integrations/slack",
      connectButtonLabel: "workspace.integrations.slack.connect_with_slack",
      notConfiguredText: "workspace.integrations.slack.slack_integration_is_not_configured",
    });
  });
});
