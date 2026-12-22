import { Parser } from "htmlparser2";
import type { TWorkflowRunContext } from "./context";
import {
  type TPathToken,
  type TWorkflowInsertBudget,
  createWorkflowTextBudget,
  createWorkflowTokenTextReader,
  escapeWorkflowHtml,
  findWorkflowRecallTokens,
  replaceWorkflowRecallTokens,
} from "./insert";
import { parseWorkflowVariablePath } from "./paths";

/**
 * A Create invite step's link in a Send email body (ADR 0082). It goes in two ways: inserted with @, as
 * the token `#recall:steps.<stepId>.surveyInviteLink/fallback:#` in the text, sent as a clickable address; or as
 * the target of a link the author wrote, `<a href="#recall:steps.<stepId>.surveyInviteLink/fallback:#">Start the
 * survey</a>`, sent with the author's text. A link's target that holds a Variable is the step's link
 * and nothing else: nothing stands before or after it, and no other Variable can be a target.
 *
 * The one other Variable that goes in the same two ways is a Response completed run's
 * `response.responseLink`: the server builds it from the app's address, and the runner sends the link
 * it built, never a survey field of that name.
 */

/** The path of the link to the response in the app (ADR 0089), the other Variable a link may target. */
export const WORKFLOW_RESPONSE_LINK_PATH = "response.responseLink";

/** The step whose link a Variable path names (`steps.<stepId>.surveyInviteLink`), or null for any other path. */
export const getWorkflowInviteLinkStepId = (path: string): string | null => {
  const parsed = parseWorkflowVariablePath(path);
  if (!parsed.ok || parsed.source !== "steps") return null;
  const [stepId, output, ...rest] = parsed.segments;
  return output === "surveyInviteLink" && rest.length === 0 ? stepId : null;
};

/** The value of one link's target (`href`) in a body, where it stands in the body, unquoted. */
export interface TWorkflowEmailLinkTarget {
  start: number;
  end: number;
  value: string;
}

/** Read the same anchors as sanitize-html, keeping source offsets for rendering and preview. */
const parseEmailLinkTargets = (html: string, mode: "validate" | "render"): TWorkflowEmailLinkTarget[] => {
  const targets: TWorkflowEmailLinkTarget[] = [];
  let anchorHrefs: TWorkflowEmailLinkTarget[] | undefined;
  const parser = new Parser(
    {
      onopentagname(name) {
        // htmlparser2 can emit attributes for ignored tags (e.g. a nested form) without opening them.
        anchorHrefs = name === "a" ? [] : undefined;
      },
      onattribute(name, value, quote) {
        if (!anchorHrefs || name !== "href") return;
        // The sanitizer keeps the first occurrence of a duplicate attribute.
        if (mode === "validate" && anchorHrefs.length > 0) return;
        // endIndex is just past the attribute, including its closing quote when present.
        const end = parser.endIndex - (quote ? 1 : 0);
        anchorHrefs.push({ start: end - value.length, end, value });
      },
      onopentag() {
        // Wait for the complete opening tag so an unfinished anchor contributes no target.
        if (anchorHrefs) targets.push(...anchorHrefs);
        anchorHrefs = undefined;
      },
    },
    // Recall tokens are replaced in the original HTML, before the sanitizer decodes entities.
    { decodeEntities: false }
  );
  parser.end(html);
  return targets;
};

/** The first href of each anchor is the one that sets its destination. */
export const findWorkflowEmailLinkTargets = (html: string): TWorkflowEmailLinkTarget[] =>
  parseEmailLinkTargets(html, "validate");

/** Even in an ignored duplicate href, inserting a whole anchor would break the author's link text. */
export const createWorkflowEmailLinkTargetCheck = (html: string) => {
  const targets = parseEmailLinkTargets(html, "render");
  return (position: number) => targets.some((target) => position >= target.start && position < target.end);
};

const RECALL_TOKEN_START = "#recall:";

export type TWorkflowEmailLinkTargetKind =
  /** No Variable: an ordinary web address. */
  | { kind: "address" }
  /** Exactly one Create invite step's link and nothing else. */
  | { kind: "inviteLink"; stepId: string }
  /** Exactly `response.responseLink` and nothing else. */
  | { kind: "responseLink" }
  /** The step's link with text before or after it. */
  | { kind: "inviteLinkWithText" }
  /** Another Variable, or a survey answer. */
  | { kind: "otherVariable" };

/** What a link's target holds, by the rule above. */
export const getWorkflowEmailLinkTargetKind = (value: string): TWorkflowEmailLinkTargetKind => {
  if (!value.includes(RECALL_TOKEN_START)) return { kind: "address" };
  const tokens = findWorkflowRecallTokens(value);
  const [first] = tokens;
  if (
    tokens.length === 1 &&
    first.path === WORKFLOW_RESPONSE_LINK_PATH &&
    first.start === 0 &&
    first.end === value.length
  ) {
    return { kind: "responseLink" };
  }
  const recallCount = value.split(RECALL_TOKEN_START).length - 1;
  const stepIds = tokens.map((token) => getWorkflowInviteLinkStepId(token.path));
  // A survey answer (bare question id) is a recall token findWorkflowRecallTokens doesn't return.
  if (recallCount > tokens.length || stepIds.includes(null)) {
    return { kind: "otherVariable" };
  }
  const [only] = tokens;
  if (tokens.length === 1 && only.start === 0 && only.end === value.length && stepIds[0]) {
    return { kind: "inviteLink", stepId: stepIds[0] };
  }
  return { kind: "inviteLinkWithText" };
};

/** Whether some link in a body has a target the rule above refuses. */
export const hasInvalidWorkflowEmailLinkTarget = (body: string): boolean =>
  findWorkflowEmailLinkTargets(body).some((target) => {
    const { kind } = getWorkflowEmailLinkTargetKind(target.value);
    return kind === "otherVariable" || kind === "inviteLinkWithText";
  });

/** The Create invite steps whose link a body inserts, in the text or as a link's target. */
export const getWorkflowEmailInviteLinkStepIds = (body: string): Set<string> =>
  new Set(
    findWorkflowRecallTokens(body).flatMap((token) => {
      const stepId = getWorkflowInviteLinkStepId(token.path);
      return stepId ? [stepId] : [];
    })
  );

/**
 * Stands before a value inserted where the body sent so far ends in an open recall tag's head (ENG-7941),
 * such as `#recall:#recall:steps.http.body/fallback:#/fallback:x#` or `#re#recall:steps.http.body/fallback:#:email/fallback:x#`:
 * without it, a value `email` (or `call`) would complete `#recall:email/fallback:x#` and survey recall
 * would insert the response's `email` field. The same goes for a value after the id, such as `/` or the
 * `back` of `#recall:email/fall…back:x#`. Neither a recall id nor `/fallback:` holds `<`, so survey recall
 * reads no tag across it, and the email's cleaner drops the comment.
 */
export const WORKFLOW_EMAIL_VALUE_BOUNDARY = "<!---->";

const RECALL_ID_CHARACTER = /[\w.-]/;
const RECALL_FALLBACK_START = "/fallback:";

// The states of an open recall tag's head, `#recall:<id>/fallback:`.
/** `#recall:` read whole, no id character yet. */
const HEAD_AT_ID = RECALL_TOKEN_START.length;
/** At least one id character read: the next may go on with the id or start `/fallback:`. */
const HEAD_IN_ID = HEAD_AT_ID + 1;
/** `/fallback:` read whole: the tag's fallback text, up to the closing `#`. */
const HEAD_IN_FALLBACK = HEAD_IN_ID + RECALL_FALLBACK_START.length;

const stepRecallHead = (state: number, char: string): number => {
  // The `#` that closes the tag could open the next, which keeps the reading on the safe side.
  if (state === HEAD_IN_FALLBACK) return char === "#" ? 1 : HEAD_IN_FALLBACK;
  if (state >= HEAD_AT_ID && state <= HEAD_IN_ID && RECALL_ID_CHARACTER.test(char)) return HEAD_IN_ID;
  if (state >= HEAD_IN_ID && char === RECALL_FALLBACK_START[state - HEAD_IN_ID]) return state + 1;
  if (state < HEAD_AT_ID && char === RECALL_TOKEN_START[state]) return state + 1;
  return char === RECALL_TOKEN_START[0] ? 1 : 0;
};

/**
 * How much of an open recall tag's head, `#recall:<id>/fallback:`, the text read so far ends in, carried
 * on over `text`: 0 for none, then one state per character of `#recall:`, one for the id (which stays
 * while id characters follow), one per character of `/fallback:`, and the last for the fallback text,
 * which stays until its closing `#`. Survey recall reads the body this function reads, the values already
 * in it, so a head the author's text, a value or a left-out link leaves open is seen wherever it ends.
 * Each character is read once.
 */
const advanceRecallHead = (matched: number, text: string): number => {
  let state = matched;
  for (const char of text) state = stepRecallHead(state, char);
  return state;
};

/**
 * Whether text put in where the body so far ends `matched` characters into a recall head could extend it:
 * its first character goes on with the head (an id goes on with the id), or it is empty, so the author's
 * text after it would. In the fallback text no boundary would help, since that text may hold `<`, so a
 * value there goes in as it is: escaping keeps `#` out of it.
 */
const extendsRecallHead = (matched: number, text: string): boolean => {
  if (matched === 0 || matched === HEAD_IN_FALLBACK) return false;
  if (text === "") return true;
  const next = advanceRecallHead(matched, text.charAt(0));
  return next > matched || (matched === HEAD_IN_ID && next === HEAD_IN_ID);
};

/**
 * An email body as it is sent: payload and step Variables go in HTML-escaped (data never becomes
 * markup), and a `response.<questionId>` token is rewritten to the bare `#recall:<questionId>/…#` survey
 * recall already expands, so answers keep recall's formatting (dates, lists joined with ", ").
 *
 * A Create invite step's link inserted in the text becomes a link to itself, and a link's target that
 * is exactly that link is replaced by it, the author's text kept. `responseLink`, the link the runner
 * built, goes in for `response.responseLink` the same two ways; without it the token is survey recall. Both are filled before the body's
 * HTML is cleaned, which keeps an http(s) target.
 *
 * Payload and step values share one budget (`WORKFLOW_RENDER_LIMITS.maxInsertedTextLength`, ENG-7940):
 * past it a value is cut short with the marker. Pass `budget` to learn afterwards whether it cut one.
 * Survey answers are bounded by recall's own budget.
 */
export const renderWorkflowEmailBody = (
  template: string,
  context: TWorkflowRunContext,
  {
    responseLink,
    budget = createWorkflowTextBudget(undefined, { html: true }),
  }: Readonly<{ responseLink?: string; budget?: TWorkflowInsertBudget }> = {}
): string => {
  const isInTarget = createWorkflowEmailLinkTargetCheck(template);
  const readTokenText = createWorkflowTokenTextReader(context);
  const renderToken = (token: TPathToken): string => {
    if (token.path === WORKFLOW_RESPONSE_LINK_PATH && responseLink !== undefined) {
      const link = escapeWorkflowHtml(responseLink);
      return isInTarget(token.start) ? link : `<a href="${link}">${link}</a>`;
    }
    if (getWorkflowInviteLinkStepId(token.path) !== null) {
      // A link goes in whole or not at all: a cut address would be a broken link. One left out spends
      // nothing, so shorter values after it still go in.
      const link = escapeWorkflowHtml(readTokenText(token));
      if (!budget.fits(link)) {
        budget.noteLeftOut();
        return "";
      }
      budget.take(link);
      if (isInTarget(token.start)) return link;
      return link === "" ? "" : `<a href="${link}">${link}</a>`;
    }
    // Cut before escaping: escaping never shrinks text, and a long value would cost six times its length.
    return budget.take(escapeWorkflowHtml(budget.bound(readTokenText(token))));
  };
  // How far into a recall head the body sent so far ends, read over the author's text and each value.
  let recallHead = 0;
  let copiedUpTo = 0;
  return replaceWorkflowRecallTokens(template, (token) => {
    recallHead = advanceRecallHead(recallHead, template.slice(copiedUpTo, token.start));
    copiedUpTo = token.end;
    // `<questionId>`, or `<questionId>.<fieldId>` for one field of a form: survey recall reads both.
    const [source, ...answerPath] = token.path.split(".");
    const isBuiltResponseLink = token.path === WORKFLOW_RESPONSE_LINK_PATH && responseLink !== undefined;
    if (source === "response" && !isBuiltResponseLink) {
      // The author's own tag for survey recall, which it is meant to read.
      const tag = `${RECALL_TOKEN_START}${answerPath.join(".")}/fallback:${token.rawFallback}#`;
      recallHead = advanceRecallHead(recallHead, tag);
      return tag;
    }
    const value = renderToken(token);
    const inserted = extendsRecallHead(recallHead, value)
      ? `${WORKFLOW_EMAIL_VALUE_BOUNDARY}${value}`
      : value;
    recallHead = advanceRecallHead(recallHead, inserted);
    return inserted;
  });
};
