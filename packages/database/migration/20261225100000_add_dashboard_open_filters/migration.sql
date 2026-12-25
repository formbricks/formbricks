-- ENG-8563: a dashboard's Open filters, pinned for everyone with defaults each person can change. They have
-- a column of their own because the previous release refuses to serve a dashboard whose "filters" holds an
-- entry it cannot read; it ignores this column, and its writes leave it as it is. A constant default is
-- metadata only. Guarded, so the file reruns on a database built with `db:push`.
BEGIN;
SET LOCAL lock_timeout = '1s';

ALTER TABLE "Dashboard" ADD COLUMN IF NOT EXISTS "openFilters" JSONB NOT NULL DEFAULT '[]';

COMMIT;
