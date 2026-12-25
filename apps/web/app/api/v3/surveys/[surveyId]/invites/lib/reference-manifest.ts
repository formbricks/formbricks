import type { TV3ReferenceRosterEntry } from "@/app/api/v3/lib/reference-roster";

/**
 * What the survey invite write bodies say about things that are not their own (the ENG-2861 roster, as the
 * Responses and Creatives resources keep it). Every field of `POST /api/v3/surveys/{surveyId}/invites` and
 * `PATCH /api/v3/surveys/{surveyId}/invites/{inviteId}` is classified here, and `reference-manifest.test.ts`
 * holds the roster to the generated schemas by set equality. The survey itself comes from the path and is
 * authorized before any body field is read; the workspace, the token, the source and the workflow are
 * server-owned and in no body.
 */

const none = (resolvedAgainst = "not a reference"): TV3ReferenceRosterEntry => ({
  kind: "none",
  resolvedAgainst,
});

const embeddedDataNames: TV3ReferenceRosterEntry = {
  kind: "document-local",
  resolvedAgainst:
    "survey-invites embedded-data.ts planSurveyInviteEmbeddedData: each name against the path survey's own declared fields",
};

export const V3_SURVEY_INVITE_BODY_FIELDS: Readonly<Record<string, TV3ReferenceRosterEntry>> = {
  distributionId: {
    kind: "fk",
    resolvedAgainst:
      "survey-invites service.ts checkInviteLink: Distribution by id and the path survey's id, of type link and not archived",
  },
  invites: none("the rows; see the entries below"),
  "invites[].externalReference": none("the caller's own ID, unique per survey"),
  "invites[].embeddedData{}": embeddedDataNames,
  "invites[].contact.id": {
    kind: "fk",
    resolvedAgainst:
      "survey-invites contacts.ts resolveSurveyInviteContacts: Contact by id inside the path survey's workspace's contact directory (whereContactsOfWorkspace)",
  },
  "invites[].contact.email": {
    kind: "resolver",
    resolvedAgainst:
      "survey-invites contacts.ts resolveSurveyInviteContacts: the email attribute key of the workspace's contact directory (whereAttributeKey)",
  },
  "invites[].contact.userId": {
    kind: "resolver",
    resolvedAgainst:
      "survey-invites contacts.ts resolveSurveyInviteContacts: the userId attribute key of the workspace's contact directory (whereAttributeKey)",
  },
  "invites[].expiresAt": none(),
  onContactNotFound: none(),
  embeddedData: none("the patch map; see `embeddedData{}`"),
  "embeddedData{}": embeddedDataNames,
  expiresAt: none(),
};
