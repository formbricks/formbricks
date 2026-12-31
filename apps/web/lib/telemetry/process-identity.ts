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

const PROCESS_ROLE_KEY = Symbol.for("formbricks.process-role");
type TGlobalWithProcessRole = typeof globalThis & { [PROCESS_ROLE_KEY]?: TProcessRole };

/**
 * The API server calls this before it loads telemetry. It is not a setting: an operator who could set
 * it would only mislabel a process.
 */
export const setProcessRole = (role: TProcessRole): void => {
  (globalThis as TGlobalWithProcessRole)[PROCESS_ROLE_KEY] = role;
};

/** `web` unless the process declared itself: Next.js is the process that runs without doing so. */
export const getProcessRole = (): TProcessRole =>
  (globalThis as TGlobalWithProcessRole)[PROCESS_ROLE_KEY] ?? "web";
