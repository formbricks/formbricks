import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import {
  TDisplayCreateInputV2,
  ZDisplayCreateInputV2,
} from "@/app/api/v2/client/[workspaceId]/displays/types/display";
import { validateInputs } from "@/lib/utils/validate";
import { checkWriteDistribution } from "@/modules/distributions/lib/write-distribution";
import { getCreativeAttribution } from "@/modules/ee/creatives/lib/attribution";
import { doesContactExistInWorkspace } from "./contact";

export const createDisplay = async (displayInput: TDisplayCreateInputV2): Promise<{ id: string }> => {
  validateInputs([displayInput, ZDisplayCreateInputV2]);

  const { contactId, surveyId, workspaceId, creativeId, distributionId, source } = displayInput;

  try {
    // The three lookups are independent reads, so they run together: this runs once per survey shown.
    // The survey lookup reads the status only, never the survey's content or its stored custom CSS.
    // The creative lookup only runs when a creative's click opened the survey.
    const [contactExists, survey, openedBy] = await Promise.all([
      contactId ? doesContactExistInWorkspace(contactId, workspaceId) : false,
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

    const display = await prisma.display.create({
      data: {
        survey: {
          connect: {
            id: surveyId,
          },
        },

        ...(contactExists && {
          contact: {
            connect: {
              id: contactId,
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
