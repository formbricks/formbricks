import { createAppPrismaClientOptions } from "./client-options";
import { PrismaClient } from "./prisma";

const prismaClientSingleton = (): PrismaClient => {
  return new PrismaClient({
    ...createAppPrismaClientOptions(),
    ...(process.env.DEBUG === "1" && {
      log: ["query", "info"],
    }),
  });
};

const globalForPrisma = globalThis as typeof globalThis & {
  prisma?: PrismaClient;
};

// Next.js can evaluate this module from several server bundles in one process.
// Share the client and its PostgreSQL pool across those bundles in every environment.
export const prisma = (globalForPrisma.prisma ??= prismaClientSingleton());
