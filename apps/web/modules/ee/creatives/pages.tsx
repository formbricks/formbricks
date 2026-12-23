import { notFound } from "next/navigation";
import { zLocaleCode } from "@formbricks/api-v3-schemas";
import { serializeV3Creative } from "@/app/api/v3/creatives/lib/serializers";
import { getActionClasses } from "@/lib/actionClass/service";
import { IS_FORMBRICKS_CLOUD, IS_STORAGE_CONFIGURED } from "@/lib/constants";
import { resolveDefaultSurveyLanguage } from "@/lib/i18n/default-survey-language";
import { getUserLocale } from "@/lib/user/service";
import { getTranslate } from "@/lingodotdev/server";
import { getSurveyBrandKitLook } from "@/modules/brand-kits/lib/service";
import { getFeatureAccessMap } from "@/modules/entitlements/lib/feature-access";
import { workspaceFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";
import { getWorkspaceLanguages } from "@/modules/survey/editor/lib/workspace";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { FeatureUpsellProvider } from "@/modules/upsell/components/feature-upsell-context";
import { CreativesHeaderActions } from "./components/creatives-header-actions";
import { CreativesList } from "./components/creatives-list";
import { CreativeEditor } from "./components/editor/creative-editor";
import { CreativeSummary } from "./components/summary/creative-summary";
import { authorizeCreativePage } from "./lib/authorization";
import { toLinkedSurveyOption } from "./lib/destination-options";
import { getPopupHeldSurveyId } from "./lib/popup";
import { getCreativesRouteAuth } from "./lib/route-auth";

// Server entry points for the Creatives routes. Each runs the Creatives route gate (the workspace auth
// check every product page runs, then a 404 when the workspace has no Creatives access), then reads the
// real creative or leaves the reading to the page's API v3 calls.

type TWorkspaceParams = Promise<{ workspaceId: string }>;
type TCreativeParams = Promise<{ workspaceId: string; creativeId: string }>;

export const generateCreativesMetadata = workspaceFeatureMetadata("creatives", "common.creatives");

// The list reads `/api/v3/creatives` in the browser; the server only decides who may write.
export const CreativesListPage = async ({ params }: Readonly<{ params: TWorkspaceParams }>) => {
  const { workspaceId } = await params;
  const { workspace, session, isReadOnly } = await getCreativesRouteAuth(workspaceId);
  const [t, userLocale] = await Promise.all([getTranslate(), getUserLocale(session.user.id)]);
  // A new creative starts in the language a new survey would (ENG-4003).
  const defaultLanguage = resolveDefaultSurveyLanguage({
    workspaceDefaultLanguage: workspace.config.defaultSurveyLanguage,
    userLocale,
  });

  return (
    <PageContentWrapper>
      <PageHeader
        pageTitle={t("common.creatives")}
        cta={
          <CreativesHeaderActions
            workspaceId={workspaceId}
            isReadOnly={isReadOnly}
            defaultLanguage={defaultLanguage}
          />
        }
      />
      <CreativesList workspaceId={workspaceId} isReadOnly={isReadOnly} />
    </PageContentWrapper>
  );
};

/**
 * The summary on the stored creative, serialized as `GET /api/v3/creatives/{id}` returns it, so the
 * header renders at once; the counts load in the browser from `/api/v3/creatives/{id}/stats`.
 */
export const CreativeSummaryPage = async ({ params }: Readonly<{ params: TCreativeParams }>) => {
  const { workspaceId, creativeId } = await params;
  const [, authorized] = await Promise.all([
    getCreativesRouteAuth(workspaceId),
    authorizeCreativePage({ workspaceId, creativeId }),
  ]);
  if (!authorized) notFound();

  return (
    <CreativeSummary
      workspaceId={workspaceId}
      initialCreative={serializeV3Creative(authorized.record, new Date())}
      isReadOnly={authorized.access === "read"}
    />
  );
};

/**
 * The editor on the stored creative, serialized exactly as `GET /api/v3/creatives/{id}` returns it, so
 * the client starts from the resource its saves get back. Members who can only read see it read-only,
 * as everyone sees an archived creative.
 */
export const CreativeEditorPage = async ({ params }: Readonly<{ params: TCreativeParams }>) => {
  const { workspaceId, creativeId } = await params;
  const [{ isOwner, isManager }, authorized] = await Promise.all([
    getCreativesRouteAuth(workspaceId),
    authorizeCreativePage({ workspaceId, creativeId }),
  ]);
  if (!authorized) notFound();
  const { workspace, organization, record } = authorized;

  const [actionClasses, featureAccess, workspaceLanguages, linkedSurveyBrandKit] = await Promise.all([
    getActionClasses(workspaceId),
    getFeatureAccessMap(organization.id),
    getWorkspaceLanguages(workspaceId),
    // The kit of the survey it opens gives its style defaults (ENG-7665).
    record.survey ? getSurveyBrandKitLook(record.survey.id) : null,
  ]);

  const initialCreative = serializeV3Creative(record, new Date());
  // The survey a Pop-up's Survey item holds takes the held-survey rules; one its Button opens is a
  // Destination survey like any other.
  const holdsSurvey =
    initialCreative.type === "popup" && getPopupHeldSurveyId(initialCreative.content) !== null;

  // Creative texts are keyed by canonical codes only, as the v3 API takes them (ENG-4003).
  const workspaceLanguageCodes = workspaceLanguages
    .map(({ code }) => code)
    .filter((code) => zLocaleCode.safeParse(code).success);

  return (
    // The Custom CSS panel's upsell reads the access map from here.
    <FeatureUpsellProvider
      value={{
        featureAccess,
        organizationId: organization.id,
        isFormbricksCloud: IS_FORMBRICKS_CLOUD,
        isOwnerOrManager: isOwner || isManager,
      }}>
      <CreativeEditor
        workspaceId={workspaceId}
        siteName={workspace.name}
        initialCreative={initialCreative}
        // Only the survey it already opens (or a Pop-up holds): the picker searches the ones the editor can
        // read (ENG-3868).
        linkedSurvey={record.survey ? toLinkedSurveyOption(record.survey, { held: holdsSurvey }) : null}
        actionOptions={actionClasses.map(({ id, name }) => ({ id, name }))}
        defaultKitStyling={workspace.styling}
        linkedSurveyBrandKit={linkedSurveyBrandKit}
        customCss={{
          planAllowed: featureAccess["custom-css"] === "on",
        }}
        workspaceLanguageCodes={workspaceLanguageCodes}
        isInAppBrandingEnabled={workspace.inAppSurveyBranding}
        isStorageConfigured={IS_STORAGE_CONFIGURED}
        isReadOnly={authorized.access === "read"}
      />
    </FeatureUpsellProvider>
  );
};
