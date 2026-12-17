import { LinkSurveyNotFound } from "@/modules/survey/link/not-found";

/**
 * An invite link whose survey is a draft, archived or not a link survey (spec 5.1, row 2): the not-found page
 * `/s/` shows for such a survey. Thrown by the `[token]` layout, so it renders here, a segment up.
 */
export default function NotFound() {
  return <LinkSurveyNotFound />;
}
