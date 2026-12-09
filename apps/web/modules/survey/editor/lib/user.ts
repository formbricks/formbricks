import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { TUserLocale } from "@formbricks/types/user";

export const getUserEmail = reactCache(async (userId: string): Promise<string | null> => {
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });

    if (!user) {
      return null;
    }

    return user.email;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
});

export const getUserLocale = reactCache(async (id: string): Promise<TUserLocale | undefined> => {
  try {
    const user = await prisma.user.findUnique({
      where: {
        id,
      },
      select: {
        locale: true,
      },
    });

    if (!user) {
      return undefined;
    }
    // oxlint-disable-next-line typescript/no-unsafe-return -- PrismaJson.Locale does not resolve in apps/web until ENG-7897
    return user.locale;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
});
