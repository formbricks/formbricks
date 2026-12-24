import { z } from "zod";
import { ZBaseStyling } from "../../types/styling";
import { ZSurveyBlocks } from "../../types/surveys/blocks";
import {
  ZSurveyEnding,
  ZSurveyMetadata,
  ZSurveyQuestion,
  ZSurveyRecaptcha,
  ZSurveyVariable,
  ZSurveyWorkspaceOverwrites,
} from "../../types/surveys/types";
import { SurveyStatus, SurveyType } from "./enums";

const ZSurveyStylingSubset = ZBaseStyling.pick({
  brandColor: true,
  inputBorderColor: true,
  cardBackgroundColor: true,
  cardBorderColor: true,
  highlightBorderColor: true,
  isDarkModeEnabled: true,
  roundness: true,
  cardArrangement: true,
  linkSurveyCardWidth: true,
  background: true,
  hideProgressBar: true,
  isLogoHidden: true,
  logo: true,
}).extend({
  roundness: z.number().nullish(),
});

const ZSurveyBase = z.object({
  id: z.cuid2().describe("The ID of the survey"),
  createdAt: z.coerce
    .date()
    .meta({
      example: "2021-01-01T00:00:00.000Z",
    })
    .describe("The date and time the survey was created"),
  updatedAt: z.coerce
    .date()
    .meta({
      example: "2021-01-01T00:00:00.000Z",
    })
    .describe("The date and time the survey was last updated"),
  name: z.string().describe("The name of the survey"),
  redirectUrl: z.url().nullable().describe("The URL to redirect to after the survey is completed"),
  type: z.enum(SurveyType).describe("The type of the survey"),
  status: z.enum(SurveyStatus).describe("The status of the survey"),
  thankYouMessage: z.string().nullable().describe("The thank you message of the survey"),
  showLanguageSwitch: z.boolean().nullable().describe("Whether to show the language switch"),
  autoSelectLanguage: z
    .boolean()
    .nullable()
    .describe(
      "Whether to open the survey in the respondent's browser language when it matches an enabled survey language"
    ),
  showThankYouMessage: z.boolean().nullable().describe("Whether to show the thank you message"),
  welcomeCard: z
    .object({
      enabled: z.boolean(),
      timeToFinish: z.boolean(),
      showResponseCount: z.boolean(),
      headline: z.record(z.string(), z.string()).optional(),
      subheader: z.record(z.string(), z.string()).optional(),
      fileUrl: z.string().optional(),
      buttonLabel: z.record(z.string(), z.string()).optional(),
      videoUrl: z.string().optional(),
    })
    .describe("The welcome card configuration"),
  displayProgressBar: z.boolean().nullable().describe("Whether to display the progress bar"),
  pin: z.string().nullable().describe("The pin of the survey"),
  createdBy: z.string().nullable().describe("The user who created the survey"),
  workspaceId: z.cuid2().describe("The workspace ID of the survey"),
  // eslint-disable-next-line typescript/no-deprecated -- the v1 API's survey shape still carries `questions`
  questions: z.array(ZSurveyQuestion).describe("The questions of the survey"),
  blocks: ZSurveyBlocks.prefault([]).describe("The blocks of the survey"),
  endings: z.array(ZSurveyEnding).prefault([]).describe("The endings of the survey"),
  hiddenFields: z
    .object({
      enabled: z.boolean(),
      fieldIds: z.array(z.string()).optional(),
    })
    .describe("Hidden fields configuration"),
  variables: z.array(ZSurveyVariable).describe("Survey variables"),
  displayOption: z
    .enum(["displayOnce", "displayMultiple", "displaySome", "respondMultiple"])
    .describe("Display options for the survey"),
  recontactDays: z.number().nullable().describe("Days before recontacting"),
  displayLimit: z.number().nullable().describe("Display limit for the survey"),
  autoClose: z.number().nullable().describe("Auto close time in seconds"),
  keepEndingCardOpen: z
    .boolean()
    .describe("Keep the ending card open until the respondent closes it instead of closing after 3 seconds"),
  autoComplete: z.number().nullable().describe("Auto complete time in seconds"),
  delay: z.number().describe("Delay before showing survey"),
  publishOn: z.coerce.date().nullable().describe("Date when the survey should be published"),
  closeOn: z.coerce.date().nullable().describe("Date when the survey should be closed"),
  surveyClosedMessage: z
    .object({
      enabled: z.boolean(),
      heading: z.string(),
      subheading: z.string(),
    })
    .nullable()
    .describe("Message shown when survey is closed"),
  segmentId: z.string().nullable().describe("ID of the segment"),
  workspaceOverwrites: ZSurveyWorkspaceOverwrites.nullable().describe("Workspace-specific overwrites"),
  styling: ZSurveyStylingSubset.nullable().describe("Survey styling configuration"),
  singleUse: z
    .object({
      enabled: z.boolean(),
      isEncrypted: z.boolean(),
    })
    .describe("Single use configuration"),
  isVerifyEmailEnabled: z.boolean().describe("Whether email verification is enabled"),
  inlineTriggers: z.array(z.any()).nullable().describe("Inline triggers configuration"),
  isBackButtonHidden: z.boolean().describe("Whether the back button is hidden"),
  isAutoProgressingEnabled: z.boolean().describe("Whether auto-progress is enabled for eligible questions"),
  recaptcha: ZSurveyRecaptcha.describe("Google reCAPTCHA configuration"),
  metadata: ZSurveyMetadata.describe("Custom link metadata for social sharing"),
  displayPercentage: z.number().nullable().describe("The display percentage of the survey"),
});

export const ZSurvey = ZSurveyBase;

export const ZSurveyWithoutQuestionType = ZSurveyBase.omit({
  questions: true,
}).extend({
  questions: z.array(z.any()).describe("The questions of the survey."),
});

ZSurvey.meta({
  id: "survey",
}).describe("A survey");
