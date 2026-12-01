import { HydrationBoundary, dehydrate } from "@tanstack/react-query";
import { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { DEFAULT_LOCALE, IS_FORMBRICKS_CLOUD, SURVEYS_PER_PAGE } from "@/lib/constants";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { resolveDefaultSurveyLanguage } from "@/lib/i18n/default-survey-language";
import { getBillingFallbackPath } from "@/lib/membership/navigation";
import { getPostHogFeatureFlag } from "@/lib/posthog/get-feature-flag";
import { getUserLocale } from "@/lib/user/service";
import { getTranslate } from "@/lingodotdev/server";
import { makeQueryClient } from "@/modules/api/lib/query-client";
import { getSurveyAIAvailability } from "@/modules/survey/lib/get-survey-ai-availability";
import { getWorkspaceWithTeamIds } from "@/modules/survey/lib/workspace";
import { SurveysList } from "@/modules/survey/list/components/survey-list";
import { prefetchSurveyList } from "@/modules/survey/list/lib/prefetch-survey-list";
import { getSurveyFilterProperties } from "@/modules/survey/list/lib/table-filters";
import { getSurveyVisibilityUiGate } from "@/modules/survey/visibility/lib/gate";
import { getWorkspaceAuth } from "@/modules/workspaces/lib/utils";

interface SurveyTemplateProps {
  readonly params: Promise<{
    workspaceId: string;
  }>;
  readonly searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

// Runs the page's own access check first: a workspace the page 404s on (missing or not this user's)
// then 404s here too, so the tab takes the not-found page's title rather than "Surveys".
export const generateMetadata = async ({ params }: SurveyTemplateProps): Promise<Metadata> => {
  await getWorkspaceAuth((await params).workspaceId);
  const t = await getTranslate();

  return { title: t("common.surveys") };
};

/** Next's `searchParams` object as `URLSearchParams`, repeated keys kept. */
const toUrlSearchParams = (record: Record<string, string | string[] | undefined>): URLSearchParams => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(record)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) params.append(key, item);
    }
  }
  return params;
};

export const SurveysPage = async ({
  params: paramsProps,
  searchParams: searchParamsProps,
}: SurveyTemplateProps) => {
  const publicDomain = getPublicDomain();
  const params = await paramsProps;

  const workspace = await getWorkspaceWithTeamIds(params.workspaceId);

  if (!workspace) {
    return notFound();
  }

  const { session, isBilling, isReadOnly } = await getWorkspaceAuth(params.workspaceId);

  if (isBilling) {
    return redirect(getBillingFallbackPath(workspace.organizationId, IS_FORMBRICKS_CLOUD));
  }

  const currentWorkspaceChannel = workspace.config.channel ?? null;
  const [locale, featuredTemplatesVariant, { isAIAvailable, aiUnavailableReason }, surveyVisibilityGate] =
    await Promise.all([
      getUserLocale(session.user.id).then((l) => l ?? DEFAULT_LOCALE),
      getPostHogFeatureFlag(session.user.id, "a-b_surveys_featured-templates-create-with-ai"),
      getSurveyAIAvailability(workspace.organizationId, { isReadOnly }),
      getSurveyVisibilityUiGate(workspace.organizationId),
    ]);
  // The list's first page, read on the server and handed to the client cache, so the page arrives with
  // its surveys instead of a skeleton (ENG-1559). The filter properties start the way the client's do:
  // visibility controls follow the gate until a request says otherwise.
  const queryClient = makeQueryClient();
  await prefetchSurveyList({
    queryClient,
    workspaceId: workspace.id,
    organizationId: workspace.organizationId,
    limit: SURVEYS_PER_PAGE,
    searchParams: toUrlSearchParams((await searchParamsProps) ?? {}),
    urlContext: {
      properties: getSurveyFilterProperties(await getTranslate(locale), {
        channel: currentWorkspaceChannel,
        isVisibilityEnabled: surveyVisibilityGate.enforced,
      }),
      channel: currentWorkspaceChannel,
    },
    session,
  });

  const workspaceWithRequiredProps = {
    ...workspace,
    brandColor: workspace.styling?.brandColor?.light ?? null,
    highlightBorderColor: null,
  };

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <SurveysList
        workspace={workspaceWithRequiredProps}
        isReadOnly={isReadOnly}
        publicDomain={publicDomain}
        surveysPerPage={SURVEYS_PER_PAGE}
        currentWorkspaceChannel={currentWorkspaceChannel}
        locale={locale}
        defaultSurveyLanguage={resolveDefaultSurveyLanguage({
          workspaceDefaultLanguage: workspace.config.defaultSurveyLanguage,
          userLocale: locale,
        })}
        isAIAvailable={isAIAvailable}
        aiUnavailableReason={aiUnavailableReason}
        showFeaturedTemplates={featuredTemplatesVariant === "test"}
        surveyVisibilityGate={surveyVisibilityGate}
        currentUserId={session.user.id}
      />
    </HydrationBoundary>
  );
};
