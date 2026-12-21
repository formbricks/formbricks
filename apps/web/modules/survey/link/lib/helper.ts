import "server-only";
import { verifyTokenForLinkSurvey } from "@/lib/jwt";

interface emailVerificationDetails {
  status: "not-verified" | "verified" | "fishy";
  email?: string;
}

export const getEmailVerificationDetails = async (
  surveyId: string,
  token: string,
  /** The Link the page is on: a verified email holds only on the Link it was verified on. */
  link?: { id: string; isSurveyLink: boolean }
): Promise<emailVerificationDetails> => {
  if (!token) {
    return { status: "not-verified" };
  } else {
    try {
      const verifiedEmail = verifyTokenForLinkSurvey(token, surveyId, link);
      if (verifiedEmail) {
        return { status: "verified", email: verifiedEmail };
      } else {
        return { status: "fishy" };
      }
    } catch {
      return { status: "not-verified" };
    }
  }
};
