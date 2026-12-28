import { aiTimeoutEnv, generateInput, generatedElement, workspaceId } from "./__mocks__/service-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { generateOrganizationAIObject } from "@/lib/ai/service";
import { prepareV3SurveyCreateInput } from "../prepare";
import { V3_AUTO_DETECTED_LANGUAGES } from "./schemas";
import {
  V3SurveyGeneratePromptError,
  V3SurveyGeneratedPayloadValidationError,
  generateV3SurveyCreatePayloadFromPrompt,
} from "./service";

describe("generateV3SurveyCreatePayloadFromPrompt", () => {
  beforeEach(() => {
    aiTimeoutEnv.multiplier = 1;
    vi.clearAllMocks();
  });

  test("formats generated payload validation errors without invalid params", () => {
    expect(new V3SurveyGeneratedPayloadValidationError([]).message).toBe(
      "Generated survey payload is invalid"
    );
  });

  test("rejects underspecified prompts before calling the AI provider", async () => {
    await expect(
      generateV3SurveyCreatePayloadFromPrompt({
        organizationId: "org_1",
        workspaceId,
        input: {
          workspaceId,
          type: "link",
          prompt: "Feedback",
        },
      })
    ).rejects.toThrow(V3SurveyGeneratePromptError);

    await expect(
      generateV3SurveyCreatePayloadFromPrompt({
        organizationId: "org_1",
        workspaceId,
        input: {
          workspaceId,
          type: "link",
          prompt: "Onboarding feedback survey",
        },
      })
    ).rejects.toThrow(V3SurveyGeneratePromptError);

    expect(generateOrganizationAIObject).not.toHaveBeenCalled();
  });

  test.each([1, 3])("validates a draft with timeout multiplier %i", async (multiplier) => {
    aiTimeoutEnv.multiplier = multiplier;
    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: {
        language: "en-US",
        name: "Onboarding Feedback",
        description: "Understand the first-run onboarding experience.",
        welcomeCard: {
          enabled: true,
          headline: "Help us improve onboarding",
          subheader: "This takes about two minutes.",
          buttonLabel: "Start",
        },
        blocks: [
          {
            name: "Onboarding experience",
            questions: [
              {
                type: "multipleChoiceSingle",
                headline: "How easy was it to get started?",
                subheader: null,
                required: true,
                placeholder: null,
                longAnswer: null,
                choices: ["Very easy", "Somewhat easy", "Difficult"],
                lowerLabel: null,
                upperLabel: null,
                scale: null,
                range: null,
              },
              {
                type: "openText",
                headline: "What was confusing or missing?",
                subheader: null,
                required: false,
                placeholder: null,
                longAnswer: true,
                choices: null,
                lowerLabel: null,
                upperLabel: null,
                scale: null,
                range: null,
              },
            ],
          },
        ],
        ending: {
          headline: "Thanks for helping us improve",
          subheader: null,
        },
      },
    } as Awaited<ReturnType<typeof generateOrganizationAIObject>>);

    const result = await generateV3SurveyCreatePayloadFromPrompt({
      organizationId: "org_1",
      workspaceId,
      input: generateInput,
    });

    expect(generateOrganizationAIObject).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org_1",
        schema: expect.anything(),
        schemaName: "FormbricksSurveyDraft",
        temperature: 0.2,
        maxOutputTokens: 8192,
        timeout: 45_000 * multiplier,
      })
    );
    const generationOptions = vi.mocked(generateOrganizationAIObject).mock.calls[0][0];
    expect(generationOptions.system).toContain(
      `Allowed survey languages: ${V3_AUTO_DETECTED_LANGUAGES.join(", ")}.`
    );
    expect(generationOptions.system).toContain("link survey draft");
    expect(generationOptions.prompt).toContain(
      `Allowed survey languages: ${V3_AUTO_DETECTED_LANGUAGES.join(", ")}.`
    );
    expect(generationOptions.prompt).toContain("Create a draft link survey");
    expect(result.payload).toMatchObject({
      workspaceId,
      type: "link",
      name: "Onboarding Feedback",
      status: "draft",
      defaultLanguage: "en-US",
      languages: [{ code: "en-US", default: true, enabled: true }],
      welcomeCard: {
        enabled: true,
        headline: { "en-US": "Help us improve onboarding" },
      },
    });
    expect(result.language).toBe("en-US");
    expect(result.payload.welcomeCard?.headline).not.toHaveProperty("default");
    expect(prepareV3SurveyCreateInput(result.payload).ok).toBe(true);
    expect(result.payload.blocks).toHaveLength(1);
    expect(result.payload.blocks[0].name).toBe("Onboarding experience");
    expect(result.payload.blocks[0].elements).toHaveLength(2);
    expect(result.payload.endings).toHaveLength(1);
    expect(result.validation).toEqual({
      valid: true,
      invalid_params: [],
      languages: [{ code: "en-US", default: true, enabled: true }],
    });
  });

  test("seeds a default app distribution when generating an app survey", async () => {
    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: {
        language: "en-US",
        name: "In-App Onboarding Feedback",
        description: null,
        welcomeCard: { enabled: false, headline: null, subheader: null, buttonLabel: null },
        blocks: [
          {
            name: "Onboarding",
            questions: [
              {
                type: "openText",
                headline: "How was your setup experience?",
                subheader: null,
                required: false,
                placeholder: null,
                longAnswer: true,
                choices: null,
                lowerLabel: null,
                upperLabel: null,
                scale: null,
                range: null,
              },
            ],
          },
        ],
        ending: { headline: "Thanks for the feedback", subheader: null },
      },
    } as Awaited<ReturnType<typeof generateOrganizationAIObject>>);

    const result = await generateV3SurveyCreatePayloadFromPrompt({
      organizationId: "org_1",
      workspaceId,
      input: {
        workspaceId,
        type: "app",
        prompt: "Create an in-app onboarding feedback survey for brand new users.",
      },
    });

    const generationOptions = vi.mocked(generateOrganizationAIObject).mock.calls[0][0];
    expect(generationOptions.system).toContain("app survey draft");

    expect(result.payload.type).toBe("app");
    expect(result.payload.distribution).toMatchObject({ displayOption: "displayOnce", triggers: [] });
    expect(result.payload).not.toHaveProperty("targeting");
    expect(result.validation.valid).toBe(true);
    expect(prepareV3SurveyCreateInput(result.payload).ok).toBe(true);
  });

  test("maps generated blocks to separate v3 create blocks", async () => {
    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: {
        language: "en-US",
        name: "Product-Market Fit Survey",
        description: "Measure fit and learn what users value most.",
        welcomeCard: {
          enabled: false,
          headline: null,
          subheader: null,
          buttonLabel: null,
        },
        blocks: [
          {
            name: "Usage context",
            questions: [
              {
                type: "multipleChoiceSingle",
                headline: "How often do you use the product?",
                subheader: null,
                required: true,
                placeholder: null,
                longAnswer: null,
                choices: ["Daily", "Weekly", "Monthly", "Rarely"],
                lowerLabel: null,
                upperLabel: null,
                scale: null,
                range: null,
              },
            ],
          },
          {
            name: "Product-market fit",
            questions: [
              {
                type: "multipleChoiceSingle",
                headline: "How would you feel if you could no longer use the product?",
                subheader: null,
                required: true,
                placeholder: null,
                longAnswer: null,
                choices: ["Very disappointed", "Somewhat disappointed", "Not disappointed"],
                lowerLabel: null,
                upperLabel: null,
                scale: null,
                range: null,
              },
            ],
          },
          {
            name: "Open feedback",
            questions: [
              {
                type: "openText",
                headline: "What would you miss most?",
                subheader: null,
                required: false,
                placeholder: "Share the features, workflows, or outcomes you rely on",
                longAnswer: true,
                choices: null,
                lowerLabel: null,
                upperLabel: null,
                scale: null,
                range: null,
              },
            ],
          },
        ],
        ending: {
          headline: "Thanks for your feedback",
          subheader: null,
        },
      },
    } as Awaited<ReturnType<typeof generateOrganizationAIObject>>);

    const result = await generateV3SurveyCreatePayloadFromPrompt({
      organizationId: "org_1",
      workspaceId,
      input: {
        ...generateInput,
        prompt:
          "Create a product-market-fit survey with separate blocks for usage context, product-market-fit score, and open-ended feedback.",
      },
    });

    expect(prepareV3SurveyCreateInput(result.payload).ok).toBe(true);
    expect(result.payload.blocks).toHaveLength(3);
    expect(result.payload.blocks.map((block) => block.name)).toEqual([
      "Usage context",
      "Product-market fit",
      "Open feedback",
    ]);
    expect(
      result.payload.blocks.flatMap((block) => block.elements.map((element) => element.id))
    ).toHaveLength(3);
  });

  test("normalizes rating-like questions into single-question blocks while preserving order", async () => {
    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: {
        language: "en-US",
        name: "Mixed Feedback Survey",
        description: null,
        welcomeCard: null,
        blocks: [
          {
            name: "Mixed feedback",
            questions: [
              generatedElement({
                type: "openText",
                headline: "What should we improve first?",
                longAnswer: true,
              }),
              generatedElement({
                type: "multipleChoiceSingle",
                headline: "Which user role best describes you?",
                choices: ["Admin", "Builder", "Viewer"],
              }),
              generatedElement({
                type: "rating",
                headline: "How would you rate onboarding?",
                scale: "number",
                range: "5",
              }),
              generatedElement({
                type: "csat",
                headline: "How satisfied are you overall?",
                scale: "number",
                range: "5",
              }),
            ],
          },
          {
            name: "Mixed feedback",
            questions: [
              generatedElement({
                type: "openText",
                headline: "What was confusing?",
                longAnswer: true,
              }),
              generatedElement({
                type: "multipleChoiceMulti",
                headline: "Which areas need attention?",
                choices: ["Docs", "Setup", "Support"],
              }),
              generatedElement({
                type: "nps",
                headline: "How likely are you to recommend us?",
              }),
            ],
          },
        ],
        ending: null,
      },
    } as Awaited<ReturnType<typeof generateOrganizationAIObject>>);

    const result = await generateV3SurveyCreatePayloadFromPrompt({
      organizationId: "org_1",
      workspaceId,
      input: generateInput,
    });

    expect(prepareV3SurveyCreateInput(result.payload).ok).toBe(true);
    expect(result.payload.blocks.map((block) => block.name)).toEqual([
      "Mixed feedback",
      "How would you rate onboarding?",
      "How satisfied are you overall?",
      "Mixed feedback",
      "How likely are you to recommend us?",
    ]);
    expect(result.payload.blocks.map((block) => block.elements.map((element) => element.type))).toEqual([
      ["openText", "multipleChoiceSingle"],
      ["rating"],
      ["csat"],
      ["openText", "multipleChoiceMulti"],
      ["nps"],
    ]);
  });

  test("splits every rating-like question in the same AI block into separate blocks", async () => {
    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: {
        language: "en-US",
        name: "Score Survey",
        description: null,
        welcomeCard: null,
        blocks: [
          {
            name: "Scores",
            questions: [
              generatedElement({
                type: "ces",
                headline: "How easy was setup?",
                scale: "number",
                range: "7",
              }),
              generatedElement({
                type: "matrix",
                headline: "Rate each setup area.",
                rows: ["Docs", "Import"],
                columns: ["Poor", "Good", "Great"],
              }),
              generatedElement({
                type: "ranking",
                headline: "Rank the improvements.",
                choices: ["Guidance", "Speed", "Integrations"],
              }),
            ],
          },
        ],
        ending: null,
      },
    } as Awaited<ReturnType<typeof generateOrganizationAIObject>>);

    const result = await generateV3SurveyCreatePayloadFromPrompt({
      organizationId: "org_1",
      workspaceId,
      input: generateInput,
    });

    expect(prepareV3SurveyCreateInput(result.payload).ok).toBe(true);
    expect(result.payload.blocks.map((block) => block.name)).toEqual([
      "How easy was setup?",
      "Rate each setup area.",
      "Rank the improvements.",
    ]);
    expect(result.payload.blocks.map((block) => block.elements.map((element) => element.type))).toEqual([
      ["ces"],
      ["matrix"],
      ["ranking"],
    ]);
  });

  test("keeps repeated non-rating questions grouped in their original block", async () => {
    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: {
        language: "en-US",
        name: "Open Feedback Survey",
        description: null,
        welcomeCard: null,
        blocks: [
          {
            name: "Open feedback",
            questions: [
              generatedElement({
                type: "openText",
                headline: "What worked well?",
                longAnswer: true,
              }),
              generatedElement({
                type: "openText",
                headline: "What should we improve?",
                longAnswer: true,
              }),
              generatedElement({
                type: "multipleChoiceSingle",
                headline: "Which plan are you on?",
                choices: ["Free", "Pro", "Enterprise"],
              }),
              generatedElement({
                type: "multipleChoiceSingle",
                headline: "How often do you use the product?",
                choices: ["Daily", "Weekly", "Monthly"],
              }),
            ],
          },
        ],
        ending: null,
      },
    } as Awaited<ReturnType<typeof generateOrganizationAIObject>>);

    const result = await generateV3SurveyCreatePayloadFromPrompt({
      organizationId: "org_1",
      workspaceId,
      input: generateInput,
    });

    expect(prepareV3SurveyCreateInput(result.payload).ok).toBe(true);
    expect(result.payload.blocks).toHaveLength(1);
    expect(result.payload.blocks[0].name).toBe("Open feedback");
    expect(result.payload.blocks[0].elements.map((element) => element.type)).toEqual([
      "openText",
      "openText",
      "multipleChoiceSingle",
      "multipleChoiceSingle",
    ]);
  });

  test("codes every generated question and answer option (ENG-6782)", async () => {
    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: {
        language: "en-US",
        name: "Coded Survey",
        description: null,
        welcomeCard: null,
        blocks: [
          {
            name: "Feedback",
            questions: [
              generatedElement({ type: "openText", headline: "What should we improve?", longAnswer: true }),
              generatedElement({
                type: "multipleChoiceSingle",
                headline: "Which plan are you on?",
                choices: ["Free", "Pro", "Enterprise"],
              }),
            ],
          },
        ],
        ending: null,
      },
    } as Awaited<ReturnType<typeof generateOrganizationAIObject>>);

    const result = await generateV3SurveyCreatePayloadFromPrompt({
      organizationId: "org_1",
      workspaceId,
      input: generateInput,
    });

    const [open, single] = result.payload.blocks[0].elements as unknown as {
      code: string;
      choices?: { code: string }[];
    }[];
    expect(open.code).toBe("q1");
    expect(single.code).toBe("q2");
    expect(single.choices?.map((choice) => choice.code)).toEqual(["1", "2", "3"]);
    expect(prepareV3SurveyCreateInput(result.payload).ok).toBe(true);
  });
});
