import { type ReactNode } from "react";
import { ApiQueryClientProvider } from "@/modules/api/components/api-query-client-provider";

const SurveysLayout = ({ children }: { readonly children: ReactNode }) => {
  return <ApiQueryClientProvider>{children}</ApiQueryClientProvider>;
};

export default SurveysLayout;
