import "server-only";
import { cache as reactCache } from "react";
import { z } from "zod";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import { TDisplay, TDisplayFilters, TDisplayWithContact, ZDisplayFilters } from "@formbricks/types/displays";
import { DatabaseError, InvalidInputError, ValidationError } from "@formbricks/types/errors";
import { type TCreatedAtKeyset, ZCreatedAtKeyset, createdAtKeysetArgs } from "@/lib/utils/created-at-keyset";
import { whereContactsOfWorkspace } from "@/modules/ee/contacts/lib/contact-directory";
import { isContactReachable } from "../response/results-contact";
import { validateInputs } from "../utils/validate";
import { DISPLAY_REJECTED_MESSAGE } from "./errors";

export const selectDisplay = {
  id: true,
  createdAt: true,
  updatedAt: true,
  surveyId: true,
  contactId: true,
} satisfies Prisma.DisplaySelect;

export const getDisplayCountBySurveyId = reactCache(
  async (surveyId: string, filters?: TDisplayFilters): Promise<number> => {
    validateInputs([surveyId, ZId], [filters, ZDisplayFilters.optional()]);

    const { createdAt, responseIds } = filters ?? {};
    if (responseIds?.length === 0) {
      return 0;
    }

    try {
      if (responseIds) {
        const min = createdAt?.min;
        const max = createdAt?.max;
        // Bind the selection as one array so the parameter count stays fixed as it grows.
        const [result] = await prisma.$queryRaw<[{ count: bigint }]>`
          SELECT COUNT(*) AS count
          FROM "Display" d
          JOIN "Response" r ON r."displayId" = d.id
          WHERE d."surveyId" = ${surveyId}
            AND r.id = ANY(${responseIds}::text[])
            ${min ? Prisma.sql`AND d."created_at" >= ${min}` : Prisma.empty}
            ${max ? Prisma.sql`AND d."created_at" <= ${max}` : Prisma.empty}
        `;
        return Number(result.count);
      }

      return await prisma.display.count({
        where: {
          surveyId,
          ...(createdAt && {
            createdAt: {
              gte: createdAt.min,
              lte: createdAt.max,
            },
          }),
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);

/**
 * The displays of a contact that a viewer of the workspace may see: the contact must be in the
 * workspace's directory (ENG-2290), and the display's survey must belong to the workspace and pass the
 * viewer's survey-visibility clause (ENG-3282). The contact list and its count share it, so they can't drift.
 * Its type is inferred: `@formbricks/database` does not re-export `Prisma.DisplayWhereInput`.
 */
const whereDisplaysOfContact = (
  contactId: string,
  workspaceId: string,
  visibleSurveyWhere: Prisma.SurveyWhereInput
) => ({
  contactId,
  contact: whereContactsOfWorkspace(workspaceId),
  survey:
    Object.keys(visibleSurveyWhere).length > 0
      ? { AND: [{ workspaceId }, visibleSurveyWhere] }
      : { workspaceId },
});

/**
 * Scoped by workspace on purpose: this feeds the contact detail page, which is reached through a
 * workspace id in the URL. A contact id alone is not a tenant boundary, so the contact must be in the
 * workspace's contact directory. A shared directory shares its contacts, not their displays: only
 * displays to this workspace's surveys are listed.
 */
export const getDisplaysByContactId = reactCache(
  async (
    contactId: string,
    workspaceId: string,
    /** ENG-3282: the viewer's survey-visibility clause, applied to each display's survey. */
    visibleSurveyWhere: Prisma.SurveyWhereInput,
    /** ENG-7962: one page of the contact's activity timeline, never every display. */
    keyset: TCreatedAtKeyset
  ): Promise<Pick<TDisplay, "id" | "createdAt" | "surveyId">[]> => {
    validateInputs([contactId, ZId], [workspaceId, ZId], [keyset, ZCreatedAtKeyset]);
    const page = createdAtKeysetArgs(keyset);
    const scope = whereDisplaysOfContact(contactId, workspaceId, visibleSurveyWhere);

    try {
      const displays = await prisma.display.findMany({
        where: page.where ? { AND: [scope, page.where] } : scope,
        select: {
          id: true,
          createdAt: true,
          surveyId: true,
        },
        orderBy: page.orderBy,
        take: page.take,
      });

      return displays;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);

/** The number of displays `getDisplaysByContactId` lists, counted without loading them (ENG-7963). */
export const getDisplayCountByContactId = reactCache(
  async (
    contactId: string,
    workspaceId: string,
    /** ENG-3282: the viewer's survey-visibility clause, applied to each display's survey. */
    visibleSurveyWhere: Prisma.SurveyWhereInput
  ): Promise<number> => {
    validateInputs([contactId, ZId], [workspaceId, ZId]);

    try {
      return await prisma.display.count({
        where: whereDisplaysOfContact(contactId, workspaceId, visibleSurveyWhere),
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);

export const getDisplaysBySurveyIdWithContact = reactCache(
  async (surveyId: string, limit?: number, offset?: number): Promise<TDisplayWithContact[]> => {
    validateInputs(
      [surveyId, ZId],
      [limit, z.int().min(1).optional()],
      [offset, z.int().nonnegative().optional()]
    );

    try {
      const [displays, survey] = await Promise.all([
        prisma.display.findMany({
          where: {
            surveyId,
            contactId: { not: null },
          },
          select: {
            id: true,
            createdAt: true,
            surveyId: true,
            contact: {
              select: {
                id: true,
                directoryId: true,
                attributes: {
                  where: {
                    attributeKey: {
                      key: { in: ["email", "userId"] },
                    },
                  },
                  select: {
                    attributeKey: { select: { key: true } },
                    value: true,
                  },
                },
              },
            },
          },
          orderBy: { createdAt: "desc" },
          take: limit,
          skip: offset,
        }),
        prisma.survey.findUnique({
          where: { id: surveyId },
          select: { workspace: { select: { contactDirectoryId: true } } },
        }),
      ]);
      const workspaceDirectoryId = survey?.workspace.contactDirectoryId ?? null;

      return displays.map((display) => {
        if (!display.contact) {
          return { id: display.id, createdAt: display.createdAt, surveyId: display.surveyId, contact: null };
        }
        // A contact the workspace no longer reaches (decision 8): its current email and userId belong to
        // another directory, so only its id goes out, marked unavailable.
        if (!isContactReachable(display.contact.directoryId, workspaceDirectoryId)) {
          return {
            id: display.id,
            createdAt: display.createdAt,
            surveyId: display.surveyId,
            contact: { id: display.contact.id, attributes: {}, unavailable: true },
          };
        }
        return {
          id: display.id,
          createdAt: display.createdAt,
          surveyId: display.surveyId,
          contact: {
            id: display.contact.id,
            attributes: Object.fromEntries(
              display.contact.attributes.map((attr) => [attr.attributeKey.key, attr.value])
            ),
          },
        };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);

export const getDisplayForResponseValidation = async (
  displayId: string,
  tx?: Prisma.TransactionClient
): Promise<{
  surveyId: string;
  workspaceId: string;
  responseId: string | null;
  contactId: string | null;
} | null> => {
  validateInputs([displayId, ZId]);
  const client = tx ?? prisma;
  try {
    const display = await client.display.findUnique({
      where: { id: displayId },
      select: {
        surveyId: true,
        contactId: true,
        response: { select: { id: true } },
        survey: { select: { workspaceId: true } },
      },
    });
    if (!display) return null;
    return {
      surveyId: display.surveyId,
      workspaceId: display.survey.workspaceId,
      responseId: display.response?.id ?? null,
      contactId: display.contactId,
    };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) throw new DatabaseError(error.message);
    throw error;
  }
};

export const assertDisplayOwnership = async (
  displayId: string,
  workspaceId: string,
  surveyId: string,
  contactId: string | null,
  tx?: Prisma.TransactionClient
): Promise<void> => {
  const reason = await findDisplayRejectionReason(displayId, workspaceId, surveyId, contactId, tx);
  if (reason) {
    // The public client-response routes echo this error, so the reason stays in the log (ENG-2240).
    // The id is client-supplied and unbounded; a cuid is 25 characters.
    logger.warn(
      { displayId: displayId.slice(0, 64), workspaceId, surveyId, reason },
      "Rejected displayId on response create"
    );
    throw new InvalidInputError(DISPLAY_REJECTED_MESSAGE);
  }
};

type TDisplayForResponseValidation = Awaited<ReturnType<typeof getDisplayForResponseValidation>>;

/** `getDisplayForResponseValidation`, with a malformed id (it fails the cuid2 check before the lookup) as a value. */
const readDisplayForResponseValidation = async (
  displayId: string,
  tx?: Prisma.TransactionClient
): Promise<TDisplayForResponseValidation | "malformed_id"> => {
  try {
    return await getDisplayForResponseValidation(displayId, tx);
  } catch (error) {
    if (error instanceof ValidationError) return "malformed_id";
    throw error;
  }
};

const findDisplayRejectionReason = async (
  displayId: string,
  workspaceId: string,
  surveyId: string,
  contactId: string | null,
  tx?: Prisma.TransactionClient
): Promise<TDisplayRejectionReason | null> => {
  const display = await readDisplayForResponseValidation(displayId, tx);
  if (display === "malformed_id") return display;
  return getDisplayRejectionReason(display, workspaceId, surveyId, contactId);
};

type TDisplayRejectionReason =
  | "malformed_id"
  | "not_found"
  | "different_workspace"
  | "different_survey"
  | "already_linked"
  | "different_contact";

const getDisplayRejectionReason = (
  display: TDisplayForResponseValidation,
  workspaceId: string,
  surveyId: string,
  contactId: string | null
): TDisplayRejectionReason | null => {
  if (!display) return "not_found";
  if (display.workspaceId !== workspaceId) return "different_workspace";
  if (display.surveyId !== surveyId) return "different_survey";
  if (display.responseId) return "already_linked";
  if (display.contactId !== null && display.contactId !== contactId) return "different_contact";
  return null;
};

/**
 * Whether a caller-supplied `displayId` can be linked to a NEW response of `surveyId`: the display
 * exists, belongs to that survey, and no response claims it yet. The management create paths (v1, v2)
 * use it; the v2 update path applies its own rule (unclaimed or claimed by the response being updated)
 * over the same `getDisplayForResponseValidation` query.
 *
 * Display <-> Response is one-to-one, so connecting a display of another workspace either fails or moves
 * that display onto this response and corrupts the other tenant's display and completion counts, and
 * connecting one already linked to another response of the same survey silently moves it off that
 * response.
 * "Does not exist", "malformed id", "belongs elsewhere" and "already linked" are deliberately the same
 * `false`: telling them apart would make the endpoint a cross-tenant existence oracle for display ids.
 * Callers map `false` to one uniform not-found. The client APIs use `assertDisplayOwnership` instead,
 * which logs the reason and returns one uniform message (ENG-2240).
 */
export const isDisplayLinkableToNewResponse = async (
  displayId: string,
  surveyId: string,
  tx?: Prisma.TransactionClient
): Promise<boolean> => {
  const display = await readDisplayForResponseValidation(displayId, tx);
  if (display === "malformed_id" || display === null) return false;
  return display.surveyId === surveyId && display.responseId === null;
};

export const deleteDisplay = async (displayId: string, tx?: Prisma.TransactionClient): Promise<TDisplay> => {
  validateInputs([displayId, ZId]);
  try {
    const prismaClient = tx ?? prisma;
    const display = await prismaClient.display.delete({
      where: {
        id: displayId,
      },
      select: selectDisplay,
    });

    return display;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};
