import type { TSurvey, TSurveyStyling } from "@formbricks/types/surveys/types";

/**
 * The survey's styling after the styling form changed. The form mutates its nested values
 * (`brandColor.light`) in place, so they are copied: shared by reference, an earlier undo snapshot
 * would change along with the form and a color edit would never become its own step.
 */
export const withFormStyling = (survey: TSurvey, formValues: unknown): TSurvey => ({
  ...survey,
  styling: {
    ...survey.styling,
    ...(structuredClone(formValues) as TSurveyStyling),
  },
});
