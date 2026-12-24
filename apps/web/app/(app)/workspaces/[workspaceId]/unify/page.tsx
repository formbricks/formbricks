import { redirect } from "next/navigation";

export { generateMetadata } from "./metadata";

export default async function UnifyPage(props: { params: Promise<{ workspaceId: string }> }) {
  const params = await props.params;
  redirect(`/workspaces/${params.workspaceId}/unify/feedback-records`);
}
