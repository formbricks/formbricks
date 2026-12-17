import "server-only";
import { InvalidInputError, TooManyRequestsError } from "@formbricks/types/errors";
import { rateLimitedResponse } from "@/app/api/v3/lib/operation-rate-limit";
import { problemBadGateway, problemUnauthorized, successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { getUser } from "@/lib/user/service";
import { type TBrandKitEmailDraft, toBrandKitEmail } from "@/modules/brand-kits/email-style";
import {
  getInheritedEmailColors,
  renderBrandKitPreviewEmail,
  sendBrandKitTestEmail,
} from "@/modules/brand-kits/lib/email-preview";
import { getShowFormbricksBrandingInRespondentEmails } from "@/modules/brand-kits/lib/respondent-email-branding";
import type { TBrandKitEmailDraftBody } from "../schemas";
import { requireBrandKitAccess } from "./access";

type TEmailDraftContext = {
  authentication: TV3Authentication;
  organizationId: string;
  brandKitId: string;
  body: TBrandKitEmailDraftBody;
  requestId: string;
  instance?: string;
};

const toDraft = (body: TBrandKitEmailDraftBody): TBrandKitEmailDraft => ({
  styling: body.styling,
  logo: body.logo,
  email: toBrandKitEmail(body.email),
});

/** The caller, their own address and locale; access was checked, so a missing account is a lost session. */
const requireCaller = async (userId: string, { requestId, instance }: TEmailDraftContext) => {
  const user = await getUser(userId);
  return user ?? problemUnauthorized(requestId, "Session required", instance);
};

/**
 * `POST …/brand-kits/{brandKitId}/email-previews`: the kit's sample email rendered on the server from the
 * editor's unsaved draft, through the resolver and layout every respondent email uses, and the color each
 * email color field shows while it follows the survey style. Kit edit rights (`brandKit.manage`); the same
 * 403 for another organization's or an unknown kit. Changes nothing, so nothing is audited.
 */
export async function previewBrandKitEmailOperation(context: TEmailDraftContext): Promise<Response> {
  const access = await requireBrandKitAccess(context);
  if (access instanceof Response) return access;
  const user = await requireCaller(access.userId, context);
  if (user instanceof Response) return user;

  const draft = toDraft(context.body);
  const { subject, html } = await renderBrandKitPreviewEmail({
    draft,
    showFormbricksBranding: await getShowFormbricksBrandingInRespondentEmails(access.organizationId),
    locale: user.locale,
  });
  return successResponse(
    { subject, html, inherited: getInheritedEmailColors(draft) },
    { requestId: context.requestId }
  );
}

/**
 * `POST …/brand-kits/{brandKitId}/test-emails`: emails the signed-in user the kit's sample email in the
 * draft's style. The recipient is always the caller's own account address, never one the request names.
 * Rate-limited per user by the email service (`customization_preview`: 10 an hour) and by the wrapper.
 * 202 with whether an email went out: none does on an instance without SMTP.
 */
export async function sendBrandKitTestEmailOperation(context: TEmailDraftContext): Promise<Response> {
  const { requestId, instance } = context;
  const access = await requireBrandKitAccess(context);
  if (access instanceof Response) return access;
  const user = await requireCaller(access.userId, context);
  if (user instanceof Response) return user;

  let emailSent: boolean;
  try {
    emailSent = await sendBrandKitTestEmail({
      draft: toDraft(context.body),
      showFormbricksBranding: await getShowFormbricksBrandingInRespondentEmails(access.organizationId),
      user: { id: user.id, email: user.email, locale: user.locale },
      organizationId: access.organizationId,
    });
  } catch (error) {
    // The sender's preview budget is spent: the limiter's message, which says when to try again.
    if (error instanceof TooManyRequestsError) return rateLimitedResponse(error, { requestId, instance });
    // The SMTP server refused the message ("Incorrect SMTP credentials").
    if (error instanceof InvalidInputError) return problemBadGateway(requestId, error.message, instance);
    throw error;
  }
  return successResponse({ emailSent }, { requestId, status: 202 });
}
