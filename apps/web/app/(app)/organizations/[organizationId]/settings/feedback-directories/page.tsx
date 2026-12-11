import { redirect } from "next/navigation";
import { organizationSettingsPath } from "@/modules/settings/lib/routes";

/** The page moved to /settings/feedback-datasets; old links and bookmarks land there. */
const Page = async (props: Readonly<{ params: Promise<{ organizationId: string }> }>) => {
  const { organizationId } = await props.params;
  redirect(organizationSettingsPath(organizationId, "feedback-datasets"));
};

export default Page;
