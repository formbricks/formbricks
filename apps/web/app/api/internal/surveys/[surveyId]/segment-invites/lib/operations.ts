import "server-only";
import { ValidationError } from "@formbricks/types/errors";
import { requireSurveyActionAccess } from "@/app/api/internal/lib/survey-access";
import { skipV3AuditLog } from "@/app/api/v3/lib/audit";
import {
  applyV3OperationRateLimit,
  reserveV3OperationRateLimit,
} from "@/app/api/v3/lib/operation-rate-limit";
import {
  problemConflict,
  problemContactsNotEntitled,
  problemForbidden,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { resolveSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { convertToCsv } from "@/lib/utils/file-conversion";
import { getOrganizationIdFromSurveyId } from "@/lib/utils/helper";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { getSegmentContactsForWorkspace } from "@/modules/ee/contacts/lib/contacts";
import { NO_CONTACTS_IN_SEGMENT_ERROR_CODE } from "@/modules/ee/contacts/lib/personal-link-errors";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import {
  SURVEY_INVITES_MAX_ROWS_PER_CREATE,
  SURVEY_INVITES_MAX_SEGMENT_CONTACTS,
} from "@/modules/survey-invites/lib/limits";
import {
  type TCreateSurveyInvitesResult,
  type TSurveyInviteRecord,
  createSurveyInvites,
  getSurveyInviteSurvey,
} from "@/modules/survey-invites/lib/service";
import { buildSurveyInviteLink } from "@/modules/survey-invites/lib/token";
import type { TSurveySegmentInvitesBody, TSurveySegmentInvitesResource } from "../schemas";

const CSV_HEADERS = [
  "Formbricks Contact ID",
  "User ID",
  "First Name",
  "Last Name",
  "Email",
  "Invite Link",
  "Expires At",
];

type TRefusal = Exclude<TCreateSurveyInvitesResult, { ok: true }>;

const notALinkResponse = (requestId: string, instance?: string) =>
  problemUnprocessableContent(requestId, "The distribution doesn't take invites.", {
    invalid_params: [
      {
        name: "distributionId",
        reason: "Only a Link distribution of this survey holds invites.",
        code: "invalid_reference",
      },
    ],
    instance,
  });

const contactsRefusedResponse = (requestId: string, instance?: string) =>
  problemUnprocessableContent(requestId, "One or more contacts can't be invited.", { instance });

/** The create refusals a segment call can meet, answered as `POST /api/v3/surveys/{surveyId}/invites` does. */
const REFUSAL_RESPONSES: Record<TRefusal["reason"], (requestId: string, instance?: string) => Response> = {
  survey_archived: (requestId, instance) =>
    problemConflict(requestId, "The survey is archived, so it takes no new invites.", instance, {
      code: "survey_archived",
    }),
  distribution_archived: (requestId, instance) =>
    problemConflict(requestId, "The Link is archived, so it takes no new invites.", instance, {
      code: "distribution_archived",
    }),
  distribution_not_found: (requestId, instance) => notALinkResponse(requestId, instance),
  distribution_not_link: (requestId, instance) => notALinkResponse(requestId, instance),
  survey_not_link: (requestId, instance) =>
    problemUnprocessableContent(requestId, "Only link surveys take invites.", { instance }),
  contacts_not_entitled: (requestId, instance) => problemContactsNotEntitled(requestId, instance),
  // Rows are built here from the segment, at most the create limit per batch, so neither of these can
  // happen short of a contact deleted while the call runs.
  too_many_rows: (requestId, instance) => contactsRefusedResponse(requestId, instance),
  invalid_rows: (requestId, instance) => contactsRefusedResponse(requestId, instance),
};

type TSegmentContacts = NonNullable<Awaited<ReturnType<typeof getSegmentContactsForWorkspace>>>;

/**
 * The segment's contacts, or the refusal: the segment's two guards (another workspace, filters that read a
 * survey the caller can't see: 422 with their error code), no contacts (422) or too many (422).
 */
const loadSegmentContacts = async (
  load: () => ReturnType<typeof getSegmentContactsForWorkspace>,
  requestId: string,
  instance: string
): Promise<TSegmentContacts | Response> => {
  let contacts: Awaited<ReturnType<typeof getSegmentContactsForWorkspace>>;
  try {
    contacts = await load();
  } catch (error) {
    if (error instanceof ValidationError) {
      return problemUnprocessableContent(requestId, error.message, { instance });
    }
    throw error;
  }
  if (!contacts || contacts.length === 0) {
    return problemUnprocessableContent(requestId, NO_CONTACTS_IN_SEGMENT_ERROR_CODE, { instance });
  }
  if (contacts.length > SURVEY_INVITES_MAX_SEGMENT_CONTACTS) {
    return problemUnprocessableContent(requestId, "The segment has too many contacts.", {
      invalid_params: [
        {
          name: "segmentId",
          reason: `At most ${SURVEY_INVITES_MAX_SEGMENT_CONTACTS} contacts can be invited at once; this segment has more.`,
          code: "limit_exceeded",
        },
      ],
      instance,
    });
  }
  return contacts;
};

/**
 * `POST /api/internal/surveys/{surveyId}/segment-invites`: an invite on one Link for each contact of a
 * segment, the Invite a segment dialog of a Link's Invites. Checks, in order: `survey.write` on the survey,
 * the Contacts licence (403), the segment (`loadSegmentContacts`), then the create budgets of the invites
 * API (429).
 *
 * The invites are written in batches of the create limit, each all or nothing; the Link and survey checks
 * refuse the first batch before anything is written. Every run makes new invites: a contact invited before
 * gets a second one. The answer is a CSV of the links, the only place they are listed by contact.
 */
export async function createSegmentInvitesOperation({
  authentication,
  surveyId,
  body,
  requestId,
  instance,
  auditLog,
}: {
  authentication: TV3Authentication;
  surveyId: string;
  body: TSurveySegmentInvitesBody;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
}): Promise<Response> {
  const refuse = (response: Response): Response => {
    skipV3AuditLog(auditLog);
    return response;
  };

  // Throws `ResourceNotFoundError` for an unknown survey: the wrapper's uniform 403.
  const access = await requireSurveyActionAccess({
    authentication,
    surveyId,
    action: "survey.write",
    requestId,
    instance,
  });
  if (access instanceof Response) return refuse(access);

  const organizationId = await getOrganizationIdFromSurveyId(surveyId);
  if (!(await getIsContactsEnabled(organizationId))) {
    return refuse(problemContactsNotEntitled(requestId, instance));
  }

  const survey = await getSurveyInviteSurvey(surveyId);
  if (!survey) return refuse(problemForbidden(requestId, undefined, instance));

  const actor = await resolveSurveyActorContext({ type: "user", id: access.userId }, organizationId);
  const contacts = await loadSegmentContacts(
    // Read at most one contact past the cap: enough to refuse an oversized segment without loading it.
    () =>
      getSegmentContactsForWorkspace(
        body.segmentId,
        survey.workspaceId,
        actor,
        SURVEY_INVITES_MAX_SEGMENT_CONTACTS
      ),
    requestId,
    instance
  );
  if (contacts instanceof Response) return refuse(contacts);

  const callRefused = await applyV3OperationRateLimit({
    config: rateLimitConfigs.api.v3SurveyInviteCreateCalls,
    authentication,
    requestId,
    instance,
  });
  if (callRefused) return refuse(callRefused);
  const reservation = await reserveV3OperationRateLimit({
    config: rateLimitConfigs.api.v3SurveyInvitesCreated,
    authentication,
    requestId,
    instance,
    requested: contacts.length,
  });
  if ("refused" in reservation) return refuse(reservation.refused);

  const made: { invite: TSurveyInviteRecord; attributes: Record<string, string> }[] = [];
  let refusal: TRefusal | null = null;
  try {
    for (let start = 0; start < contacts.length && !refusal; start += SURVEY_INVITES_MAX_ROWS_PER_CREATE) {
      const batch = contacts.slice(start, start + SURVEY_INVITES_MAX_ROWS_PER_CREATE);
      const result = await createSurveyInvites({
        survey,
        organizationId,
        distributionId: body.distributionId,
        rows: batch.map((contact) => ({
          contact: { id: contact.contactId },
          ...(body.expiresAt ? { expiresAt: body.expiresAt } : {}),
        })),
        onContactNotFound: "reject",
        source: "api",
      });
      if (result.ok) {
        result.invites.forEach(({ invite }, index) =>
          made.push({ invite, attributes: batch[index].attributes })
        );
      } else {
        refusal = result;
      }
    }
  } finally {
    await reservation.settle(made.length);
  }

  if (made.length === 0) skipV3AuditLog(auditLog);
  else if (auditLog) {
    // Counts and the ids, never contacts or links.
    auditLog.organizationId = organizationId;
    auditLog.newObject = {
      surveyId,
      distributionId: body.distributionId,
      segmentId: body.segmentId,
      created: made.length,
    };
  }
  // Only a contact deleted mid-call refuses a later batch: the earlier batches' invites stay in the list.
  if (refusal) return REFUSAL_RESPONSES[refusal.reason](requestId, instance);

  const rows = made.map(({ invite, attributes }) => ({
    "Formbricks Contact ID": invite.contactId ?? "",
    "User ID": attributes.userId ?? "",
    "First Name": attributes.firstName ?? "",
    "Last Name": attributes.lastName ?? "",
    Email: attributes.email ?? "",
    "Invite Link": buildSurveyInviteLink(invite.tokenEncrypted),
    "Expires At": invite.expiresAt?.toISOString() ?? "",
  }));

  const resource: TSurveySegmentInvitesResource = {
    fileName: `invites-${surveyId}-${Date.now()}.csv`,
    csvContent: await convertToCsv(CSV_HEADERS, rows),
    count: made.length,
  };
  return successResponse(resource, { requestId, status: 201 });
}
