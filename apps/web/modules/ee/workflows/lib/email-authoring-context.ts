import "server-only";
import { prisma } from "@formbricks/database";
import { ZWorkflowDefinition, getTriggerSurveyId } from "@formbricks/workflows";
import { createWorkflowsService } from "@formbricks/workflows/server";
import { DEFAULT_LOCALE, MAIL_FROM } from "@/lib/constants";
import { getReportingTimeZone } from "@/lib/date-ranges";
import { env } from "@/lib/env";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { getWorkspaceMembers } from "@/lib/workspace/service";
import { getSession } from "@/modules/auth/lib/session";
import { canManageBrandKits } from "@/modules/brand-kits/lib/authorization";
import { getContactDirectoryUploadDestination } from "@/modules/ee/contacts/directories/lib/directory-service";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { workflowBrandKitStore } from "@/modules/ee/workflows/lib/brand-kit-store";
import { webhookTokenIssuer } from "@/modules/ee/workflows/lib/webhook/token";
import type { TWorkflowEmailAuthoringContext } from "@/modules/ee/workflows/types/email-authoring-context";
import { getUserEmail, getUserLocale } from "@/modules/survey/editor/lib/user";
import { getSurvey } from "@/modules/survey/lib/survey";
import { canReadSurveyInWorkspace } from "@/modules/survey/lib/survey-auth";

const workflowsService = createWorkflowsService({
  prisma,
  webhookTokens: webhookTokenIssuer,
  brandKits: workflowBrandKitStore,
});

/** Reads the bound survey id from a workflow row's (untrusted JSON) definition trigger, if any. */
const readTriggerSurveyId = (definition: unknown): string | null => {
  const parsed = ZWorkflowDefinition.safeParse(definition);
  if (!parsed.success) return null;
  return getTriggerSurveyId(parsed.data.trigger);
};

/**
 * Server-side loader for the data the workflow `send_email` inspector needs to author an email with
 * Follow-Ups parity: the bound survey (full internal `TSurvey` for recall + recipient options), the
 * members who can access the workspace, the current user's email/locale, and the configured sender.
 * Resolved entirely in the route so the client form receives fully-formed objects (no client
 * re-lookup by id).
 *
 * The bound survey is looked up from the workflow's persisted trigger `surveyId`; it may be `null`
 * when the workflow has no survey bound yet or the survey was deleted — the form degrades gracefully.
 */
export const getWorkflowEmailAuthoringContext = async ({
  workflowId,
  workspaceId,
  isOwnerOrManager = false,
}: {
  workflowId: string;
  workspaceId: string;
  /** The viewer may open Organization settings › Directories, which the Contact card then links to. */
  isOwnerOrManager?: boolean;
}): Promise<TWorkflowEmailAuthoringContext> => {
  const session = await getSession();
  // Match the app-wide default sender used by `@/modules/email` so the read-only From box shows the
  // address emails are actually sent from.
  const mailFrom = MAIL_FROM ?? "noreply@formbricks.com";

  const emptyContext: TWorkflowEmailAuthoringContext = {
    survey: null,
    teamMemberDetails: [],
    userEmail: "",
    mailFrom,
    locale: DEFAULT_LOCALE,
    isContactsEnabled: false,
    contactDirectory: null,
    organizationId: null,
    canEditBrandKits: false,
    displayTimeZone: getReportingTimeZone(null),
    httpRequestTimeoutSeconds: Math.round(env.WORKFLOW_HTTP_REQUEST_TIMEOUT_MS / 1000),
  };

  if (!session?.user) {
    return emptyContext;
  }

  // The offered recipients come from the same "who can access this workspace" source the enable-time
  // gate and the runner's send-time backstop check against (`getWorkspaceMemberEmails`), so the
  // picker can never offer an address the runtime would refuse to send to — and stops offering one
  // as soon as that access is revoked (ENG-2186).
  const userId = session.user.id;
  const [workflow, workspaceMembers, userEmail, locale, organization] = await Promise.all([
    workflowsService.getWorkflowById(workflowId),
    getWorkspaceMembers(workspaceId),
    getUserEmail(userId),
    getUserLocale(userId),
    getOrganizationIdFromWorkspaceId(workspaceId).then(async (organizationId) => {
      const [isContactsEnabled, canEditBrandKits, organizationRow] = await Promise.all([
        getIsContactsEnabled(organizationId),
        // The Brand kit card's "Edit email style" link: the check the kit editor page runs.
        canManageBrandKits({ type: "user", id: userId }, organizationId),
        prisma.organization.findUnique({
          where: { id: organizationId },
          select: { displayTimeZone: true },
        }),
      ]);
      // A Create invite step's picked expiry date reads in the display time zone.
      return {
        organizationId,
        isContactsEnabled,
        canEditBrandKits,
        displayTimeZone: organizationRow?.displayTimeZone,
      };
    }),
  ]);
  const { organizationId, canEditBrandKits } = organization;
  const isContactsEnabled = organization.isContactsEnabled;
  const displayTimeZone = getReportingTimeZone(organization.displayTimeZone);
  // The Contact card's footer: where the step looks its contact up (the Contacts page's indicator).
  const directory = isContactsEnabled ? await getContactDirectoryUploadDestination(workspaceId) : null;
  const contactDirectory = directory
    ? {
        name: directory.name,
        settingsHref: isOwnerOrManager
          ? `/organizations/${organization.organizationId}/settings/contact-directories`
          : null,
      }
    : null;

  // Only serve context for a workflow that belongs to the URL workspace (defense in depth; the page
  // auth already gates workspace access).
  if (workflow?.workspaceId !== workspaceId) {
    return {
      ...emptyContext,
      userEmail: userEmail ?? "",
      locale: locale ?? DEFAULT_LOCALE,
      isContactsEnabled,
      contactDirectory,
      organizationId,
      canEditBrandKits,
      displayTimeZone,
    };
  }

  // The trigger `surveyId` is author-set but NOT validated by the workflow patch handler, so a member
  // could point it at another workspace's survey, or at a restricted survey they cannot see (ENG-3282).
  // Both go through the same read check as the survey pages before anything is loaded; a survey the
  // viewer may not read resolves to null exactly like a missing one, and the form degrades to plain
  // inputs without the survey's title or content ever reaching the client.
  const surveyId = readTriggerSurveyId(workflow.definition);
  const canReadSurvey = surveyId ? await canReadSurveyInWorkspace(workspaceId, surveyId) : false;
  const loadedSurvey = surveyId && canReadSurvey ? await getSurvey(surveyId).catch(() => null) : null;
  const survey = loadedSurvey?.workspaceId === workspaceId ? loadedSurvey : null;

  return {
    ...emptyContext,
    survey,
    teamMemberDetails: workspaceMembers,
    userEmail: userEmail ?? "",
    locale: locale ?? DEFAULT_LOCALE,
    isContactsEnabled,
    contactDirectory,
    organizationId,
    canEditBrandKits,
    displayTimeZone,
  };
};
