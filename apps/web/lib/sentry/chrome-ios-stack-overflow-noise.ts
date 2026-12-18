import type { ErrorEvent } from "@sentry/nextjs";

// The whole message; WebKit ends it with a period.
const STACK_OVERFLOW = /^Maximum call stack size exceeded\.?$/;

/** Chrome for iOS (`CriOS/`) and the Google app (`GSA/`), which share Chrome for iOS's page scripts. */
const CHROME_IOS_USER_AGENT = /\b(?:CriOS|GSA)\//;

// Leading segments allow a self-hosted BASE_PATH, e.g. /base/s/<surveyId>.
const LINK_SURVEY_PATH = /^(?:\/[^/]+)*(\/s\/[^/]+)$/;

const parseUrl = (url: string): URL | null => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};

/**
 * Whether a frame sits on the survey page itself. The SDK turns `<origin>/<base path>/s/abc` into
 * `app:///s/abc` (origin and base path gone), so an `app://` frame may match either the full page path
 * or just `/s/<id>`. A frame that still has its raw URL must also share the page's origin.
 */
const isOnPage = (filename: string, page: URL, surveyPath: string): boolean => {
  if (filename.startsWith("app://")) {
    const path = filename.slice("app://".length).split(/[?#]/)[0];
    return path === page.pathname || path === surveyPath;
  }
  const frameUrl = parseUrl(filename);
  return frameUrl?.origin === page.origin && frameUrl.pathname === page.pathname;
};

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

  // Every value must be the overflow: dropping the event drops all of its values.
  if (!values.every((value) => value.type === "RangeError" && STACK_OVERFLOW.test(value.value ?? ""))) {
    return false;
  }

  const userAgent = event.request?.headers?.["User-Agent"] ?? "";
  if (!CHROME_IOS_USER_AGENT.test(userAgent)) return false;

  const page = parseUrl(event.request?.url ?? "");
  const surveyPath = page ? LINK_SURVEY_PATH.exec(page.pathname)?.[1] : undefined;
  if (!page || !surveyPath) return false;

  const frames = values.flatMap((value) => value.stacktrace?.frames ?? []);
  if (!frames.length) return false;

  return frames.every((frame) => isOnPage(frame.filename ?? frame.abs_path ?? "", page, surveyPath));
};
