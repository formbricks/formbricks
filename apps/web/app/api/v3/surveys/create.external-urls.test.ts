import {
  type TLanguageUpsertArgs,
  type TLanguageUpsertReturn,
  WORKSPACE_FACTS,
  createdSurvey,
  rawCreateBody,
  workspaceId,
} from "./__mocks__/create-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { createSurvey, getSurveyWithCustomCss } from "@/lib/survey/service";
import { resolveSurveyCreationFacts } from "@/lib/survey/visibility/creation";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import { V3SurveyCreatePermissionError, V3SurveyInputValidationError, createV3Survey } from "./create";
import { prepareV3SurveyCreateInput } from "./prepare";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import { ZV3CreateSurveyBody } from "./schemas";
import { resolveV3ContactsEntitlement } from "./targeting";

describe("createV3Survey", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(prisma.language.upsert).mockImplementation(
      (args: TLanguageUpsertArgs): TLanguageUpsertReturn => {
        const workspaceIdCode = args.where.workspaceId_code;
        if (!workspaceIdCode) {
          throw new Error("Expected workspaceId_code upsert selector");
        }

        return Promise.resolve({
          id: `cllang${workspaceIdCode.code.toLowerCase().replaceAll("-", "")}`,
          code: workspaceIdCode.code,
          alias: null,
          workspaceId: workspaceIdCode.workspaceId,
          createdAt: new Date("2026-04-21T10:00:00.000Z"),
          updatedAt: new Date("2026-04-21T10:00:00.000Z"),
        }) as TLanguageUpsertReturn;
      }
    );
    vi.mocked(createSurvey).mockResolvedValue(createdSurvey);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
      id: "org_1",
      name: "Organization",
      createdAt: new Date(),
      updatedAt: new Date(),
      billing: {
        limits: { monthly: { responses: 1000 }, workspaces: 1 },
        stripeCustomerId: null,
        usageCycleAnchor: null,
      },
      isAISmartToolsEnabled: false,
      whitelabel: undefined,
    });
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(true);
    vi.mocked(getActionClasses).mockResolvedValue([]);
    vi.mocked(resolveV3ContactsEntitlement).mockResolvedValue({
      resolvedOrganizationId: "org_1",
      isContactsEnabled: true,
    });
    vi.mocked(getSurveyWithCustomCss).mockResolvedValue(createdSurvey);
    vi.mocked(resolveSurveyCreationFacts).mockResolvedValue(WORKSPACE_FACTS);
  });

  // A blank headline is rejected either side of the new parse, and which side depends on the language
  // set rather than on the blankness. What `prepareV3SurveyCreate` catches here is the *absent* `de-DE`
  // key, since `rawCreateBody` declares `de-DE` while this headline carries only `en-US`.
  test("routes a blank headline with a missing declared locale to the earlier preparation guard", async () => {
    const body = ZV3CreateSurveyBody.parse({
      ...rawCreateBody,
      blocks: [
        {
          ...rawCreateBody.blocks[0],
          elements: [
            {
              id: "blank_headline_missing_locale",
              type: "openText",
              headline: { "en-US": "   " },
              required: true,
            },
          ],
        },
      ],
    });

    const error = await createV3Survey(body, null, "req_blank_missing_locale").catch((err: unknown) => err);

    expect(error).toBeInstanceOf(V3SurveyReferenceValidationError);
    expect(error).not.toBeInstanceOf(V3SurveyInputValidationError);
    expect(createSurvey).not.toHaveBeenCalled();
  });

  // ...and once every declared locale key is present, the blank headline reaches the new pre-write parse
  // instead. These two shapes were 500s on `main`, so they are part of what this PR fixes. Found in
  // review after an earlier version of this suite pinned only the shape above and over-generalised
  // from it.
  test.each([
    ["no languages declared", undefined, { "en-US": "   " }, { "en-US": "Product Feedback" }],
    [
      "every declared locale present and blank",
      [{ code: "de-DE", enabled: true }],
      { "en-US": "   ", "de-DE": "   " },
      { "en-US": "Product Feedback", "de-DE": "Produktfeedback" },
    ],
  ])(
    "rejects a blank headline with %s through the new pre-write parse",
    async (_label, languages, headline, title) => {
      const body = ZV3CreateSurveyBody.parse({
        ...rawCreateBody,
        languages,
        // The metadata title has to carry the same declared locales, or preparation rejects *that*
        // missing key first and the element never reaches the parse under test.
        metadata: { cx_operation: "enterprise_onboarding", title },
        blocks: [
          {
            ...rawCreateBody.blocks[0],
            elements: [{ id: "blank_headline", type: "openText", headline, required: true }],
          },
        ],
      });

      const error = await createV3Survey(body, null, "req_blank_headline").catch((err: unknown) => err);

      expect(error).toBeInstanceOf(V3SurveyInputValidationError);
      expect((error as V3SurveyInputValidationError).invalidParams).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "blocks.0.elements.0.headline" })])
      );
      expect(createSurvey).not.toHaveBeenCalled();
    }
  );

  test("a condition equal to 0 passes validate and create alike", async () => {
    const raw = {
      ...rawCreateBody,
      blocks: [
        {
          ...rawCreateBody.blocks[0],
          elements: [{ ...rawCreateBody.blocks[0].elements[0], inputType: "number" }],
          logic: [
            {
              id: "clrule12345678901234567890",
              conditions: {
                id: "clgroup1234567890123456789",
                connector: "and",
                conditions: [
                  {
                    id: "clcond12345678901234567890",
                    leftOperand: { type: "element", value: "satisfaction" },
                    operator: "equals",
                    rightOperand: { type: "static", value: 0 },
                  },
                ],
              },
              actions: [
                {
                  id: "claction123456789012345678",
                  objective: "jumpToBlock",
                  target: "clbk2234567890123456789012",
                },
              ],
            },
          ],
        },
        {
          id: "clbk2234567890123456789012",
          name: "Follow-up",
          elements: [
            {
              id: "why_zero",
              type: "openText",
              headline: { "en-US": "Why none?", "de-DE": "Warum keine?" },
              required: false,
            },
          ],
        },
      ],
    };

    expect(prepareV3SurveyCreateInput(raw).ok).toBe(true);
    await expect(
      createV3Survey(ZV3CreateSurveyBody.parse(raw), null, "req_equals_zero")
    ).resolves.toBeDefined();
    expect(createSurvey).toHaveBeenCalled();
  });

  test("rejects external CTA buttons for API-key creates without external URL permission", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);
    const body = ZV3CreateSurveyBody.parse({
      ...rawCreateBody,
      blocks: [
        {
          ...rawCreateBody.blocks[0],
          elements: [
            {
              id: "external_cta",
              type: "cta",
              headline: { "en-US": "Continue", "de-DE": "Weiter" },
              required: false,
              buttonExternal: true,
              buttonUrl: "https://example.com",
              ctaButtonLabel: { "en-US": "Open", "de-DE": "Öffnen" },
            },
          ],
        },
      ],
    });

    await expect(
      createV3Survey(
        body,
        {
          type: "apiKey",
          apiKeyId: "key_1",
          organizationId: "org_1",
          organizationAccess: { accessControl: { read: true, write: true } },
          workspacePermissions: [],
        },
        "req_api_key",
        "org_1"
      )
    ).rejects.toThrow(V3SurveyCreatePermissionError);

    expect(getOrganizationByWorkspaceId).not.toHaveBeenCalled();
    expect(getExternalUrlsPermission).toHaveBeenCalledWith("org_1");
    expect(createSurvey).not.toHaveBeenCalled();
  });

  test("rejects redirect endings when the organization does not have external URL permission", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);
    const body = ZV3CreateSurveyBody.parse({
      ...rawCreateBody,
      endings: [
        {
          id: "clen1234567890123456789012",
          type: "redirectToUrl",
          url: "https://example.com/next",
        },
      ],
    });

    await expect(createV3Survey(body, null, "req_4")).rejects.toThrow(V3SurveyCreatePermissionError);
    expect(createSurvey).not.toHaveBeenCalled();
  });

  test("rejects external URLs for session-authenticated public creates without external URL permission", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);
    const body = ZV3CreateSurveyBody.parse({
      ...rawCreateBody,
      type: "app",
      endings: [
        {
          id: "clen1234567890123456789012",
          type: "redirectToUrl",
          url: "https://example.com/next",
        },
      ],
    });

    await expect(
      createV3Survey(
        body,
        {
          user: { id: "user_1", email: "user@example.com", name: "User" },
          expires: "2026-05-01",
        },
        "req_5"
      )
    ).rejects.toThrow(V3SurveyCreatePermissionError);

    expect(getOrganizationByWorkspaceId).toHaveBeenCalledWith(workspaceId);
    expect(getExternalUrlsPermission).toHaveBeenCalledWith("org_1");
    expect(createSurvey).not.toHaveBeenCalled();
  });

  describe("typed Embedded Data (ENG-6930)", () => {
    const session = {
      user: { id: "user_1", email: "user@example.com", name: "User" },
      expires: "2026-05-01",
    };
    const npsRow = {
      id: "clnpsscore00000000000000001",
      key: "nps_score",
      name: "NPS score",
      source: "computed",
      dataType: "number",
      defaultValue: 0,
      locked: false,
    };

    test("hands the survey service its fields as rows, a library field linked by its id", async () => {
      vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([npsRow] as never);
      const body = ZV3CreateSurveyBody.parse({
        ...rawCreateBody,
        embeddedFields: [
          { key: "nps_score", storageKey: "clnpslink000000000000000001" },
          { name: "plan", source: "ingested", locked: true },
        ],
      });

      await createV3Survey(body, session, "req_ed", "org_1");

      expect(createSurvey).toHaveBeenCalledWith(
        workspaceId,
        expect.objectContaining({
          embeddedFields: [
            {
              field: {
                id: npsRow.id,
                key: "nps_score",
                name: "NPS score",
                source: "computed",
                dataType: "number",
                defaultValue: 0,
                locked: false,
              },
              link: { storageKey: "clnpslink000000000000000001" },
            },
            {
              field: {
                key: null,
                name: "plan",
                source: "ingested",
                dataType: "string",
                defaultValue: null,
                locked: true,
              },
              link: { storageKey: "plan" },
            },
          ],
          // The legacy format is derived from the fields; a library computed field answers to its key.
          variables: [{ id: "clnpslink000000000000000001", name: "nps_score", type: "number", value: 0 }],
          hiddenFields: { enabled: true, fieldIds: ["plan"] },
        }),
        expect.anything()
      );
    });

    test("refuses an unknown library key with an Embedded Data error and creates nothing", async () => {
      vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([]);
      const body = ZV3CreateSurveyBody.parse({ ...rawCreateBody, embeddedFields: [{ key: "nps_score" }] });

      await expect(createV3Survey(body, session, "req_ed")).rejects.toMatchObject({
        name: "V3SurveyEmbeddedFieldsError",
        invalidParams: [expect.objectContaining({ name: "embeddedFields.0.key" })],
      });
      expect(createSurvey).not.toHaveBeenCalled();
    });

    test("refuses disagreeing formats with an Embedded Data error", async () => {
      const body = ZV3CreateSurveyBody.parse({
        ...rawCreateBody,
        embeddedFields: [{ name: "plan", source: "ingested" }],
        hiddenFields: { enabled: true, fieldIds: ["region"] },
      });

      await expect(createV3Survey(body, session, "req_ed")).rejects.toMatchObject({
        name: "V3SurveyEmbeddedFieldsError",
      });
      expect(createSurvey).not.toHaveBeenCalled();
    });
  });

  test("create still rejects invalid v3 documents", async () => {
    const body = ZV3CreateSurveyBody.parse({
      ...rawCreateBody,
      hiddenFields: { enabled: true, fieldIds: ["utm_source"] },
      blocks: [
        {
          ...rawCreateBody.blocks[0],
          elements: [
            {
              ...rawCreateBody.blocks[0].elements[0],
              headline: { "en-US": "Tell us about #recall:missing_reference" },
            },
          ],
        },
      ],
    });

    await expect(
      createV3Survey(
        body,
        {
          user: { id: "user_1", email: "user@example.com", name: "User" },
          expires: "2026-05-01",
        },
        "req_6"
      )
    ).rejects.toThrow(V3SurveyReferenceValidationError);
    expect(createSurvey).not.toHaveBeenCalled();
  });
});
