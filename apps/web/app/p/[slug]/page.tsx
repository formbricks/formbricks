import { notFound, redirect } from "next/navigation";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getLinkPathForSlug } from "@/modules/survey/link/lib/link-entry";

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

  // The address of the Link that owns the slug (ADR 0114). A survey /s/<id> would 404 (draft, archived,
  // non-link) 404s here too, so the slug doesn't give away its id (ENG-4032).
  const linkPath = await getLinkPathForSlug(slug);
  if (!linkPath) {
    return notFound();
  }

  // Preserve query params (suId, lang, etc.)
  const queryString = new URLSearchParams(
    Object.entries(searchParams).filter(([_, v]) => v !== undefined) as [string, string][]
  ).toString();

  const redirectUrl = queryString ? `${linkPath}?${queryString}` : linkPath;

  return redirect(redirectUrl);
}
