import type { TSurveyVisibility } from "@formbricks/types/surveys/types";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import { classifyVisibilityError } from "./errors";
import { type TSurveyVisibilityUiGate, showVisibilityControls } from "./state";

type TAccess = Readonly<{ canManageVisibility: boolean }>;

/**
 * Activating (or scheduling) a restricted survey first asks who can view it — but only someone who
 * could change the answer. A workspace-visible survey activates exactly as before.
 */
export const shouldAskWhoCanView = ({
  gate,
  access,
  visibility,
}: Readonly<{
  gate: TSurveyVisibilityUiGate;
  access: TAccess | null;
  visibility: TSurveyVisibility;
}>): boolean => showVisibilityControls(gate, access) && visibility === "restricted";

/** What the visibility change the Activate dialog made (if any) came back with. */
export type TActivationVisibilityOutcome = Readonly<{ ok: true } | { ok: false; error: unknown }>;

export type TActivationStep =
  /** Store the chosen visibility, then plan again with the outcome. */
  | Readonly<{ kind: "change_visibility"; visibility: TSurveyVisibility }>
  /** Run the existing activate / schedule path. `pending`: the grant is stored but not yet in effect. */
  | Readonly<{ kind: "activate"; pending: boolean }>
  /** Stop without activating. `hideControls`: the feature is off for this organization. */
  | Readonly<{ kind: "abort"; hideControls: boolean }>;

/**
 * The Activate dialog's next step. Either choice is stored first, Restricted included: the dialog
 * opens on the effective visibility, which still reads restricted while a workspace grant is stored
 * but not in effect yet, and only writing `restricted` stops that grant from landing (ENG-7365).
 * A pending change (503) does not block activation — it is stored and finishes on its own, as the
 * Collaborate modal reads it — while the feature being off, or any other failure, stops before
 * anything is activated.
 */
export const planActivation = (
  choice: TSurveyVisibility,
  outcome?: TActivationVisibilityOutcome
): TActivationStep => {
  if (!outcome) return { kind: "change_visibility", visibility: choice };
  if (outcome.ok) return { kind: "activate", pending: false };

  // Only the server's own `projection_pending` proves the change was stored. A bare 503 (a proxy page,
  // a gateway timeout) may never have reached it, so it stops like any other failure.
  if (outcome.error instanceof V3ApiError && outcome.error.code === "projection_pending") {
    return { kind: "activate", pending: true };
  }
  return { kind: "abort", hideControls: classifyVisibilityError(outcome.error) === "not_enabled" };
};
