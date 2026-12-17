import { BrandKitsPage } from "@/modules/brand-kits/pages/brand-kits-page";

const Page = (props: Readonly<{ params: Promise<{ organizationId: string }> }>) => {
  return BrandKitsPage(props);
};

export default Page;
