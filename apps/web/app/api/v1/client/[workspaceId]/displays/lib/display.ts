import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { TDisplayCreateInput, ZDisplayCreateInput } from "@formbricks/types/displays";
import { DatabaseError, InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { uniqueAttributeKey } from "@/lib/contacts/attribute-key-scope";
import { validateInputs } from "@/lib/utils/validate";
import { checkWriteDistribution } from "@/modules/distributions/lib/write-distribution";
import { requireWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { getCreativeAttribution } from "@/modules/ee/creatives/lib/attribution";
import { getContactByUserId } from "./contact";

export const createDisplay = async (displayInput: TDisplayCreateInput): Promise<{ id: string }> => {
  validateInputs([displayInput, ZDisplayCreateInput]);

  const { workspaceId, userId, surveyId, creativeId, distributionId, source } = displayInput;

  try {
    // The survey is checked before anything else, because a `userId` below may create a contact: this
    // endpoint is public, so a missing or closed survey must not let a caller add contacts.
    // Status only: this runs once per survey shown, so it never loads the survey's content or its
    // stored custom CSS. The creative lookup only runs when a creative's click opened the survey.
    const [survey, openedBy] = await Promise.all([
      prisma.survey.findUnique({
        where: {
          id: surveyId,
          workspaceId,
        },
        select: { status: true, type: true },
      }),
      creativeId ? getCreativeAttribution({ creativeId, workspaceId, surveyId }) : null,
    ]);
    if (!survey) {
      throw new ResourceNotFoundError("Survey", surveyId);
    }

    if (survey.status !== "inProgress") {
      throw new InvalidInputError("Survey is not accepting submissions");
    }

    // The opens of each distribution (ADR 0113): refused like a closed survey when it isn't open.
    const distributionCheck = await checkWriteDistribution({
      survey: { id: surveyId, type: survey.type },
      distributionId,
    });
    if (distributionCheck.refused) {
      throw new InvalidInputError("Distribution is not accepting submissions");
    }

    let contact: { id: string } | null = null;
    if (userId) {
      // Throws for a workspace with no directory, before anything is created.
      const { id: directoryId } = await requireWorkspaceContactDirectory(workspaceId);
      contact = await getContactByUserId(directoryId, userId);
      contact ??= await prisma.contact.create({
        data: {
          directoryId,
          workspaceId,
          attributes: {
            create: {
              attributeKey: {
                connect: uniqueAttributeKey(directoryId, "userId"),
              },
              value: userId,
            },
          },
        },
      });
    }

    const display = await prisma.display.create({
      data: {
        survey: {
          connect: {
            id: surveyId,
          },
        },

        ...(contact && {
          contact: {
            connect: {
              id: contact.id,
            },
          },
        }),
        ...(openedBy && { creativeId: openedBy.id }),
        ...(distributionCheck.distribution && {
          distribution: { connect: { id: distributionCheck.distribution.id } },
          ...(source && { source }),
        }),
      },
      select: { id: true, contactId: true, surveyId: true },
    });

    return display;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};
