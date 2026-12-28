import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { Skeleton } from "@/modules/ui/components/skeleton";
import { SkeletonLoader } from "@/modules/ui/components/skeleton-loader";

const Loading = () => (
  <PageContentWrapper>
    <div className="space-y-6" aria-busy="true">
      <Skeleton className="h-9 w-72" />
      <Skeleton className="h-9 w-full max-w-3xl" />
    </div>
    <SkeletonLoader type="responseTable" />
  </PageContentWrapper>
);

export default Loading;
