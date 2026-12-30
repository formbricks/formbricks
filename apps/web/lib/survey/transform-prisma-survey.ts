import "server-only";
import type { TSegment } from "@formbricks/types/segment";
import { sanitizeThemeStyling } from "@formbricks/types/styling-values";
import { getDisplayIntervalDays } from "@formbricks/types/surveys/display-interval";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { withInlinedEmbeddedFields } from "@/lib/embedded-data/survey-fields";

/** The survey row as Prisma returns it, before {@link transformPrismaSurvey} reshapes it. */
type TPrismaSurveyRead = Record<string, unknown> &
  Parameters<typeof withInlinedEmbeddedFields>[0] & {
    segment?: { surveys: { id: string }[] } | null;
    styling?: Parameters<typeof sanitizeThemeStyling>[0] | null;
    displayOption?: TSurvey["displayOption"];
    displayIntervalDays?: number | null;
  };

export const transformPrismaSurvey = (surveyPrisma: TPrismaSurveyRead): TSurvey => {
  let segment: TSegment | null = null;

  if (surveyPrisma.segment) {
    // The row's segment as Prisma selected it; its relation to surveys is flattened to ids here.
    segment = {
      ...surveyPrisma.segment,
      surveys: surveyPrisma.segment.surveys.map((survey) => survey.id),
    } as TSegment;
  }

  const transformedSurvey = {
    // ENG-1837: swaps the raw `embeddedDataLinks` relation for the inlined `embeddedFields` the read
    // seam consumes, so the Prisma relation shape never leaks onto TSurvey, and derives the legacy
    // `variables` / `hiddenFields` from the same rows (ENG-2404). A no-op for surveys read through a
    // select without the join — those carry no Embedded Data at all.
    ...withInlinedEmbeddedFields(surveyPrisma),
    displayPercentage: Number(surveyPrisma.displayPercentage) || null,
    segment,
    customHeadScriptsMode: surveyPrisma.customHeadScriptsMode,
    // Theme values are not validated on write (the API accepts any string, ENG-3723), so a stored value
    // that could add CSS (ENG-2950) is dropped here, before it reaches the editor, its previews or an API
    // read. The renderer drops the same values, so nothing a respondent sees changes.
    ...(surveyPrisma.styling && { styling: sanitizeThemeStyling(surveyPrisma.styling) }),
    // Only for a select that read the days: `/environment` leaves them out, and must stay without the key.
    ...("displayIntervalDays" in surveyPrisma && {
      displayIntervalDays: getDisplayIntervalDays(surveyPrisma),
    }),
  } as TSurvey;

  return transformedSurvey;
};
