import type { TEmbeddedDataType } from "@formbricks/types/embedded-data";
import {
  RESERVED_FIELD_CATALOG,
  type TEmbeddedValueResponse,
  dropShadowedReservedEntries,
  getSurveyEmbeddedFields,
  listShadowingNames,
  projectReservedValues,
} from "@formbricks/types/embedded-data-resolver";
import type { TWorkflowResponseValueName } from "@formbricks/types/reserved-field-names";
import type { TResponse, TResponseWithQuotas } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TWorkflowRunContext } from "@formbricks/workflows";
import { trimTrailingSlashes } from "@/lib/utils/strings";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";

/**
 * The built-in values a Response completed run reads as `response.<name>`, in the @ picker's Survey
 * info group and in the data the run starts with (ADR 0089). Pure, so the picker and the runner share
 * one list and it is tested here.
 *
 * Two sources:
 * - **The catalog of built-in response values** (`RESERVED_FIELD_CATALOG`), whole, also the values
 *   only the server knows: a run executes after the response is stored. A new catalog entry shows up
 *   here by itself.
 * - **{@link WORKFLOW_RESPONSE_VALUES}**, the two values only Workflows read, which are no column of
 *   the table or the export and so are not catalog entries.
 */

/**
 * Catalog entries Workflows never read: the IP address is the most sensitive and only stored where the
 * survey captures it, and `finished` is always true on a completed response.
 */
export const WORKFLOW_EXCLUDED_RESERVED_FIELDS: ReadonlySet<string> = new Set(["ipAddress", "finished"]);

/** What a run reads a Workflows-only value from, besides the response itself. */
export interface TWorkflowResponseValueSource {
  response: TEmbeddedValueResponse & { contact?: { id: string } | null };
  /** The Responses page with `?responseId=`, from {@link buildWorkflowResponseLink}. */
  responseLink: string;
}

interface TWorkflowResponseValue {
  dataType: TEmbeddedDataType;
  /** Listed and read only when the organization has the contacts licence (ADR 0076). */
  requiresContacts: boolean;
  read: (source: TWorkflowResponseValueSource) => string | undefined;
}

/** The values only Workflows read, keyed by the reserved names they take (`reserved-field-names.ts`). */
export const WORKFLOW_RESPONSE_VALUES: Record<TWorkflowResponseValueName, TWorkflowResponseValue> = {
  contactId: { dataType: "string", requiresContacts: true, read: ({ response }) => response.contact?.id },
  responseLink: { dataType: "string", requiresContacts: false, read: ({ responseLink }) => responseLink },
};

/**
 * The values only Workflows read (`responseLink`, `contactId`) as a run holds them under `response.`.
 * A Send email body's `response.` recall is resolved by the survey's own recall, which knows neither,
 * so the step hands these over with it.
 */
export const pickWorkflowResponseValues = (
  data: Readonly<Record<string, unknown>> | undefined
): Record<string, string | number> => {
  const values: Record<string, string | number> = {};
  for (const name of Object.keys(WORKFLOW_RESPONSE_VALUES)) {
    const value = data?.[name];
    if (typeof value === "string" || typeof value === "number") values[name] = value;
  }
  return values;
};

/**
 * Survey info's order in the @ picker: the response's and survey's IDs and the link, the invite and
 * the contact, the timings, then where and on what the survey was answered. A name not in it (a
 * catalog entry added later) follows these, in catalog order. `inviteId` has its place before its
 * catalog entry exists, so it shows up in the right spot once it does.
 */
const SURVEY_INFO_ORDER: readonly string[] = [
  "responseId",
  "responseLink",
  "surveyId",
  "inviteId",
  "contactId",
  "startedAt",
  "finishedAt",
  "durationSeconds",
  "language",
  "source",
  "url",
  "country",
  "browser",
  "os",
  "deviceType",
  "action",
  "openedByCreativeName",
  "openedByCreativeId",
  "pagePath",
  "pageReferrer",
  "utmSource",
  "utmMedium",
  "utmCampaign",
  "utmTerm",
  "utmContent",
  "locale",
  "timezone",
  "screenWidth",
  "screenHeight",
  "viewportWidth",
  "viewportHeight",
  "visitPagesViewed",
  "visitUniquePagesViewed",
  "visitTimeOnSite",
  "visitEntryReferrer",
  "visitUrls",
];

/**
 * An example of each value in the form a run reads it, for the line under the picker: it is where an
 * author sees the form of a timestamp. Values only, so nothing here is copy to translate.
 */
const SURVEY_INFO_EXAMPLES: Readonly<Record<string, string>> = {
  responseId: "cmb1x0k3f0001l508",
  responseLink: "https://app.formbricks.com/workspaces/…/responses?responseId=cmb1x0k3f0001l508",
  surveyId: "cmaz9q2ht0002jr04",
  inviteId: "cmb1wz7pd000ajl08",
  contactId: "cmavx51ty0009l808",
  startedAt: "2026-12-07T08:00:00.000Z",
  finishedAt: "2026-12-07T08:03:12.000Z",
  durationSeconds: "192",
  language: "de",
  source: "email",
  url: "https://surveys.example.com/s/…",
  country: "DE",
  browser: "Safari",
  os: "iOS",
  deviceType: "mobile",
  openedByCreativeName: "Winter banner",
  pagePath: "/pricing",
  utmSource: "newsletter",
  utmMedium: "email",
  utmCampaign: "winter-2026",
  locale: "de-DE",
  timezone: "Europe/Berlin",
  screenWidth: "390",
  screenHeight: "844",
  viewportWidth: "390",
  viewportHeight: "664",
  visitPagesViewed: "4",
  visitUniquePagesViewed: "3",
  visitTimeOnSite: "212",
};

export const getWorkflowSurveyInfoExample = (name: string): string | undefined =>
  Object.hasOwn(SURVEY_INFO_EXAMPLES, name) ? SURVEY_INFO_EXAMPLES[name] : undefined;

/**
 * Every name a survey's own questions and Embedded Data fields own under `response.`, which no built-in
 * value takes from them.
 */
export const getWorkflowSurveyDeclaredKeys = (survey: Pick<TSurvey, "blocks" | "embeddedFields">): string[] =>
  listShadowingNames(
    getSurveyEmbeddedFields(survey),
    getElementsFromBlocks(survey.blocks).map((element) => element.id)
  );

export interface TWorkflowSurveyInfoEntry {
  name: string;
  dataType: TEmbeddedDataType;
}

interface TListWorkflowSurveyInfoInput {
  /** Every name the survey's own definitions own: its question ids and Embedded Data storage keys. */
  declaredKeys: readonly string[];
  isContactsEnabled: boolean;
}

const getReadableCatalogEntries = (declaredKeys: readonly string[]) =>
  dropShadowedReservedEntries(
    RESERVED_FIELD_CATALOG.filter((entry) => !WORKFLOW_EXCLUDED_RESERVED_FIELDS.has(entry.name)),
    declaredKeys
  );

const getReadableWorkflowValues = ({ declaredKeys, isContactsEnabled }: TListWorkflowSurveyInfoInput) => {
  const declared = new Set(declaredKeys);
  return (Object.entries(WORKFLOW_RESPONSE_VALUES) as [TWorkflowResponseValueName, TWorkflowResponseValue][])
    .filter(([name, value]) => !declared.has(name) && (isContactsEnabled || !value.requiresContacts))
    .map(([name, value]) => ({ name, value }));
};

const orderIndex = (name: string): number => {
  const index = SURVEY_INFO_ORDER.indexOf(name);
  return index === -1 ? SURVEY_INFO_ORDER.length : index;
};

/**
 * The Survey info values a Response completed workflow can read, in the picker's order. A survey's own
 * field with a built-in name takes its place, so only that one is listed (the grandfather rule of the
 * catalog, which holds for the Workflows-only names too).
 */
export const listWorkflowSurveyInfo = (input: TListWorkflowSurveyInfoInput): TWorkflowSurveyInfoEntry[] => {
  const entries: TWorkflowSurveyInfoEntry[] = [
    ...getReadableCatalogEntries(input.declaredKeys).map(({ name, dataType }) => ({ name, dataType })),
    ...getReadableWorkflowValues(input).map(({ name, value }) => ({ name, dataType: value.dataType })),
  ];
  // A stable sort keeps catalog order among the names the order list doesn't know.
  return entries.toSorted((a, b) => orderIndex(a.name) - orderIndex(b.name));
};

/**
 * The address that opens a response in Formbricks: its survey's Responses page with `?responseId=`,
 * built from the app's configured address and never from a request.
 */
export const buildWorkflowResponseLink = ({
  webappUrl,
  workspaceId,
  surveyId,
  responseId,
}: {
  webappUrl: string;
  workspaceId: string;
  surveyId: string;
  responseId: string;
}): string => {
  const base = trimTrailingSlashes(webappUrl);
  const path = `/workspaces/${encodeURIComponent(workspaceId)}/surveys/${encodeURIComponent(surveyId)}/responses`;
  return `${base}${path}?${new URLSearchParams({ responseId }).toString()}`;
};

/**
 * The Survey info values a run starts with, under their names: what {@link listWorkflowSurveyInfo}
 * lists, read off the stored response. A value the response doesn't carry is left out, so it reads as
 * empty, as does the contact's ID without the contacts licence. Timestamps are ISO strings in UTC and
 * the duration is a number, as the catalog gives them.
 */
export const buildWorkflowSurveyInfoValues = ({
  response,
  responseLink,
  declaredKeys,
  isContactsEnabled,
}: TWorkflowResponseValueSource & TListWorkflowSurveyInfoInput): Record<string, string | number> => {
  const values = projectReservedValues(getReadableCatalogEntries(declaredKeys), response);
  for (const { name, value } of getReadableWorkflowValues({ declaredKeys, isContactsEnabled })) {
    const read = value.read({ response, responseLink });
    if (read !== undefined && read !== "") values[name] = read;
  }
  return values;
};

/** Every built-in name a run reads under `response.`: the catalog's and the Workflows-only ones. */
const BUILT_IN_RESPONSE_NAMES: ReadonlySet<string> = new Set([
  ...RESERVED_FIELD_CATALOG.map((entry) => entry.name),
  ...Object.keys(WORKFLOW_RESPONSE_VALUES),
]);

/**
 * What a run reads under `response.<id>` (ADR 0045, 0089): the response's answers and its Embedded
 * Data, its computed values (they win over answers on a shared id, as in survey recall), and the Survey
 * info values ({@link buildWorkflowSurveyInfoValues}). A run, a Test run and "Send test request" all start
 * from this.
 *
 * The browser writes `data` and `variables`, so neither may stand in for a built-in value: computed
 * values are kept only under the survey's own variable ids, a built-in name the survey doesn't declare is
 * dropped from both, and the Survey info values go last. A survey's own field with a built-in name still
 * wins, because the Survey info values leave that name out. Otherwise a respondent could set
 * `responseLink` (where an email's link leads) or `contactId` (also without the contacts licence).
 */
export const buildWorkflowResponseRunData = ({
  survey,
  response,
  workspaceId,
  webappUrl,
  isContactsEnabled,
}: {
  survey: Pick<TSurvey, "blocks" | "embeddedFields">;
  /** With the survey invite it came from, which the shared response read leaves out (ADR 0079). */
  response: TResponse & Pick<TResponseWithQuotas, "inviteId">;
  workspaceId: string;
  webappUrl: string;
  isContactsEnabled: boolean;
}): NonNullable<TWorkflowRunContext["response"]> => {
  const declaredKeys = getWorkflowSurveyDeclaredKeys(survey);
  const declared = new Set(declaredKeys);
  const isOwnName = (name: string) => declared.has(name) || !BUILT_IN_RESPONSE_NAMES.has(name);
  const computedKeys = new Set(
    getSurveyEmbeddedFields(survey)
      .filter(({ field }) => field.source === "computed")
      .map(({ link }) => link.storageKey)
  );
  const answers = Object.fromEntries(Object.entries(response.data).filter(([name]) => isOwnName(name)));
  const computed = Object.fromEntries(
    Object.entries(response.variables).filter(([key]) => computedKeys.has(key))
  );
  const surveyInfo = buildWorkflowSurveyInfoValues({
    response,
    declaredKeys,
    isContactsEnabled,
    responseLink: buildWorkflowResponseLink({
      webappUrl,
      workspaceId,
      surveyId: response.surveyId,
      responseId: response.id,
    }),
  });
  return { data: { ...answers, ...computed, ...surveyInfo } };
};
