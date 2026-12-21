import type { DistributionShareCardZodType } from "@formbricks/api-v3-schemas";
import { ZStorageUrl } from "@formbricks/types/common";
import type { InvalidParam } from "@/app/api/v3/lib/response";

/**
 * A distribution's share card on the wire and as stored in its `metadata`. Stored text is keyed by
 * `default` for the survey's default language, like every survey text; the API keys it by the language's
 * code instead, as the v3 survey resource does, so the two read the same.
 */

const CARD_TEXT_KEYS = ["title", "description"] as const;
const CARD_KEYS = new Set<string>([...CARD_TEXT_KEYS, "ogImage"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isTextMap = (value: unknown): value is Record<string, string> =>
  isRecord(value) && Object.values(value).every((text) => typeof text === "string");

export const readDistributionShareCard = (
  metadata: unknown,
  defaultLanguage: string
): DistributionShareCardZodType => {
  if (!isRecord(metadata)) return {};
  const card: DistributionShareCardZodType = {};
  for (const key of CARD_TEXT_KEYS) {
    const text = metadata[key];
    if (isTextMap(text) && "default" in text) {
      card[key] = Object.fromEntries(
        Object.entries(text).map(([code, value]) => [code === "default" ? defaultLanguage : code, value])
      );
    }
  }
  if (typeof metadata.ogImage === "string") card.ogImage = metadata.ogImage;
  return card;
};

const checkCardTextLanguages = (
  key: (typeof CARD_TEXT_KEYS)[number],
  text: Record<string, string>,
  defaultLanguage: string,
  languageCodes: ReadonlySet<string>
): InvalidParam[] => {
  const issues: InvalidParam[] = Object.keys(text)
    .filter((code) => !languageCodes.has(code))
    .map((code) => ({
      name: `shareCard.${key}.${code}`,
      reason: `"${code}" is not one of the survey's languages.`,
    }));
  if (!(defaultLanguage in text)) {
    issues.push({
      name: `shareCard.${key}`,
      reason: `Needs the survey's default language, "${defaultLanguage}".`,
    });
  }
  return issues;
};

/**
 * The stored `metadata` for a new share card, which replaces the old card as a whole. Keys of the stored
 * value that aren't part of the card (the survey's `metadata` takes any) are kept, because the Survey
 * link's card is also written back to its survey.
 */
export const writeDistributionShareCard = (
  card: DistributionShareCardZodType,
  stored: unknown,
  { defaultLanguage, languageCodes }: { defaultLanguage: string; languageCodes: ReadonlySet<string> }
): { ok: true; metadata: Record<string, unknown> } | { ok: false; issues: InvalidParam[] } => {
  const issues: InvalidParam[] = [];
  const metadata: Record<string, unknown> = isRecord(stored)
    ? Object.fromEntries(Object.entries(stored).filter(([key]) => !CARD_KEYS.has(key)))
    : {};

  for (const key of CARD_TEXT_KEYS) {
    const text = card[key];
    if (!text) continue;
    issues.push(...checkCardTextLanguages(key, text, defaultLanguage, languageCodes));
    metadata[key] = Object.fromEntries(
      Object.entries(text).map(([code, value]) => [code === defaultLanguage ? "default" : code, value])
    );
  }

  if (card.ogImage !== undefined) {
    if (ZStorageUrl.safeParse(card.ogImage).success) metadata.ogImage = card.ogImage;
    else issues.push({ name: "shareCard.ogImage", reason: "Must be an http(s) URL or a /storage/ path." });
  }

  return issues.length > 0 ? { ok: false, issues } : { ok: true, metadata };
};
