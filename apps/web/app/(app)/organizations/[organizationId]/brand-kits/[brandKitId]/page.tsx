import { BrandKitEditorPage } from "@/modules/brand-kits/pages/brand-kit-editor-page";

const Page = (props: Readonly<{ params: Promise<{ organizationId: string; brandKitId: string }> }>) => {
  return BrandKitEditorPage(props);
};

export default Page;
