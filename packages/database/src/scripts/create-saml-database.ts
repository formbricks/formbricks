import { logger } from "@formbricks/logger";
import { loggableError } from "@formbricks/logger/loggable-error";
import { PrismaClient } from "../prisma";
import { createPrismaPgAdapter } from "../prisma-adapter";

const createSamlDatabase = async (): Promise<void> => {
  const samlDatabaseUrl = process.env.SAML_DATABASE_URL;

  if (!samlDatabaseUrl) {
    return;
  }

  const urlRegex =
    /^(?<protocol>postgresql|postgres):\/\/(?<username>[^:]+):(?<password>[^@]+)@(?<host>[^:/]+):(?<port>\d+)\/(?<database>[^?]+)(?<temp1>\?(?<query>.*))?$/;
  const urlMatch = urlRegex.exec(samlDatabaseUrl);
  const dbName = urlMatch?.groups?.database;

  if (!dbName) {
    return;
  }

  // Create a Prisma client to connect to the default database
  const defaultDatabaseUrl = samlDatabaseUrl.replace(`/${dbName}`, "/postgres");
  const prisma = new PrismaClient({ adapter: createPrismaPgAdapter(defaultDatabaseUrl).adapter });

  try {
    // Check if the database exists
    const result = await prisma.$queryRaw`
      SELECT 1 FROM pg_database WHERE datname = ${dbName}
    `;

    // If the database exists, the query will return a result
    if (Array.isArray(result) && result.length > 0) {
      return;
    }

    await prisma.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`);

    logger.info(`Database '${dbName}' created successfully.`);
  } catch (error) {
    logger.error(loggableError(error), `Error creating database '${dbName}'`);
    return;
  } finally {
    await prisma.$disconnect();
  }
};

createSamlDatabase()
  .then(() => {
    process.exit(0);
  })
  .catch((error: unknown) => {
    logger.error(loggableError(error), "Error creating SAML database");
  });
