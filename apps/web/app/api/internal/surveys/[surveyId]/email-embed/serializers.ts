/** A survey rendered as the HTML body of an email, as an Email embed (or the Share dialog) previews and copies it. */
export type TSurveyEmailEmbedResource = {
  surveyId: string;
  /** The email body fragment with preview links, for the preview frame. It is sanitized before previewing. */
  html: string;
  /** The same fragment with links that collect responses: the code to paste into an email tool. */
  code: string;
};
