import type {
  DistributionShareCardZodType,
  PatchDistributionRequestZodType,
} from "@formbricks/api-v3-schemas";
import { FINISH_LATER_OFF, type TFinishLater } from "@formbricks/types/surveys/finish-later";
import type { TDistribution } from "./api-client";
import { isValidDistributionPin } from "./limits";

/**
 * The Link editor's form and what a save sends (`PATCH /distributions/{id}`). The editor keeps the form;
 * the stored distribution is the baseline every save is measured against, so a draft's autosave and a live
 * Link's Save changes send only what changed.
 */

type TAccess = TDistribution["access"];

export type TLinkEditorForm = {
  name: string;
  access: TAccess;
  pinEnabled: boolean;
  /** "" for none typed yet. */
  pin: string;
  isVerifyEmailEnabled: boolean;
  recaptcha: { enabled: boolean; threshold: number };
  finishLater: TFinishLater;
  /** Texts keyed by language code, as the API takes them. */
  shareCard: { title: Record<string, string>; description: Record<string, string>; ogImage: string };
  /** "" for no pretty URL. */
  slug: string;
};

export type TLinkEditorBaseline = {
  distribution: TDistribution;
  /** The stored PIN; null when there is none, and for a member who can't edit, who isn't given it. */
  savedPin: string | null;
};

/** The settings the editor's form holds, in one comparable text. */
const settingsKey = ({
  name,
  access,
  hasPin,
  isVerifyEmailEnabled,
  recaptcha,
  finishLater,
  shareCard,
  slug,
}: TDistribution) =>
  toKey({ name, access, hasPin, isVerifyEmailEnabled, recaptcha, finishLater, shareCard, slug });

/**
 * What the next save is measured against once Publish has answered. Publish sends no settings, so an answer
 * with other ones than the editor knows carries someone else's change: then only the status is taken and the
 * old `updatedAt` stays, so the next save is refused instead of overwriting that change.
 */
export const baselineAfterPublish = (baseline: TDistribution, published: TDistribution): TDistribution =>
  settingsKey(published) === settingsKey(baseline) ? published : { ...baseline, status: published.status };

export type TLinkFormIssue = "name_missing" | "pin_invalid";

const DEFAULT_RECAPTCHA = { enabled: false, threshold: 0.1 };

export const toLinkEditorForm = ({ distribution, savedPin }: TLinkEditorBaseline): TLinkEditorForm => ({
  name: distribution.name,
  access: distribution.access,
  pinEnabled: distribution.hasPin,
  pin: savedPin ?? "",
  isVerifyEmailEnabled: distribution.isVerifyEmailEnabled,
  recaptcha: distribution.recaptcha ?? DEFAULT_RECAPTCHA,
  finishLater: distribution.finishLater ?? FINISH_LATER_OFF,
  shareCard: {
    title: { ...distribution.shareCard.title },
    description: { ...distribution.shareCard.description },
    ogImage: distribution.shareCard.ogImage ?? "",
  },
  slug: distribution.slug ?? "",
});

/**
 * A text map as the API takes it: no blank texts, and the default language's key whenever another language
 * has text (an empty default text falls back to the survey's own). Undefined when nothing is left.
 */
const toCardText = (
  text: Record<string, string> | undefined,
  defaultLanguage: string
): Record<string, string> | undefined => {
  const kept = Object.entries(text ?? {}).filter(([, value]) => value.trim() !== "");
  if (kept.length === 0) return undefined;
  return { [defaultLanguage]: "", ...Object.fromEntries(kept) };
};

const toShareCard = (
  card: { title?: Record<string, string>; description?: Record<string, string>; ogImage?: string },
  defaultLanguage: string
): DistributionShareCardZodType => {
  const title = toCardText(card.title, defaultLanguage);
  const description = toCardText(card.description, defaultLanguage);
  return {
    ...(title && { title }),
    ...(description && { description }),
    ...(card.ogImage && { ogImage: card.ogImage }),
  };
};

/** JSON with its keys in one order, so two equal values compare equal. */
const toKey = (stored: unknown) =>
  JSON.stringify(stored, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value
  );

const getPinChange = (form: TLinkEditorForm, { distribution, savedPin }: TLinkEditorBaseline) => {
  if (!form.pinEnabled) return distribution.hasPin ? { pin: null } : {};
  // Invites skip the PIN, so a half-typed one doesn't block the save (`getLinkFormIssues`): it is left out.
  if (form.access === "invite_only" && !isValidDistributionPin(form.pin)) return {};
  return form.pin === (savedPin ?? "") ? {} : { pin: form.pin };
};

/** What a save sends: only the fields that differ from the stored distribution. */
export const buildLinkPatch = (
  form: TLinkEditorForm,
  baseline: TLinkEditorBaseline,
  defaultLanguage: string
): PatchDistributionRequestZodType => {
  const { distribution } = baseline;
  const patch: PatchDistributionRequestZodType = {};
  const name = form.name.trim();
  if (name !== distribution.name) patch.name = name;
  if (form.access !== distribution.access) patch.access = form.access;
  Object.assign(patch, getPinChange(form, baseline));
  if (form.isVerifyEmailEnabled !== distribution.isVerifyEmailEnabled) {
    patch.isVerifyEmailEnabled = form.isVerifyEmailEnabled;
  }
  const storedRecaptcha = distribution.recaptcha ?? DEFAULT_RECAPTCHA;
  if (
    form.recaptcha.enabled !== storedRecaptcha.enabled ||
    form.recaptcha.threshold !== storedRecaptcha.threshold
  ) {
    patch.recaptcha = form.recaptcha;
  }
  const storedFinishLater = distribution.finishLater ?? FINISH_LATER_OFF;
  if (
    form.finishLater.enabled !== storedFinishLater.enabled ||
    form.finishLater.duration !== storedFinishLater.duration
  ) {
    patch.finishLater = form.finishLater;
  }
  const shareCard = toShareCard(form.shareCard, defaultLanguage);
  if (toKey(shareCard) !== toKey(toShareCard(distribution.shareCard, defaultLanguage))) {
    patch.shareCard = shareCard;
  }
  const slug = form.slug === "" ? null : form.slug;
  if (slug !== distribution.slug) patch.slug = slug;
  return patch;
};

/** What keeps the form from being saved. Invites skip the PIN, so on an invite-only Link it isn't checked. */
export const getLinkFormIssues = (form: TLinkEditorForm): TLinkFormIssue[] => {
  const issues: TLinkFormIssue[] = [];
  if (form.name.trim() === "") issues.push("name_missing");
  const pinApplies = form.pinEnabled && form.access === "anyone";
  if (pinApplies && !isValidDistributionPin(form.pin)) issues.push("pin_invalid");
  return issues;
};

export type TLinkChecks = {
  access: TAccess;
  hasPin: boolean;
  isVerifyEmailEnabled: boolean;
  recaptchaEnabled: boolean;
};

/**
 * Whether a Link asks for a check that its survey's Survey link, open to anyone, doesn't: then whoever finds
 * the Survey link answers without it, so the Link's check only holds once the Survey link is paused.
 */
export const isStricterThanOpenSurveyLink = (
  link: TLinkChecks,
  surveyLink: TLinkChecks & { status: TDistribution["status"] }
): boolean => {
  if (surveyLink.status !== "active" || surveyLink.access === "invite_only") return false;
  return (
    link.access === "invite_only" ||
    (link.hasPin && !surveyLink.hasPin) ||
    (link.isVerifyEmailEnabled && !surveyLink.isVerifyEmailEnabled) ||
    (link.recaptchaEnabled && !surveyLink.recaptchaEnabled)
  );
};
