import "server-only";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import type { TAuthorizationActor } from "@/lib/authorization";
import { assertCanUseBrandKit } from "./authorization";
import { BrandKitNotUsableError } from "./kit-errors";

/**
 * `assertCanUseBrandKit` for a write that names a kit (ADR-0068): throws `BrandKitNotUsableError`
 * (`not_found` for an unknown kit or one of another organization, else `not_available`) instead of the
 * generic errors, so each API answers it the same way. Without an actor nothing is usable. Any other
 * failure (SpiceDB unreachable) propagates.
 */
export const assertBrandKitUsable = async ({
  actor,
  brandKitId,
  workspaceId,
}: {
  actor: TAuthorizationActor | null | undefined;
  brandKitId: string;
  workspaceId: string;
}): Promise<void> => {
  if (!actor) throw new BrandKitNotUsableError("not_available", brandKitId);
  try {
    await assertCanUseBrandKit({ actor, brandKitId, workspaceId });
  } catch (error) {
    if (error instanceof ResourceNotFoundError) throw new BrandKitNotUsableError("not_found", brandKitId);
    if (error instanceof AuthorizationError) throw new BrandKitNotUsableError("not_available", brandKitId);
    throw error;
  }
};

/** Whether the actor can use the kit in the workspace; other failures propagate (`assertBrandKitUsable`). */
export const canUseBrandKit = async (use: {
  actor: TAuthorizationActor;
  brandKitId: string;
  workspaceId: string;
}): Promise<boolean> => {
  try {
    await assertBrandKitUsable(use);
    return true;
  } catch (error) {
    if (error instanceof BrandKitNotUsableError) return false;
    throw error;
  }
};
