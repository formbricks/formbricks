import { z } from "zod";
import {
  zCreateCreativeRequest,
  zGetCreativeStatsV3Query,
  zGetCreativeV3Path,
  zPatchCreativeRequest,
  zPauseCreativesRequest,
} from "@formbricks/api-v3-schemas";
import { ZShowConditions } from "@formbricks/types/show-conditions";
import { isWebUrl } from "@formbricks/types/web-url";
import { refineNoNullBytes } from "@/app/api/v3/lib/schemas";

/**
 * The request schemas of the v3 creative routes.
 *
 * The shapes are generated from the contract (`@formbricks/api-v3-schemas`); this module adds only what a
 * generated schema cannot carry:
 *
 * - strictness for the path parameters, which the generator emits stripping;
 * - the Show when rules the contract states in prose (operand/operator fit, value shape, at most 20
 *   conditions, 10 240 characters), checked with the shared `ZShowConditions` so creatives and surveys
 *   accept exactly the same conditions. A breach answers 400, naming the offending condition.
 * - a real host for every web link: the link Destination's `url` (`format: web-url`, pinned in
 *   `EXPECTED_UNENFORCED`) and each `http(s)` banner or Pop-up text `href`, which the published patterns can only
 *   approximate. `isWebUrl` is the rule the editor checks too, so both refuse the same links.
 *
 * Everything that needs the creative's stored state or the database (locales, publish rules, the type of
 * a patched `content`, references) is checked by the operations, and answers 422.
 */

export const ZV3CreativeIdParams = z.strictObject(zGetCreativeV3Path.shape);
export type TV3CreativeIdParams = z.infer<typeof ZV3CreativeIdParams>;

/** `GET /api/v3/creatives/{creativeId}/stats`; the range checks need "today" and live in the operation. */
export const ZV3CreativeStatsQuery = z.strictObject(zGetCreativeStatsV3Query.shape);
export type TV3CreativeStatsQuery = z.infer<typeof ZV3CreativeStatsQuery>;

const CONDITIONS_PATH = ["distribution", "conditions"] as const;

const refineShowConditions = (
  distribution: { conditions: unknown } | undefined,
  ctx: z.RefinementCtx
): void => {
  if (!distribution?.conditions) return;
  const parsed = ZShowConditions.safeParse(distribution.conditions);
  if (parsed.success) return;
  for (const issue of parsed.error.issues) {
    ctx.addIssue({ code: "custom", message: issue.message, path: [...CONDITIONS_PATH, ...issue.path] });
  }
};

const WEB_URL_MESSAGE = "Must be an http(s) URL with a real host, such as https://example.com";
const WEB_HREF = /^https?:/;

const refineWebLinks = (
  { destination, content }: z.infer<typeof zCreateCreativeRequest> | z.infer<typeof zPatchCreativeRequest>,
  ctx: z.RefinementCtx
): void => {
  if (destination?.type === "link" && !isWebUrl(destination.url)) {
    ctx.addIssue({ code: "custom", message: WEB_URL_MESSAGE, path: ["destination", "url"] });
  }
  // A banner's message and a Pop-up's Text items carry links.
  const texts: { path: (string | number)[]; text: Record<string, { href?: string }[]> }[] = [];
  if (content && "message" in content) texts.push({ path: ["content", "message"], text: content.message });
  if (content && "sections" in content) {
    content.sections.forEach((section, sectionIndex) => {
      section.items.forEach((item, itemIndex) => {
        if (item.type === "text") {
          texts.push({
            path: ["content", "sections", sectionIndex, "items", itemIndex, "text"],
            text: item.text,
          });
        }
      });
    });
  }
  for (const { path, text } of texts) {
    for (const [locale, runs] of Object.entries(text)) {
      runs.forEach(({ href }, index) => {
        // `mailto:`, `tel:` and root-relative hrefs are left to the pattern.
        if (href !== undefined && WEB_HREF.test(href) && !isWebUrl(href)) {
          ctx.addIssue({ code: "custom", message: WEB_URL_MESSAGE, path: [...path, locale, index, "href"] });
        }
      });
    }
  }
};

export const ZV3CreateCreativeBody = zCreateCreativeRequest.superRefine((body, ctx) => {
  refineNoNullBytes(body, ctx);
  refineShowConditions(body.distribution, ctx);
  refineWebLinks(body, ctx);
});
export type TV3CreateCreativeBody = z.infer<typeof ZV3CreateCreativeBody>;

export const ZV3PatchCreativeBody = zPatchCreativeRequest.superRefine((body, ctx) => {
  refineNoNullBytes(body, ctx);
  refineShowConditions(body.distribution, ctx);
  refineWebLinks(body, ctx);
});
export type TV3PatchCreativeBody = z.infer<typeof ZV3PatchCreativeBody>;

/** `POST /api/v3/creatives/pause`: the generated body as it is, ids only, closed. */
export const ZV3PauseCreativesBody = zPauseCreativesRequest;
export type TV3PauseCreativesBody = z.infer<typeof ZV3PauseCreativesBody>;
