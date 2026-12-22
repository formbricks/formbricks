import {
  type TLanguageUpsertArgs,
  type TLanguageUpsertReturn,
  WORKSPACE_FACTS,
  createBody,
  createdSurvey,
  rawCreateBody,
  workspaceId,
} from "./__mocks__/create-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { DEFAULT_ENDING_CARD_BUTTON_LINK } from "@/lib/survey/default-ending-card";
import { createSurvey, getSurveyWithCustomCss } from "@/lib/survey/service";
import { resolveSurveyCreationFacts } from "@/lib/survey/visibility/creation";
import { assertCanUseBrandKit } from "@/modules/brand-kits/lib/authorization";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import { V3SurveyCreatePermissionError, createV3Survey } from "./create";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import { ZV3CreateSurveyBody, ZV3CreateSurveyDocumentInput } from "./schemas";
import { resolveV3ContactsEntitlement } from "./targeting";

const withCtaButtonUrl = (buttonUrl: string) => ({
  ...rawCreateBody,
  blocks: [
    {
      ...rawCreateBody.blocks[0],
      elements: [
        {
          id: "cta",
          type: "cta",
          headline: { "en-US": "Continue", "de-DE": "Weiter" },
          required: false,
          buttonExternal: true,
          buttonUrl,
          ctaButtonLabel: { "en-US": "Open", "de-DE": "\u00d6ffnen" },
        },
      ],
    },
  ],
});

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

  describe("brand kit (ENG-7670)", () => {
    const session = {
      user: { id: "user_1", email: "user@example.com", name: "User" },
      expires: "2026-05-01",
    };
    const brandKitId = "clkit00000000000000000002";

    test("starts the survey with a kit usable in the workspace", async () => {
      await createV3Survey({ ...createBody, brandKitId }, session, "req_1", "org_1");

      expect(assertCanUseBrandKit).toHaveBeenCalledWith({
        actor: { type: "user", id: "user_1" },
        brandKitId,
        workspaceId,
      });
      expect(createSurvey).toHaveBeenCalledWith(
        workspaceId,
        expect.anything(),
        expect.objectContaining({ brandKitId })
      );
    });

    // ENG-7661: a kit answers 403/404 as other resources do, not 422.
    test.each([
      ["not available in the workspace", new AuthorizationError("not available"), "not_available"],
      ["unknown or of another organization", new ResourceNotFoundError("BrandKit", brandKitId), "not_found"],
    ])("a kit %s is refused as not usable, and nothing is created", async (_case, error, reason) => {
      vi.mocked(assertCanUseBrandKit).mockRejectedValue(error);

      await expect(
        createV3Survey({ ...createBody, brandKitId }, session, "req_1", "org_1")
      ).rejects.toMatchObject({ name: "BrandKitNotUsableError", reason, brandKitId });
      expect(createSurvey).not.toHaveBeenCalled();
    });

    test("without a kit the survey takes the Workspace default kit", async () => {
      await createV3Survey(createBody, session, "req_1", "org_1");

      expect(assertCanUseBrandKit).not.toHaveBeenCalled();
      expect(vi.mocked(createSurvey).mock.calls[0]?.[2]).not.toHaveProperty("brandKitId");
    });

    test("a Formbricks file's survey document refuses brandKitId", () => {
      const { workspaceId: _workspaceId, metadata: _metadata, ...document } = rawCreateBody;
      expect(ZV3CreateSurveyDocumentInput.safeParse(document).success).toBe(true);

      const parsed = ZV3CreateSurveyDocumentInput.safeParse({ ...document, brandKitId });

      expect(parsed.success).toBe(false);
    });
  });

  test("maps the public v3 body to the internal create payload", async () => {
    await createV3Survey(
      createBody,
      {
        user: { id: "user_1", email: "user@example.com", name: "User" },
        expires: "2026-05-01",
      },
      "req_1",
      "org_1"
    );

    expect(prisma.language.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId_code: { workspaceId, code: "en-US" } },
        create: { workspaceId, code: "en-US", alias: null },
      })
    );
    expect(prisma.language.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId_code: { workspaceId, code: "de-DE" } },
        create: { workspaceId, code: "de-DE", alias: null },
      })
    );
    expect(createSurvey).toHaveBeenCalledWith(
      workspaceId,
      expect.objectContaining({
        name: "Product Feedback",
        type: "link",
        status: "draft",
        createdBy: "user_1",
        questions: [],
        metadata: expect.objectContaining({
          cx_operation: "enterprise_onboarding",
          title: { default: "Product Feedback", "de-DE": "Produktfeedback" },
        }),
        blocks: [
          expect.objectContaining({
            elements: [
              expect.objectContaining({
                headline: {
                  default: "What should we improve?",
                  "de-DE": "Was sollen wir verbessern?",
                },
              }),
            ],
          }),
        ],
        languages: [
          expect.objectContaining({ default: true, enabled: true }),
          expect.objectContaining({ default: false, enabled: true }),
        ],
      }),
      {
        creationFacts: WORKSPACE_FACTS,
        privateSegmentFilters: [],
        customCss: null,
        targetingActor: expect.anything(),
      }
    );
    expect(getOrganizationByWorkspaceId).not.toHaveBeenCalled();
    expect(getExternalUrlsPermission).not.toHaveBeenCalled();
  });

  test("persists the language settings from the body", async () => {
    await createV3Survey(
      { ...createBody, showLanguageSwitch: true, autoSelectLanguage: true },
      { user: { id: "user_1", email: "user@example.com", name: "User" }, expires: "2026-05-01" },
      "req_1",
      "org_1"
    );

    expect(createSurvey).toHaveBeenCalledWith(
      workspaceId,
      expect.objectContaining({ showLanguageSwitch: true, autoSelectLanguage: true }),
      expect.anything()
    );
  });

  test("keeps createdBy null for API key calls and honors explicit disabled languages", async () => {
    const body = ZV3CreateSurveyBody.parse({
      ...rawCreateBody,
      languages: [
        { code: "de-DE", enabled: true },
        { code: "fr-FR", enabled: false },
      ],
      metadata: {
        ...rawCreateBody.metadata,
        title: {
          ...rawCreateBody.metadata.title,
          "fr-FR": "Commentaires produit",
        },
      },
      blocks: [
        {
          ...rawCreateBody.blocks[0],
          elements: [
            {
              ...rawCreateBody.blocks[0].elements[0],
              headline: {
                ...rawCreateBody.blocks[0].elements[0].headline,
                "fr-FR": "Que devons-nous améliorer ?",
              },
            },
          ],
        },
      ],
    });

    await createV3Survey(
      body,
      {
        type: "apiKey",
        apiKeyId: "key_1",
        organizationId: "org_1",
        organizationAccess: { accessControl: { read: true, write: true } },
        workspacePermissions: [],
      },
      "req_2"
    );

    expect(createSurvey).toHaveBeenCalledWith(
      workspaceId,
      expect.objectContaining({
        createdBy: null,
        languages: expect.arrayContaining([
          expect.objectContaining({ language: expect.objectContaining({ code: "fr-FR" }), enabled: false }),
        ]),
      }),
      {
        creationFacts: WORKSPACE_FACTS,
        privateSegmentFilters: [],
        customCss: null,
        targetingActor: expect.anything(),
      }
    );
  });

  test("rejects invalid media URLs before creating the survey", async () => {
    const body = ZV3CreateSurveyBody.parse({
      ...rawCreateBody,
      blocks: [
        {
          ...rawCreateBody.blocks[0],
          elements: [
            {
              ...rawCreateBody.blocks[0].elements[0],
              videoUrl: "https://evil.example.com/not-a-video",
            },
          ],
        },
      ],
    });

    await expect(createV3Survey(body, null, "req_media")).rejects.toThrow(V3SurveyReferenceValidationError);
    expect(createSurvey).not.toHaveBeenCalled();
    expect(prisma.language.upsert).not.toHaveBeenCalled();
  });

  test("rejects external CTA buttons when the organization does not have external URL permission", async () => {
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

    await expect(createV3Survey(body, null, "req_3")).rejects.toThrow(V3SurveyCreatePermissionError);
    expect(createSurvey).not.toHaveBeenCalled();
  });

  test("creates a survey with the default ending-card CTA without external URL permission", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);
    const body = ZV3CreateSurveyBody.parse({
      ...rawCreateBody,
      endings: [
        {
          id: "clen1234567890123456789012",
          type: "endScreen",
          headline: { "en-US": "Thanks", "de-DE": "Danke" },
          buttonLabel: { "en-US": "Create your own survey", "de-DE": "Eigene Umfrage erstellen" },
          buttonLink: DEFAULT_ENDING_CARD_BUTTON_LINK,
        },
      ],
    });

    await createV3Survey(body, null, "req_default_cta");

    expect(getExternalUrlsPermission).not.toHaveBeenCalled();
    expect(createSurvey).toHaveBeenCalledWith(
      workspaceId,
      expect.objectContaining({
        endings: [expect.objectContaining({ buttonLink: DEFAULT_ENDING_CARD_BUTTON_LINK })],
      }),
      expect.anything()
    );
  });

  // ENG-3891: the editor only offers links in rich text when the plan allows external URLs, so the
  // API must gate an `<a href>` in a rich-text field the same way it gates CTA buttons and endings.
  describe("links in rich text", () => {
    const LINK = '<p>Read our <a href="https://example.com/terms" target="_blank">terms</a></p>';

    const withElement = (element: Record<string, unknown>) =>
      ZV3CreateSurveyBody.parse({
        ...rawCreateBody,
        blocks: [
          {
            ...rawCreateBody.blocks[0],
            elements: [{ ...rawCreateBody.blocks[0].elements[0], ...element }],
          },
        ],
      });

    test.each([
      ["an element headline", withElement({ headline: { "en-US": LINK, "de-DE": "Bedingungen" } })],
      [
        "an element subheader in a non-default language",
        withElement({ subheader: { "en-US": "<p>Terms</p>", "de-DE": LINK } }),
      ],
      [
        "an <a/href> that the renderer still shows as a link",
        withElement({
          headline: { "en-US": '<p><a/href="https://example.com">x</a></p>', "de-DE": "Bedingungen" },
        }),
      ],
      [
        "an href the renderer joins by removing a style attribute",
        withElement({
          headline: {
            "en-US": '<p><a hr style="x"ef="https://example.com">x</a></p>',
            "de-DE": "Bedingungen",
          },
        }),
      ],
      [
        "a date element's html",
        withElement({ type: "date", format: "M-d-y", html: { "en-US": LINK, "de-DE": LINK } }),
      ],
      [
        "the welcome card",
        ZV3CreateSurveyBody.parse({
          ...rawCreateBody,
          welcomeCard: {
            enabled: true,
            headline: { "en-US": "Welcome", "de-DE": "Willkommen" },
            subheader: { "en-US": LINK, "de-DE": "Bedingungen" },
          },
        }),
      ],
      [
        "an ending card",
        ZV3CreateSurveyBody.parse({
          ...rawCreateBody,
          endings: [
            {
              id: "clen1234567890123456789012",
              type: "endScreen",
              headline: { "en-US": "Thanks", "de-DE": "Danke" },
              subheader: { "en-US": LINK, "de-DE": LINK },
            },
          ],
        }),
      ],
    ])("rejects a link in %s without external URL permission", async (_field, body) => {
      vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);

      await expect(createV3Survey(body, null, "req_rich_text_link")).rejects.toThrow(
        V3SurveyCreatePermissionError
      );
      expect(getExternalUrlsPermission).toHaveBeenCalledWith("org_1");
      expect(createSurvey).not.toHaveBeenCalled();
    });

    test("creates a survey with a rich-text link when the organization has external URL permission", async () => {
      vi.mocked(getExternalUrlsPermission).mockResolvedValue(true);

      await createV3Survey(
        withElement({ headline: { "en-US": LINK, "de-DE": "Bedingungen" } }),
        null,
        "req_rich_text_link_allowed"
      );

      expect(getExternalUrlsPermission).toHaveBeenCalledWith("org_1");
      expect(createSurvey).toHaveBeenCalled();
    });

    test("lets an import keep a rich-text link but still gates its external CTA buttons", async () => {
      vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);
      const options = { skipRichTextLinkPermissionCheck: true };

      await createV3Survey(
        withElement({ headline: { "en-US": LINK, "de-DE": LINK } }),
        null,
        "req_import_link",
        undefined,
        options
      );
      expect(getExternalUrlsPermission).not.toHaveBeenCalled();
      expect(createSurvey).toHaveBeenCalledTimes(1);

      const withCta = withElement({
        id: "external_cta",
        type: "cta",
        headline: { "en-US": LINK, "de-DE": LINK },
        buttonExternal: true,
        buttonUrl: "https://example.com",
        ctaButtonLabel: { "en-US": "Open", "de-DE": "Öffnen" },
        required: false,
      });
      await expect(createV3Survey(withCta, null, "req_import_cta", undefined, options)).rejects.toThrow(
        V3SurveyCreatePermissionError
      );
      expect(createSurvey).toHaveBeenCalledTimes(1);
    });

    test("does not check the plan for rich text without a link", async () => {
      vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);

      await createV3Survey(
        withElement({
          headline: { "en-US": "<p><strong>Bold</strong> question</p>", "de-DE": "<p>Frage</p>" },
          subheader: { "en-US": "<p>a < b and <abbr>HTML</abbr></p>", "de-DE": "<p>Text</p>" },
        }),
        null,
        "req_rich_text_no_link"
      );

      expect(getExternalUrlsPermission).not.toHaveBeenCalled();
      expect(createSurvey).toHaveBeenCalled();
    });
  });

  // ENG-2586: the element schema and the write schema share one scheme set, so each supported scheme
  // reaches the service when properly formatted.
  test.each([
    "https://example.com",
    "http://example.com/docs",
    "mailto:support@example.com",
    "tel:+123456789",
  ])("accepts a formatted CTA buttonUrl %s", async (buttonUrl) => {
    const body = ZV3CreateSurveyBody.parse(withCtaButtonUrl(buttonUrl));

    await expect(createV3Survey(body, null, "req_cta_ok")).resolves.toBeDefined();
    expect(createSurvey).toHaveBeenCalled();
  });

  test.each([
    ["https://google", "URL must be a valid web address, like https://example.com"],
    ["tel:call-us", "tel: link must include a valid phone number"],
    ["mailto:not-an-email", "mailto: link must include a valid email address"],
  ])("rejects a malformed CTA buttonUrl %s before writing", async (buttonUrl, reason) => {
    const body = ZV3CreateSurveyBody.parse(withCtaButtonUrl(buttonUrl));

    const error = await createV3Survey(body, null, "req_cta_bad").catch((err: unknown) => err);

    expect(error).toBeInstanceOf(V3SurveyReferenceValidationError);
    expect((error as V3SurveyReferenceValidationError).invalidParams).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "blocks.0.elements.0.buttonUrl", reason })])
    );
    expect(createSurvey).not.toHaveBeenCalled();
  });
});
