import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, createElement } from "react";
import { DashboardViewAsContext } from "../dashboard-view-as";

export const dashboardQueryWrapper = (client: QueryClient, viewAs: string | null) => {
  const Wrapper = ({ children }: Readonly<{ children: ReactNode }>) =>
    createElement(
      QueryClientProvider,
      { client },
      createElement(DashboardViewAsContext.Provider, { value: viewAs }, children)
    );
  Wrapper.displayName = "DashboardQueryWrapper";
  return Wrapper;
};
