import { aiTimeoutEnv, generateInput, generatedElement, workspaceId } from "./__mocks__/service-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ZUserLocale } from "@formbricks/types/user";
import { generateOrganizationAIObject } from "@/lib/ai/service";
import { prepareV3SurveyCreateInput } from "../prepare";
import { type getGeneratedSurveyDraftForAISchema } from "./schemas";
import { V3SurveyGeneratedPayloadValidationError, generateV3SurveyCreatePayloadFromPrompt } from "./service";

describe("generateV3SurveyCreatePayloadFromPrompt", () => {
  beforeEach(() => {
    aiTimeoutEnv.multiplier = 1;
    vi.clearAllMocks();
  });

  const koreanDraft = (language: string) => ({
    language,
    name: "배송 만족도 설문조사",
    description: null,
    welcomeCard: { enabled: true, headline: null, subheader: null, buttonLabel: "시작하기" },
    blocks: [
      {
        name: "배송",
        questions: [
          generatedElement({
            type: "openText",
            headline: "배송에서 무엇을 개선해야 할까요?",
            longAnswer: true,
          }),
        ],
      },
    ],
    ending: { headline: "소중한 의견 감사합니다", subheader: null },
  });

  test("maps supported generated question types to v3 create elements", async () => {
    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: {
        language: "en-US",
        name: "Customer Signal Survey",
        description: null,
        welcomeCard: null,
        blocks: [
          {
            name: "Scores",
            questions: [
              generatedElement({
                type: "csat",
                headline: "How satisfied are you with the onboarding experience?",
                subheader: "Think about the first setup session.",
                lowerLabel: "Very dissatisfied",
                upperLabel: "Very satisfied",
                scale: "number",
                range: "5",
              }),
              generatedElement({
                type: "ces",
                headline: "How easy was it to complete setup?",
                scale: "number",
                range: "7",
              }),
              generatedElement({
                type: "ranking",
                headline: "Rank the improvements that matter most.",
                choices: ["Speed", "Guidance", "Integrations"],
              }),
            ],
          },
          {
            name: "Detailed feedback",
            questions: [
              generatedElement({
                type: "matrix",
                headline: "Rate each part of the onboarding experience.",
                rows: ["Setup", "Activation"],
                columns: ["Poor", "Good", "Excellent"],
              }),
              generatedElement({
                type: "date",
                headline: "When did you complete onboarding?",
              }),
              generatedElement({
                type: "nps",
                headline: "How likely are you to recommend us?",
                lowerLabel: "Not likely",
                upperLabel: "Very likely",
              }),
              generatedElement({
                type: "rating",
                headline: "How would you rate the setup guidance?",
                scale: "star",
                range: "10",
                lowerLabel: "Poor",
                upperLabel: "Excellent",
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
    const elements = result.payload.blocks.flatMap((block) => block.elements);

    expect(prepareV3SurveyCreateInput(result.payload).ok).toBe(true);
    expect(elements[0]).toMatchObject({
      type: "csat",
      subheader: { "en-US": "Think about the first setup session." },
      scale: "number",
      range: 5,
      lowerLabel: { "en-US": "Very dissatisfied" },
      upperLabel: { "en-US": "Very satisfied" },
    });
    expect(elements[1]).toMatchObject({ type: "ces", scale: "number", range: 7 });
    expect(elements[2]).toMatchObject({
      type: "ranking",
      choices: [
        { id: "choice_1", label: { "en-US": "Speed" } },
        { id: "choice_2", label: { "en-US": "Guidance" } },
        { id: "choice_3", label: { "en-US": "Integrations" } },
      ],
    });
    expect(elements[3]).toMatchObject({
      type: "matrix",
      rows: [
        { id: "row_1", label: { "en-US": "Setup" } },
        { id: "row_2", label: { "en-US": "Activation" } },
      ],
      columns: [
        { id: "column_1", label: { "en-US": "Poor" } },
        { id: "column_2", label: { "en-US": "Good" } },
        { id: "column_3", label: { "en-US": "Excellent" } },
      ],
    });
    expect(elements[4]).toMatchObject({ type: "date", format: "M-d-y" });
    expect(elements[5]).toMatchObject({
      type: "nps",
      lowerLabel: { "en-US": "Not likely" },
      upperLabel: { "en-US": "Very likely" },
    });
    expect(elements[6]).toMatchObject({
      type: "rating",
      scale: "star",
      range: 10,
      lowerLabel: { "en-US": "Poor" },
      upperLabel: { "en-US": "Excellent" },
    });
  });

  test("surfaces create payload validation failures after generating a schema-valid draft", async () => {
    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: {
        language: "en-US",
        name: "Recall Reference Survey",
        description: null,
        welcomeCard: null,
        blocks: [
          {
            name: "Invalid recall",
            questions: [
              generatedElement({
                type: "openText",
                headline: "Please explain #recall:missing_id/fallback:your answer#",
                longAnswer: true,
              }),
            ],
          },
        ],
        ending: null,
      },
    } as Awaited<ReturnType<typeof generateOrganizationAIObject>>);

    await expect(
      generateV3SurveyCreatePayloadFromPrompt({
        organizationId: "org_1",
        workspaceId,
        input: generateInput,
      })
    ).rejects.toThrow(V3SurveyGeneratedPayloadValidationError);
  });

  test("uses the generated survey language for the create payload and returns it", async () => {
    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: {
        language: "es-ES",
        name: "Encuesta de onboarding",
        description: "Entender la experiencia inicial.",
        welcomeCard: {
          enabled: false,
          headline: null,
          subheader: null,
          buttonLabel: null,
        },
        blocks: [
          {
            name: "Experiencia",
            questions: [
              {
                type: "openText",
                headline: "Que deberiamos mejorar?",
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
          headline: "Gracias por tu feedback",
          subheader: null,
        },
      },
    } as Awaited<ReturnType<typeof generateOrganizationAIObject>>);

    const result = await generateV3SurveyCreatePayloadFromPrompt({
      organizationId: "org_1",
      workspaceId,
      input: {
        ...generateInput,
        language: "es-ES",
        prompt: "Mide la experiencia de onboarding de usuarios nuevos.",
      },
    });

    expect(result.language).toBe("es-ES");
    expect(result.payload.defaultLanguage).toBe("es-ES");
    expect(result.payload.languages).toEqual([{ code: "es-ES", default: true, enabled: true }]);
    expect(result.payload.metadata.title).toEqual({ "es-ES": "Encuesta de onboarding" });
    expect(result.validation.languages).toEqual([{ code: "es-ES", default: true, enabled: true }]);
    expect(generateOrganizationAIObject).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining("Preferred survey language: es-ES"),
      })
    );
  });

  test("rejects generated survey languages outside the allowlist", async () => {
    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: {
        // A valid tag, but one the survey runtime ships no strings for.
        language: "fa-IR",
        name: "Survey non supportato",
        description: null,
        welcomeCard: null,
        blocks: [
          {
            name: "Feedback",
            questions: [
              {
                type: "openText",
                headline: "Cosa dovremmo migliorare?",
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
        ending: null,
      },
    } as Awaited<ReturnType<typeof generateOrganizationAIObject>>);

    await expect(
      generateV3SurveyCreatePayloadFromPrompt({
        organizationId: "org_1",
        workspaceId,
        input: generateInput,
      })
    ).rejects.toThrow(V3SurveyGeneratedPayloadValidationError);
  });

  test("writes the draft in a required survey language outside the dashboard locales", async () => {
    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: koreanDraft("ko-KR"),
    } as Awaited<ReturnType<typeof generateOrganizationAIObject>>);

    const result = await generateV3SurveyCreatePayloadFromPrompt({
      organizationId: "org_1",
      workspaceId,
      input: {
        ...generateInput,
        language: "en-US",
        surveyLanguage: "ko-KR",
        prompt: "Ask customers in Seoul how satisfied they are with delivery times.",
      },
    });

    expect(result.language).toBe("ko-KR");
    expect(result.payload.defaultLanguage).toBe("ko-KR");
    expect(result.payload.languages).toEqual([{ code: "ko-KR", default: true, enabled: true }]);
    expect(result.payload.metadata.title).toEqual({ "ko-KR": "배송 만족도 설문조사" });
    expect(result.payload.welcomeCard).toMatchObject({ buttonLabel: { "ko-KR": "시작하기" } });
    expect(result.payload.blocks[0].elements[0].headline).toEqual({
      "ko-KR": "배송에서 무엇을 개선해야 할까요?",
    });
    expect(result.validation.languages).toEqual([{ code: "ko-KR", default: true, enabled: true }]);

    // The English prompt must not win over the explicit choice, and the provider schema only offers
    // the one code — so a structured-output provider cannot return anything else.
    const request = vi.mocked(generateOrganizationAIObject).mock.calls[0][0];
    expect(request.system).toContain("in ko-KR, even when the user's request is written in another language");
    expect(request.system).not.toContain("same language as the user's request");
    expect(request.prompt).toContain("Required survey language: ko-KR");
    expect(request.prompt).not.toContain("Preferred survey language");
    const schema = request.schema as ReturnType<typeof getGeneratedSurveyDraftForAISchema>;
    expect(schema.safeParse(koreanDraft("ko-KR")).success).toBe(true);
    expect(schema.safeParse(koreanDraft("en-US")).success).toBe(false);
  });

  test("rejects a draft returned in another language than the required one", async () => {
    // A model without structured output can ignore the narrowed enum; relabelling its English text
    // as Korean would ship the wrong language under the right code.
    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: koreanDraft("en-US"),
    } as Awaited<ReturnType<typeof generateOrganizationAIObject>>);

    const generation = generateV3SurveyCreatePayloadFromPrompt({
      organizationId: "org_1",
      workspaceId,
      input: { ...generateInput, surveyLanguage: "ko-KR" },
    });

    await expect(generation).rejects.toThrow(V3SurveyGeneratedPayloadValidationError);
    await expect(generation).rejects.toMatchObject({
      invalidParams: [expect.objectContaining({ name: "generatedSurvey.language" })],
    });
  });

  test("only returns a language outside the dashboard locales when the caller named it", async () => {
    // A client that predates `surveyLanguage` and sends an Italian prompt must not start receiving
    // `it-IT`, a value this endpoint never emitted before. Naming it as the preferred language opts in.
    const italianDraft = {
      language: "it-IT",
      name: "Sondaggio sulle consegne",
      description: null,
      welcomeCard: null,
      blocks: [
        {
          name: "Consegne",
          questions: [
            generatedElement({
              type: "openText",
              headline: "Cosa dovremmo migliorare nelle consegne?",
              longAnswer: true,
            }),
          ],
        },
      ],
      ending: null,
    };

    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: italianDraft,
    } as Awaited<ReturnType<typeof generateOrganizationAIObject>>);
    await expect(
      generateV3SurveyCreatePayloadFromPrompt({
        organizationId: "org_1",
        workspaceId,
        input: { ...generateInput, language: "en-US" },
      })
    ).rejects.toMatchObject({
      invalidParams: [expect.objectContaining({ name: "generatedSurvey.language" })],
    });

    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: italianDraft,
    } as Awaited<ReturnType<typeof generateOrganizationAIObject>>);
    const result = await generateV3SurveyCreatePayloadFromPrompt({
      organizationId: "org_1",
      workspaceId,
      input: { ...generateInput, language: "it-IT" },
    });

    expect(result.language).toBe("it-IT");
    const request = vi.mocked(generateOrganizationAIObject).mock.calls[1][0];
    expect(request.system).toContain(
      `Allowed survey languages: ${[...ZUserLocale.options, "it-IT"].join(", ")}.`
    );
  });

  test("surfaces invalid generated objects as validation failures", async () => {
    vi.mocked(generateOrganizationAIObject).mockResolvedValueOnce({
      object: {
        language: "en-US",
        name: "Broken survey",
        description: null,
        welcomeCard: null,
        blocks: [
          {
            name: "Broken block",
            questions: [
              {
                type: "multipleChoiceSingle",
                headline: "Pick one",
                subheader: null,
                required: false,
                placeholder: null,
                longAnswer: null,
                choices: ["Only one"],
                lowerLabel: null,
                upperLabel: null,
                scale: null,
                range: null,
              },
            ],
          },
        ],
        ending: null,
      },
    } as Awaited<ReturnType<typeof generateOrganizationAIObject>>);

    await expect(
      generateV3SurveyCreatePayloadFromPrompt({
        organizationId: "org_1",
        workspaceId,
        input: generateInput,
      })
    ).rejects.toThrow(V3SurveyGeneratedPayloadValidationError);
  });
});
