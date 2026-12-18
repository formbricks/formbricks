import "server-only";

/**
 * The API layer's boundary to the Enterprise audit-log feature.
 *
 * OSS code (`modules/api/**`) may reach `modules/ee/**` only through `license-check`. Audit logging is
 * an EE feature (`apps/web/modules/ee/LICENSE`), and the handler it reaches here already enforces the
 * entitlement: every exported entry point checks `getIsAuditLogsEnabled` before building or writing an
 * event. The contract types and fallback constant live in `audit-logs-contract.ts` so importing them
 * does not load the handler.
 */
export { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";
