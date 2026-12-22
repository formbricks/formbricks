-- Match NEW_KIT_STYLING in kits.ts only when the workspace needs a fresh kit.
-- Existing kits, including an organization default, keep their styling.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION brand_kit_workspace_default() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  organization_default TEXT;
  favicon TEXT;
BEGIN
  IF NEW."defaultBrandKitId" IS NOT NULL THEN
    RETURN NEW;
  END IF;
  SELECT o."defaultBrandKitId", NULLIF(o."whitelabel"->>'faviconUrl', '')
    INTO organization_default, favicon
    FROM "Organization" o WHERE o."id" = NEW."organizationId"
    FOR NO KEY UPDATE;
  IF organization_default IS NOT NULL THEN
    NEW."defaultBrandKitId" := organization_default;
    RETURN NEW;
  END IF;
  NEW."defaultBrandKitId" := 'c' || left(replace(gen_random_uuid()::TEXT, '-', ''), 24);
  INSERT INTO "BrandKit" ("id", "created_at", "updated_at", "name", "organizationId", "styling", "faviconUrl", "availability")
  VALUES (
    NEW."defaultBrandKitId", now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC',
    brand_kit_free_name(NEW."organizationId", NEW."name"), NEW."organizationId",
    '{
      "allowStyleOverwrite": true,
      "pageFont": true,
      "brandColor": {"light": "#2563eb"},
      "buttonBgColor": {"light": "#2563eb"},
      "progressIndicatorBgColor": {"light": "#2563eb"}
    }'::JSONB, favicon, 'workspaces'
  );
  RETURN NEW;
END;
$$;

COMMIT;
