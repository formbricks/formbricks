/**
 * The API layer's boundary to the Enterprise audit-log event contract.
 *
 * `UNKNOWN_DATA`, `TAuditAction` and `TAuditTarget` describe the audit event an API route hands to
 * `queueAuditEvent` (`audit-logs-api.ts`). They are dependency-free and re-exported here so OSS API
 * code reaches the EE types through the sanctioned `license-check` boundary without loading the
 * audit-log handler.
 */
export { UNKNOWN_DATA } from "@/modules/ee/audit-logs/types/audit-log";
export type { TAuditAction, TAuditTarget } from "@/modules/ee/audit-logs/types/audit-log";
