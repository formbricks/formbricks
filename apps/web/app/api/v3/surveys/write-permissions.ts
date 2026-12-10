import "server-only";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type {
  TSurvey,
  TSurveyEnding,
  TSurveyVariable,
  TSurveyWelcomeCard,
} from "@formbricks/types/surveys/types";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { isDefaultEndingCardButtonLink } from "@/lib/survey/default-ending-card";
import { addsRichTextLink } from "@/lib/survey/rich-text-links";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import {
  CONTACT_DIRECTORY_MISSING_MESSAGE,
  getWorkspaceContactDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import type { TV3SurveyDocument } from "./schemas";
import {
  V3_CONTACTS_NOT_ENABLED_MESSAGE,
  getV3SurveyTargetingChange,
  resolveV3ContactsEntitlement,
} from "./targeting";

type TV3SurveyWritePermissionInput = {
  workspaceId: string;
  blocks: TSurveyBlock[];
  endings: TSurveyEnding[];
  welcomeCard?: TSurveyWelcomeCard;
  variables?: TSurveyVariable[];
  previous?: {
    blocks: TSurveyBlock[];
    endings: TSurveyEnding[];
    welcomeCard?: TSurveyWelcomeCard;
    variables?: TSurveyVariable[];
  };
};

export class V3SurveyWritePermissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "V3SurveyWritePermissionError";
  }
}

function getEndingExternalUrl(ending: TSurveyEnding): string | null {
  if (ending.type === "endScreen") {
    // The product-provided default CTA is not a user-chosen external URL.
    if (isDefaultEndingCardButtonLink(ending.buttonLink)) {
      return null;
    }
    return ending.buttonLink ?? null;
  }

  if (ending.type === "redirectToUrl") {
    return ending.url ?? null;
  }

  return null;
}

function hasNewOrChangedExternalUrlReferences(input: TV3SurveyWritePermissionInput): boolean {
  for (const ending of input.endings) {
    const externalUrl = getEndingExternalUrl(ending);
    if (!externalUrl) {
      continue;
    }

    const previousEnding = input.previous?.endings.find((entry) => entry.id === ending.id);
    if (!previousEnding || getEndingExternalUrl(previousEnding) !== externalUrl) {
      return true;
    }
  }

  const elements = getElementsFromBlocks(input.blocks);
  const previousElements = input.previous ? getElementsFromBlocks(input.previous.blocks) : [];
  for (const element of elements) {
    if (element.type !== TSurveyElementTypeEnum.CTA || !element.buttonExternal) {
      continue;
    }

    const previousElement = previousElements.find((entry) => entry.id === element.id);
    if (
      previousElement?.type !== TSurveyElementTypeEnum.CTA ||
      !previousElement.buttonExternal ||
      previousElement.buttonUrl !== element.buttonUrl
    ) {
      return true;
    }
  }

  // A link in rich text is an external URL too: the editor offers one only on plans that allow them.
  return addsRichTextLink(input, input.previous);
}

export async function assertV3SurveyWritePermissions(
  input: TV3SurveyWritePermissionInput,
  organizationId?: string
): Promise<void> {
  if (!hasNewOrChangedExternalUrlReferences(input)) {
    return;
  }

  const resolvedOrganizationId =
    organizationId ?? (await getOrganizationByWorkspaceId(input.workspaceId))?.id ?? null;
  if (!resolvedOrganizationId) {
    throw new V3SurveyWritePermissionError(
      `Unable to verify external URL permissions for workspaceId: ${input.workspaceId}`
    );
  }

  const isExternalUrlsAllowed = await getExternalUrlsPermission(resolvedOrganizationId);
  if (!isExternalUrlsAllowed) {
    throw new V3SurveyWritePermissionError(
      "External URLs are not enabled for this organization. Upgrade to use external survey links."
    );
  }
}

/**
 * Contact targeting (segment filters, or a saved segment) is an enterprise feature. Only gate when the
 * patch actually changes the stored targeting, so an unentitled organization can still patch other
 * app-survey fields. Filters, and a saved segment, also need a contact directory: without one they match
 * nobody, so they get the same 403 the contact routes give a workspace with no directory. Clearing the
 * filters is always allowed.
 */
export async function assertV3SurveyTargetingWritePermission(
  currentSurvey: TSurvey,
  document: TV3SurveyDocument,
  organizationId?: string
): Promise<void> {
  if (currentSurvey.type !== "app") {
    return;
  }

  const change = getV3SurveyTargetingChange(currentSurvey, document.targeting);
  if (change.kind === "none") {
    return;
  }

  const { resolvedOrganizationId, isContactsEnabled } = await resolveV3ContactsEntitlement(
    currentSurvey.workspaceId,
    organizationId
  );
  if (!resolvedOrganizationId) {
    throw new V3SurveyWritePermissionError(
      `Unable to verify contact targeting permissions for workspaceId: ${currentSurvey.workspaceId}`
    );
  }
  if (!isContactsEnabled) {
    throw new V3SurveyWritePermissionError(V3_CONTACTS_NOT_ENABLED_MESSAGE);
  }
  const needsDirectory = change.kind === "segment" || change.filters.length > 0;
  if (needsDirectory && !(await getWorkspaceContactDirectory(currentSurvey.workspaceId))) {
    throw new V3SurveyWritePermissionError(CONTACT_DIRECTORY_MISSING_MESSAGE);
  }
}
