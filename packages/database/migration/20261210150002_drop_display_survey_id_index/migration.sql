-- ENG-3786: drop "Display_surveyId_idx". The previous migration built "Display_surveyId_created_at_idx",
-- whose leading column serves every lookup this one served, so previous-release pods keep an index for
-- their reads.
--
-- A concurrent drop never blocks reads or writes, and it must be the only statement in its file: anything
-- else, even a `SET lock_timeout`, makes Prisma send the file as one string that PostgreSQL runs as a
-- transaction, where CONCURRENTLY fails (packages/database/README.md, "How Prisma applies a migration file").
-- It runs with the session's lock_timeout, which every other migration resets after itself.
-- squawk-ignore require-lock-timeout
DROP INDEX CONCURRENTLY IF EXISTS "Display_surveyId_idx";
