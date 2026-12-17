import { BrandKitEditorPage } from "@/modules/brand-kits/pages/brand-kit-editor-page";

const Page = (
  props: Readonly<{
    params: Promise<{ organizationId: string; brandKitId: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
  }>
) => {
  return BrandKitEditorPage(props);
};

export default Page;
