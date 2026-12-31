import { randomUUID } from "node:crypto";

/**
 * Which of the container's processes this is. `web` is Next.js, which is also the only process when
 * the backend is not split out; `api` is the API server (ADR 0130).
 */
export type TProcessRole = "web" | "api";

export const PROCESS_ROLE_ATTRIBUTE = "formbricks.process.role";

/**
 * Resource attributes that tell one process's telemetry from another's. `service.name` stays the same
 * for every process, so dashboards and alerts keep working; `service.instance.id` is unique per
 * process start, as the OpenTelemetry conventions ask, and the role says which process it was.
 */
export const getProcessIdentityAttributes = (
  role: TProcessRole,
  instanceId: string = randomUUID()
): Record<string, string> => ({
  "service.instance.id": instanceId,
  [PROCESS_ROLE_ATTRIBUTE]: role,
});
