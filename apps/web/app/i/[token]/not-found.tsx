import { SurveyInactive } from "@/modules/survey/link/components/survey-inactive";

/**
 * An invite link whose token is malformed or matches no invite (spec 5.1, row 1): the generic "link invalid"
 * screen with its invite line, without the workspace's branding, which an unknown token can't name. A 404.
 */
export default function NotFound() {
  return <SurveyInactive status="invite link invalid" />;
}
