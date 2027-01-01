import type { TV3ReferenceRosterEntry } from "@/app/api/v3/lib/reference-roster";

/**
 * What the distribution write bodies say about things that are not their own (the ENG-2861 roster, as the
 * other resources keep it). Every field of `POST /api/v3/surveys/{surveyId}/distributions` and
 * `PATCH /api/v3/surveys/{surveyId}/distributions/{distributionId}` is classified here, and
 * `reference-manifest.test.ts` holds the roster to the generated schemas by set equality. The survey comes
 * from the path and is authorized before any body field is read; the workspace, the status and the Survey
 * link flag are server-owned and in no body.
 */

const none = (resolvedAgainst = "not a reference"): TV3ReferenceRosterEntry => ({
  kind: "none",
  resolvedAgainst,
});

const shareCardText: TV3ReferenceRosterEntry = {
  kind: "document-local",
  resolvedAgainst:
    "distributions share-card.ts writeDistributionShareCard: each key against the path survey's own language codes",
};

export const V3_DISTRIBUTION_BODY_FIELDS: Readonly<Record<string, TV3ReferenceRosterEntry>> = {
  name: none(),
  type: none(),
  access: none(),
  pin: none(),
  isVerifyEmailEnabled: none(),
  recaptcha: none("the settings object; see the entries below"),
  "recaptcha.enabled": none(),
  "recaptcha.threshold": none(),
  finishLater: none("the settings object; see the entries below"),
  "finishLater.enabled": none(),
  "finishLater.duration": none(),
  shareCard: none("the share card; see the entries below"),
  "shareCard.title": none("the map; see `shareCard.title{}`"),
  "shareCard.title{}": shareCardText,
  "shareCard.description": none("the map; see `shareCard.description{}`"),
  "shareCard.description{}": shareCardText,
  "shareCard.ogImage": none("an http(s) URL or a /storage/ path, checked by ZStorageUrl"),
  slug: none("the pretty URL, unique on the instance"),
  expectedUpdatedAt: none("a precondition compared with the stored distribution's updatedAt"),
};
