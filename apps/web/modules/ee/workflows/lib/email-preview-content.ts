import {
  WORKFLOW_RESPONSE_LINK_PATH,
  escapeWorkflowHtml,
  findWorkflowEmailLinkTargets,
  getWorkflowInviteLinkStepId,
  isWorkflowVariablePath,
  replaceWorkflowRecallTokens,
} from "@formbricks/workflows";

/** Where every link the preview fills in points: a sample address, never a real invite or response link. */
export const WORKFLOW_EMAIL_PREVIEW_SAMPLE_LINK = "https://example.com/sample-link";

const RECALL_PREFIX = "#recall:";
// Sticky, matched at each `#recall:`: the token's id (a Variable path or a survey field id). The fallback
// runs to the next `#`, found with indexOf so a long run of open tokens stays linear.
const TOKEN_HEAD = /#recall:([A-Za-z0-9_.-]{1,512})\/fallback:/y;

interface TRecallToken {
  start: number;
  end: number;
  id: string;
}

/** Every complete recall token in `text`, Variables and survey answers alike. An unclosed token ends the scan. */
const findRecallTokens = (text: string): TRecallToken[] => {
  const tokens: TRecallToken[] = [];
  let searchFrom = 0;
  for (;;) {
    const start = text.indexOf(RECALL_PREFIX, searchFrom);
    if (start === -1) break;
    TOKEN_HEAD.lastIndex = start;
    const head = TOKEN_HEAD.exec(text);
    if (!head) {
      searchFrom = start + RECALL_PREFIX.length;
      continue;
    }
    const close = text.indexOf("#", TOKEN_HEAD.lastIndex);
    if (close === -1) break;
    tokens.push({ start, end: close + 1, id: head[1] });
    searchFrom = close + 1;
  }
  return tokens;
};

const replaceRecallTokens = (text: string, replace: (token: TRecallToken) => string): string => {
  let result = "";
  let copiedUpTo = 0;
  for (const token of findRecallTokens(text)) {
    result += text.slice(copiedUpTo, token.start) + replace(token);
    copiedUpTo = token.end;
  }
  return result + text.slice(copiedUpTo);
};

/** A Variable's path without its source (`payload.order.id` → `order.id`); a survey field id as it is. */
const fallbackLabel = (id: string): string =>
  isWorkflowVariablePath(id) ? id.slice(id.indexOf(".") + 1) : id;

/**
 * A Send email step's subject and body as its Preview shows them (ENG-7915), with placeholders and never a
 * run's data: every Variable, and in the body every survey answer, shows as its name in brackets
 * ("[First name]"), as the sent email fills them in; an invite link
 * inserted as text is a sample link labelled `inviteLinkLabel`; a link or button whose target is a Variable
 * (an invite link, the response link) keeps the author's text and points to a sample address. Names come from
 * the editor (`labels`, by token id); a token without one shows its id. Names go into the body HTML-escaped.
 */
export const toWorkflowEmailPreviewContent = ({
  subject,
  body,
  labels,
  inviteLinkLabel,
}: {
  subject: string;
  body: string;
  labels: ReadonlyMap<string, string>;
  inviteLinkLabel: string;
}): { subject: string; body: string } => {
  const placeholder = (id: string) => `[${labels.get(id) ?? fallbackLabel(id)}]`;

  const targets = findWorkflowEmailLinkTargets(body);
  const isInTarget = (position: number) =>
    targets.some((target) => position >= target.start && position < target.end);

  return {
    // The sent subject fills in Variables only (`renderWorkflowSubject`): a survey answer's bare-id token
    // stays as written there, so it does here too.
    subject: replaceWorkflowRecallTokens(subject, (token) => placeholder(token.path)),
    body: replaceRecallTokens(body, (token) => {
      if (isInTarget(token.start)) return WORKFLOW_EMAIL_PREVIEW_SAMPLE_LINK;
      if (getWorkflowInviteLinkStepId(token.id) !== null) {
        return `<a href="${WORKFLOW_EMAIL_PREVIEW_SAMPLE_LINK}">${escapeWorkflowHtml(inviteLinkLabel)}</a>`;
      }
      if (token.id === WORKFLOW_RESPONSE_LINK_PATH) {
        return `<a href="${WORKFLOW_EMAIL_PREVIEW_SAMPLE_LINK}">${escapeWorkflowHtml(placeholder(token.id))}</a>`;
      }
      return escapeWorkflowHtml(placeholder(token.id));
    }),
  };
};
