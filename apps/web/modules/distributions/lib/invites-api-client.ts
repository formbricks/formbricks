import type { CreatedSurveyInviteZodType, SurveyInviteZodType } from "@formbricks/api-v3-schemas";
import { type TApiListPage, getApiPage, sendApiRequest } from "@/modules/api/lib/internal-api-client";

// A Link's Invites: the calls to `/api/v3/surveys/{surveyId}/invites` and the two internal routes beside it
// (Invite a segment, the Contact column's labels), and their query keys.

export type TSurveyInvite = SurveyInviteZodType;
export type TCreatedSurveyInvite = CreatedSurveyInviteZodType;
export type TInviteContactLabel = { id: string; email: string | null; userId: string | null };
export type TSegmentInvitesFile = { fileName: string; csvContent: string; count: number };

/** One page of the list: the API's default, so the Contact column's lookup stays one call per page. */
export const INVITES_PAGE_SIZE = 50;

export const inviteKeys = {
  all: ["survey-invites"] as const,
  lists: (surveyId: string) => [...inviteKeys.all, "list", surveyId] as const,
  list: (surveyId: string, distributionId: string) =>
    [...inviteKeys.lists(surveyId), distributionId] as const,
  contacts: (surveyId: string, contactIds: readonly string[]) =>
    [...inviteKeys.all, "contacts", surveyId, [...contactIds].sort((a, b) => a.localeCompare(b))] as const,
};

const invitesPath = (surveyId: string) => `/api/v3/surveys/${encodeURIComponent(surveyId)}/invites`;
const invitePath = (surveyId: string, inviteId: string) =>
  `${invitesPath(surveyId)}/${encodeURIComponent(inviteId)}`;
const internalSurveyPath = (surveyId: string) => `/api/internal/surveys/${encodeURIComponent(surveyId)}`;

export const listLinkInvites = ({
  surveyId,
  distributionId,
  cursor,
  signal,
}: {
  surveyId: string;
  distributionId: string;
  cursor?: string | null;
  signal?: AbortSignal;
}): Promise<TApiListPage<TSurveyInvite>> => {
  const params = new URLSearchParams({ distributionId, limit: String(INVITES_PAGE_SIZE) });
  if (cursor) params.set("cursor", cursor);
  return getApiPage<TSurveyInvite>(`${invitesPath(surveyId)}?${params.toString()}`, { signal });
};

export type TCreateInviteRow = {
  externalReference?: string;
  expiresAt?: string;
  contact?: { id: string };
};

export const createLinkInvites = ({
  surveyId,
  distributionId,
  invites,
}: {
  surveyId: string;
  distributionId: string;
  invites: TCreateInviteRow[];
}): Promise<TCreatedSurveyInvite[]> =>
  sendApiRequest<TCreatedSurveyInvite[]>(invitesPath(surveyId), {
    method: "POST",
    body: { distributionId, invites },
  });

export const revokeInvite = ({ surveyId, inviteId }: { surveyId: string; inviteId: string }) =>
  sendApiRequest<TSurveyInvite>(`${invitePath(surveyId, inviteId)}/revoke`, { method: "POST" });

/** `expiresAt` null removes the expiry. */
export const changeInviteExpiry = ({
  surveyId,
  inviteId,
  expiresAt,
}: {
  surveyId: string;
  inviteId: string;
  expiresAt: string | null;
}) => sendApiRequest<TSurveyInvite>(invitePath(surveyId, inviteId), { method: "PATCH", body: { expiresAt } });

export const createSegmentInvites = ({
  surveyId,
  distributionId,
  segmentId,
  expiresAt,
}: {
  surveyId: string;
  distributionId: string;
  segmentId: string;
  expiresAt?: string;
}): Promise<TSegmentInvitesFile> =>
  sendApiRequest<TSegmentInvitesFile>(`${internalSurveyPath(surveyId)}/segment-invites`, {
    method: "POST",
    body: { distributionId, segmentId, ...(expiresAt ? { expiresAt } : {}) },
    // A segment of up to 10,000 contacts is written in batches; the server finishes either way.
    timeoutMs: null,
  });

export const lookupInviteContacts = ({
  surveyId,
  contactIds,
  signal,
}: {
  surveyId: string;
  contactIds: readonly string[];
  signal?: AbortSignal;
}): Promise<TInviteContactLabel[]> =>
  sendApiRequest<TInviteContactLabel[]>(`${internalSurveyPath(surveyId)}/invite-contact-lookups`, {
    method: "POST",
    isRead: true,
    body: { contactIds },
    signal,
  });
