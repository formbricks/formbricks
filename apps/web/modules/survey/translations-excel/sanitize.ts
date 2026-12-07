import DOMPurify from "isomorphic-dompurify";
import { FOLLOW_UP_BODY_SANITIZE_CONFIG } from "@/modules/survey/follow-ups/lib/sanitize-follow-up-body";
import { sanitizeText } from "@/modules/survey/import/core/sanitize-text";
import type { TTranslationsIssue } from "./types";

/**
 * Sanitizing one translations cell (ENG-4009). Rich-text cells are stored HTML from outside Formbricks,
 * so they go through the import lane's storage allowlist, the same one a Qualtrics headline uses; plain
 * fields are neutralized so a value like `<img onerror=…>` shows as typed and never becomes markup.
 *
 * The renderer still sanitizes with its own allowlist when the survey is shown; this pass is what keeps
 * unsafe markup out of the stored survey.
 */

const NO_LINKS_CONFIG = {
  ...FOLLOW_UP_BODY_SANITIZE_CONFIG,
  ALLOWED_TAGS: FOLLOW_UP_BODY_SANITIZE_CONFIG.ALLOWED_TAGS.filter((tag) => tag !== "a"),
  ALLOWED_ATTR: FOLLOW_UP_BODY_SANITIZE_CONFIG.ALLOWED_ATTR.filter(
    (attribute) => attribute !== "href" && attribute !== "target"
  ),
};

const HAS_LINK = /<a[\s>]/i;

export type TSanitizedTranslationCell = { tooLong: true } | { value: string; issues: TTranslationsIssue[] };

export const sanitizeTranslationCell = ({
  raw,
  isRichText,
  allowExternalUrls,
}: {
  raw: string;
  isRichText: boolean;
  allowExternalUrls: boolean;
}): TSanitizedTranslationCell => {
  const result = sanitizeText(raw, isRichText ? "rich" : "plain");
  if (result.tooLong) return { tooLong: true };

  const issues: TTranslationsIssue[] = [];
  if (result.escaped) issues.push({ code: "markup_escaped", severity: "info" });
  for (const dropped of result.dropped) {
    if (dropped === "script_dropped") {
      issues.push({ code: "script_stripped", severity: "info" });
    } else if (dropped === "image_dropped") {
      issues.push({ code: "formatting_stripped", severity: "info", params: { element: "image" } });
    } else {
      issues.push({ code: "formatting_stripped", severity: "info", params: { element: "formatting" } });
    }
  }

  let value = result.text;
  // Without the plan's external-URL permission, the editor's save refuses a new link. Strip it here and
  // tell the user, rather than applying a cell that makes the whole Save fail later.
  if (isRichText && !allowExternalUrls && HAS_LINK.test(value)) {
    value = DOMPurify.sanitize(value, NO_LINKS_CONFIG);
    issues.push({ code: "link_stripped", severity: "info" });
  }

  return { value, issues };
};
