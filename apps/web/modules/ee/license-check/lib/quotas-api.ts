import "server-only";

/**
 * The API layer's boundary to the Enterprise quota feature.
 *
 * OSS code (`modules/api/**`) may reach `modules/ee/**` only through `license-check`. Quota evaluation
 * is an EE feature (`apps/web/modules/ee/LICENSE`) whose definitions are only created through the
 * entitlement-gated quota management surface, but every response write has to evaluate them so the
 * stored counts and end-survey actions stay correct. These are the entry points the v2 response
 * write paths call.
 */
export {
  evaluateResponseQuotas,
  loadQuotaEvaluationContext,
  lockQuotaResponseCompletion,
} from "@/modules/ee/quotas/lib/evaluation-service";
