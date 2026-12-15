import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import { selectPublicSurveyEmbeddedDataLinks } from "@/lib/embedded-data/survey-fields";

/** What the SDKs read of an app survey: the one select both survey queries in `data.ts` use. */
export const appSurveySelect = {
  id: true,
  welcomeCard: true,
  // `name` deliberately not selected — internal label not needed by the
  // SDK and replaced with a fixed placeholder in `app-survey-data.ts` so older SDKs that
  // decoded `Survey.name` as a required field keep working.
  questions: true,
  blocks: true,
  type: true,
  showLanguageSwitch: true,
  autoSelectLanguage: true,
  languages: {
    select: {
      default: true,
      enabled: true,
      language: {
        select: {
          id: true,
          code: true,
          alias: true,
          createdAt: true,
          updatedAt: true,
          workspaceId: true,
        },
      },
    },
  },
  endings: true,
  autoClose: true,
  keepEndingCardOpen: true,
  styling: true,
  status: true,
  recaptcha: true,
  // Only need to know if any filters exist so we can compute
  // `hasFilters`. Real filter values, segment title/description, and
  // surveys-list relation are never exposed to clients.
  segment: {
    select: {
      id: true,
      filters: true,
    },
  },
  recontactDays: true,
  displayLimit: true,
  displayOption: true,
  // ENG-1837: the definitions the SDK-rendered survey's recall and logic engines resolve
  // through. ENG-2404: also what `transformPrismaSurvey` derives the legacy `variables` /
  // `hiddenFields` from, which deployed SDK bundles still read (ENG-1838).
  embeddedDataLinks: selectPublicSurveyEmbeddedDataLinks,
  isBackButtonHidden: true,
  isAutoProgressingEnabled: true,
  triggers: {
    select: {
      actionClass: {
        select: {
          name: true,
        },
      },
    },
  },
  displayPercentage: true,
  delay: true,
  // Checked in the browser when a trigger fires (ENG-3926). Public: the payload is.
  showConditions: true,
  startLogic: true,
  workspaceOverwrites: true,
  // Stored survey custom CSS — see the workspace's default kit in `data.ts`. Replaced by compiled output.
  customCss: true,
  // The survey's brand kit (ADR-0067): its theme is what `resolvedStyling` starts from, its lock
  // decides whether the survey's own styling and CSS apply, and its CSS is the one the survey renders.
  // Never sent as is: the stored CSS carries the editable source.
  brandKit: { select: { id: true, styling: true, customCss: true } },
} satisfies Prisma.SurveySelect;
