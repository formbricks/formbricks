import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import type { TDisplay } from "@formbricks/types/displays";
import type { TResponseWithQuotas } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  CURSOR_VERSION,
  computeFilterFingerprint,
  decodeKeysetCursor,
  encodeKeysetCursor,
} from "@/app/api/v3/lib/keyset-cursor";
import { getDisplaysByContactId } from "@/lib/display/service";
import { getResponsesByContactId } from "@/lib/response/service";
import type { TCreatedAtOrder, TCreatedAtPosition } from "@/lib/utils/created-at-keyset";
import { CONTACT_ACTIVITY_PAGE_SIZE, mergeActivityPage } from "./activity-merge";
import { getContactActivitySurveys, getWritableActivitySurveyIds } from "./activity-surveys";

/** One page of a contact's activity timeline, with the surveys its items reference. */
export type TContactActivityPage = {
  responses: TResponseWithQuotas[];
  displays: Pick<TDisplay, "id" | "createdAt" | "surveyId">[];
  surveys: TSurvey[];
  /** Of the surveys with a response here, the ones the viewer may change: a collaborator can hold Read. */
  writableSurveyIds: string[];
  /** Where the next page starts, or `null` when this page reaches the end. */
  nextCursor: string | null;
};

const CURSOR_KIND = "contact-activity";
const cursorSort = (order: TCreatedAtOrder) => (order === "desc" ? "-createdAt" : "createdAt");

type TActivityScope = { contactId: string; workspaceId: string; order: TCreatedAtOrder };

/** Binds a cursor to the contact and the workspace it was issued for, so it can't walk another one. */
const fingerprint = ({ contactId, workspaceId }: TActivityScope) =>
  computeFilterFingerprint({ contactId, workspaceId });

/**
 * The position a caller's cursor names, checked against the contact, workspace and order of the request.
 * Throws `InvalidInputError` for a cursor that is malformed or was issued for another walk.
 */
export const decodeContactActivityCursor = (raw: string, scope: TActivityScope): TCreatedAtPosition => {
  const cursor = decodeKeysetCursor(raw, {
    kind: CURSOR_KIND,
    sortBy: cursorSort(scope.order),
    fp: fingerprint(scope),
  });
  return { createdAt: new Date(cursor.value), id: cursor.id };
};

const encodeContactActivityCursor = (position: TCreatedAtPosition, scope: TActivityScope) =>
  encodeKeysetCursor({
    version: CURSOR_VERSION,
    kind: CURSOR_KIND,
    sortBy: cursorSort(scope.order),
    fp: fingerprint(scope),
    value: position.createdAt.toISOString(),
    id: position.id,
  });

/**
 * ENG-7962: one page of the responses and displays of a contact a viewer may see, combined, in `order` by
 * `(createdAt, id)`, starting after `after` (none: the first page). Every page goes through the same
 * workspace, directory and survey-visibility scope (`visibleSurveyWhere`), and loads only the surveys its
 * own items reference. The caller has authorized the contact in the workspace.
 */
export const getContactActivityPage = async ({
  contactId,
  workspaceId,
  visibleSurveyWhere,
  writableSurveyWhere,
  order,
  after,
}: TActivityScope & {
  visibleSurveyWhere: Prisma.SurveyWhereInput;
  writableSurveyWhere: Prisma.SurveyWhereInput;
  after: TCreatedAtPosition | null;
}): Promise<TContactActivityPage> => {
  const keyset = { take: CONTACT_ACTIVITY_PAGE_SIZE + 1, order, after };
  const [responses, displays] = await Promise.all([
    getResponsesByContactId(contactId, workspaceId, visibleSurveyWhere, keyset),
    getDisplaysByContactId(contactId, workspaceId, visibleSurveyWhere, keyset),
  ]);

  const page = mergeActivityPage({ responses, displays, limit: CONTACT_ACTIVITY_PAGE_SIZE, order });
  const [surveys, writableSurveyIds] = await Promise.all([
    getContactActivitySurveys(workspaceId, page.responses, page.displays, visibleSurveyWhere),
    getWritableActivitySurveyIds(workspaceId, page.responses, writableSurveyWhere),
  ]);

  return {
    responses: page.responses,
    displays: page.displays,
    surveys,
    writableSurveyIds,
    nextCursor: page.next ? encodeContactActivityCursor(page.next, { contactId, workspaceId, order }) : null,
  };
};
