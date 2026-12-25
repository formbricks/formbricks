import "server-only";
import { cache as reactCache } from "react";
import type { Prisma } from "@formbricks/database/prisma";
import { can } from "@/lib/authorization";
import type { TAuthorizationActor } from "@/lib/authorization";
import { getMcpGrantForActor, ignoringMcpReachDenials } from "@/lib/authorization/context";
import { isSurveyVisibilityReady } from "@/lib/authzed/scope-readiness";
import { getMembershipByUserIdOrganizationId } from "@/lib/membership/service";
import { buildVisibleSurveyWhere, buildWritableSurveyWhere } from "./predicate";

/**
 * Who is asking, in the terms the visibility predicate needs (ENG-3282). Resolved once per request and
 * organization, then shared by the list predicate, the counts and the serializers.
 *
 * Visibility predicates always enforce stored facts, regardless of graph readiness.
 */
export type TSurveyActorContext =
  | Readonly<{
      enforced: boolean;
      isOrganizationAdmin: boolean;
      kind: "user";
      userId: string;
      /**
       * Set while graph readiness is cleared: `can()` then decides from the stored owner and role alone, so
       * no survey may be listed to its collaborators either.
       */
      collaboratorsLockedOut?: true;
      /**
       * Set for an organization owner or manager whose MCP grant stops short of the organization, which
       * `isOrganizationAdmin` leaves out. It only explains their access (`access.via`), never widens it.
       */
      hasRoleBeyondMcpGrant?: true;
    }>
  | Readonly<{ enforced: boolean; kind: "apiKey" }>;

const resolveSurveyActorContextCached = reactCache(
  async (actorType: TAuthorizationActor["type"], actorId: string, organizationId: string) => {
    const enforced = true;
    if (actorType === "apiKey") return { enforced, kind: "apiKey" } as const;

    // A probe that shapes the predicate, not access to what was asked for: under an MCP grant limited to
    // workspaces it is denied on the organization, and that must not make the call's answer not found.
    const actor = { id: actorId, type: "user" } as const;
    const isOrganizationAdmin =
      enforced &&
      (await ignoringMcpReachDenials(() =>
        can(actor, "organization.manage", { id: organizationId, type: "organization" })
      ));
    const context = { enforced, isOrganizationAdmin, kind: "user", userId: actorId } as const;
    if (isOrganizationAdmin) return context;

    const [isReady, membership] = await Promise.all([
      isSurveyVisibilityReady(),
      getMcpGrantForActor(actor) ? getMembershipByUserIdOrganizationId(actorId, organizationId) : null,
    ]);
    return {
      ...context,
      ...(!isReady && { collaboratorsLockedOut: true as const }),
      ...((membership?.role === "owner" || membership?.role === "manager") && {
        hasRoleBeyondMcpGrant: true as const,
      }),
    };
  }
);

export const resolveSurveyActorContext = (
  actor: TAuthorizationActor,
  organizationId: string
): Promise<TSurveyActorContext> => resolveSurveyActorContextCached(actor.type, actor.id, organizationId);

/** The `Survey` clause for a signed-in user's pickers and lists in one organization. */
export const getUserVisibleSurveyWhere = async (
  userId: string,
  organizationId: string
): Promise<Prisma.SurveyWhereInput> =>
  buildVisibleSurveyWhere(await resolveSurveyActorContext({ id: userId, type: "user" }, organizationId));

/** Of those, the ones the user may change, given that they hold write on the survey's workspace. */
export const getUserWritableSurveyWhere = async (
  userId: string,
  organizationId: string
): Promise<Prisma.SurveyWhereInput> =>
  buildWritableSurveyWhere(await resolveSurveyActorContext({ id: userId, type: "user" }, organizationId));
