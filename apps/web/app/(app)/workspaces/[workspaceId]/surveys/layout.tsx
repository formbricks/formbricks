import { type ReactNode } from "react";
import { ApiQueryClientProvider } from "@/modules/api/components/api-query-client-provider";

const SurveysLayout = ({ children }: { readonly children: ReactNode }) => {
  // staleTime 0 keeps every query under /surveys refetching on mount, as before. Only the survey list,
  // whose first page the server prefetches, sets the house window on its own query (`useSurveys`).
  return <ApiQueryClientProvider staleTime={0}>{children}</ApiQueryClientProvider>;
};

export default SurveysLayout;
