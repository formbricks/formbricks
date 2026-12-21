import { notFound, redirect } from "next/navigation";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getSurveyBySlug } from "@/modules/survey/lib/slug";
import { getSurveyLinkPath } from "@/modules/survey/lib/survey-link";
import { isLinkSurveyServable } from "@/modules/survey/link/lib/public-access";

interface PrettyUrlPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function PrettyUrlPage(props: PrettyUrlPageProps) {
  const { slug } = await props.params;
  const searchParams = await props.searchParams;

  if (IS_FORMBRICKS_CLOUD) {
    return notFound();
  }

  const survey = await getSurveyBySlug(slug);
  // A survey /s/<id> would 404 (draft, archived, non-link) 404s here too, so the slug doesn't give away its
  // id (ENG-4032).
  if (!survey || !isLinkSurveyServable(survey)) {
    return notFound();
  }

  // Preserve query params (suId, lang, etc.)
  const queryString = new URLSearchParams(
    Object.entries(searchParams).filter(([_, v]) => v !== undefined) as [string, string][]
  ).toString();

  const baseUrl = getSurveyLinkPath(survey.id);
  const redirectUrl = queryString ? `${baseUrl}?${queryString}` : baseUrl;

  return redirect(redirectUrl);
}
