import "server-only";
import { successResponse } from "@/app/api/v3/lib/response";
import { getOrganizationWorkspacesCount } from "@/lib/workspace/service";
import { changeExtraWorkspaces } from "@/modules/ee/billing/lib/extra-workspaces";
import { syncOrganizationBillingFromStripe } from "@/modules/ee/billing/lib/organization-billing";
import { getFeatureAccess } from "@/modules/entitlements/lib/feature-access";
import type { TBillingExtraWorkspacesBody } from "../schemas";
import { serializeExtraWorkspacesChange } from "../serializers";
import {
  type TBillingRequestContext,
  answerRefusals,
  getBillingCustomerOrRefuse,
  requireBillingAccess,
  requireIntentKey,
  runHoldingBillingLock,
  stripeIntentKey,
} from "./context";

/**
 * `PUT …/billing/extra-workspaces`: set the number of extra workspaces on the Pro subscription (ENG-7576). A
 * higher number is added now and charged pro rata; a lower one applies at the next renewal and never goes
 * below the workspaces in use. Owners and managers (`organization.manage`). Needs a card on file (403
 * `payment_method_required`); not for Free, a legacy plan, a trial or a contract (403
 * `extra_workspaces_not_available`). Takes an `Idempotency-Key`, one per click.
 */
export async function changeExtraWorkspacesOperation({
  req,
  body,
  ...context
}: TBillingRequestContext & { req: Request; body: TBillingExtraWorkspacesBody }): Promise<Response> {
  const { organizationId, requestId, auditLog } = context;
  const access = await requireBillingAccess(context, {
    action: "organization.manage",
    chargeStateMutation: true,
  });
  if (access instanceof Response) return access;

  const intentKey = requireIntentKey(req, context);
  if (intentKey instanceof Response) return intentKey;

  return runHoldingBillingLock(context, () =>
    answerRefusals(context, async () => {
      const billing = await getBillingCustomerOrRefuse(context);
      if (billing instanceof Response) return billing;

      // Who may buy (a contract sets the number itself, ADR 0101) and whether a card is on file are both
      // decided in changeExtraWorkspaces, on the live subscription.
      const [isContract, workspacesInUse] = await Promise.all([
        getFeatureAccess(organizationId, "contract").then((contractAccess) => contractAccess === "on"),
        getOrganizationWorkspacesCount(organizationId),
      ]);

      const result = await changeExtraWorkspaces({
        organizationId,
        customerId: billing.customerId,
        quantity: body.quantity,
        workspacesInUse,
        isContract,
        idempotencyKey: stripeIntentKey("extra-workspaces", organizationId, intentKey),
      });

      // The new limit (or the scheduled number) is read back from Stripe at once, so the workspace can be
      // created right away.
      await syncOrganizationBillingFromStripe(organizationId);

      if (auditLog) auditLog.newObject = { extraWorkspaces: body.quantity, mode: result.mode };
      return successResponse(serializeExtraWorkspacesChange(result), { requestId });
    })
  );
}
