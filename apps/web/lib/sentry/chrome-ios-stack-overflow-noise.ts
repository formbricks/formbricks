import type { ErrorEvent } from "@sentry/nextjs";

const STACK_OVERFLOW = "Maximum call stack size exceeded";

/** Chrome for iOS (`CriOS/`) and the Google app (`GSA/`), which share Chrome for iOS's page scripts. */
const CHROME_IOS_USER_AGENT = /\b(?:CriOS|GSA)\//;

// Leading segments allow a self-hosted BASE_PATH, e.g. /base/s/<surveyId>.
const LINK_SURVEY_PATH = /^(?:\/[^/]+)*\/s\/[^/]+$/;

/** A frame's path: `app:///s/abc` and `https://host/s/abc?x=1` both give `/s/abc`. */
const toPath = (filename: string): string =>
  filename
    .replace(/^app:\/\//, "")
    .replace(/^https?:\/\/[^/]+/, "")
    .split(/[?#]/)[0];

/**
 * A stack overflow that only Chrome for iOS and the Google app report on link surveys (ENG-3679, e.g.
 * FORMBRICKS-1H4): two functions calling each other, reported under the page URL instead of a script
 * file. It is not the survey focus trap, which is off on link surveys, and its line numbers fit
 * neither our surveys bundle nor the page HTML, so it is most likely a script the browser itself
 * injects. Respondents keep answering after it. It has come back on every release since 6.0.0, each
 * time as a new issue.
 *
 * Narrow on purpose: a stack overflow on any other page or browser, or one with a frame in a real
 * script file, still reports. An event with no stack keeps reporting too.
 */
export const isChromeIosLinkSurveyStackOverflow = (event: ErrorEvent): boolean => {
  const values = event.exception?.values;
  if (!values?.length) return false;

  if (!values.some((value) => value.type === "RangeError" && value.value?.includes(STACK_OVERFLOW))) {
    return false;
  }

  const userAgent = event.request?.headers?.["User-Agent"] ?? "";
  if (!CHROME_IOS_USER_AGENT.test(userAgent)) return false;

  const pagePath = event.request?.url ? toPath(event.request.url) : "";
  if (!LINK_SURVEY_PATH.test(pagePath)) return false;

  const frames = values.flatMap((value) => value.stacktrace?.frames ?? []);
  if (!frames.length) return false;

  return frames.every((frame) => toPath(frame.filename ?? frame.abs_path ?? "") === pagePath);
};
