import { createId } from "@paralleldrive/cuid2";
import { prisma } from "@formbricks/database";
import type { SurveyUncheckedCreateInput } from "@formbricks/database/prisma";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { seedPublishedSurvey } from "./seed";

/**
 * The survey a preview link is reviewed on: three questions, two of them required, a rule that jumps over
 * the second one, and three languages. German is on for respondents and its last question isn't translated
 * yet; Portuguese is off for them. The survey's own language switch is off.
 */
export const REVIEW_SURVEY = {
  arrival: {
    en: "How did your order arrive?",
    de: "Wie kam Ihre Bestellung an?",
    pt: "Como chegou a encomenda?",
  },
  onTime: { en: "On time", de: "Pünktlich", pt: "A tempo" },
  late: { en: "Late", de: "Verspätet", pt: "Atrasada" },
  reason: { en: "What went wrong?", de: "Was ist schiefgelaufen?", pt: "O que correu mal?" },
  /** Without a German translation, so German shows the English text. */
  rating: { en: "How would you rate the delivery?", pt: "Como avalia a entrega?" },
  ending: {
    en: "Thank you for your feedback!",
    de: "Danke für Ihr Feedback!",
    pt: "Obrigado pelo seu feedback!",
  },
} as const;

type TTexts = { en: string; de?: string; pt?: string };

const text = ({ en, de = "", pt = "" }: TTexts) => ({ default: en, "de-DE": de, "pt-PT": pt });

const buildReviewBlocks = (): TSurveyBlock[] => {
  const [arrival, onTime, late, reasonBlock, ratingBlock] = Array.from({ length: 5 }, () => createId());
  return [
    {
      id: createId(),
      name: "Arrival",
      elements: [
        {
          id: arrival,
          type: "multipleChoiceSingle",
          headline: text(REVIEW_SURVEY.arrival),
          required: true,
          shuffleOption: "none",
          choices: [
            { id: onTime, label: text(REVIEW_SURVEY.onTime) },
            { id: late, label: text(REVIEW_SURVEY.late) },
          ],
        },
      ],
      logic: [
        {
          id: createId(),
          conditions: {
            id: createId(),
            connector: "and",
            conditions: [
              {
                id: createId(),
                leftOperand: { type: "element", value: arrival },
                operator: "equals",
                rightOperand: { type: "static", value: onTime },
              },
            ],
          },
          actions: [{ id: createId(), objective: "jumpToBlock", target: ratingBlock }],
        },
      ],
    },
    {
      id: reasonBlock,
      name: "Reason",
      elements: [
        {
          id: createId(),
          type: "openText",
          headline: text(REVIEW_SURVEY.reason),
          required: true,
          inputType: "text",
          charLimit: { enabled: false },
        },
      ],
    },
    {
      id: ratingBlock,
      name: "Rating",
      elements: [
        {
          id: createId(),
          type: "rating",
          headline: text(REVIEW_SURVEY.rating),
          required: false,
          scale: "star",
          range: 5,
        },
      ],
    },
  ] as unknown as TSurveyBlock[];
};

/** Seeds {@link REVIEW_SURVEY}, a draft link survey unless told otherwise, and returns its ID. */
export const seedReviewSurvey = async ({
  workspaceId,
  userId,
  name = "Delivery feedback",
  type = "link",
  status = "draft",
  data = {},
}: {
  workspaceId: string;
  userId: string;
  name?: string;
  type?: "link" | "app";
  status?: "draft" | "inProgress" | "paused" | "completed";
  data?: Partial<
    Pick<
      SurveyUncheckedCreateInput,
      | "pin"
      | "singleUse"
      | "archivedAt"
      | "publishOn"
      | "styling"
      | "workspaceOverwrites"
      | "isVerifyEmailEnabled"
    >
  >;
}): Promise<string> => {
  const { id } = await seedPublishedSurvey({
    workspaceId,
    userId,
    name,
    type,
    status,
    elements: "none",
    data: {
      blocks: buildReviewBlocks(),
      endings: [{ id: createId(), type: "endScreen", headline: text(REVIEW_SURVEY.ending) }],
      showLanguageSwitch: false,
      ...data,
    },
  });
  const languages = [
    { code: "en-US", default: true, enabled: true },
    { code: "de-DE", default: false, enabled: true },
    { code: "pt-PT", default: false, enabled: false },
  ];
  for (const { code, ...flags } of languages) {
    const language = await prisma.language.upsert({
      where: { workspaceId_code: { workspaceId, code } },
      create: { workspaceId, code },
      update: {},
      select: { id: true },
    });
    await prisma.surveyLanguage.create({ data: { surveyId: id, languageId: language.id, ...flags } });
  }
  return id;
};
