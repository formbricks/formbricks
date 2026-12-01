"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";

/** The query client of the brand kit pages outside the survey editor: Brand kits, the kit editor, Appearance. */
export const BrandKitsQueryClientProvider = ({ children }: Readonly<{ children: ReactNode }>) => {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { mutations: { retry: false } } }));

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
};
