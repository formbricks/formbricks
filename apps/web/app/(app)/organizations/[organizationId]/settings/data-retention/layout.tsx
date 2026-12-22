import type { ReactNode } from "react";
import { DataRetentionLayout } from "@/modules/ee/data-retention/layout";
import { organizationFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";

export const generateMetadata = organizationFeatureMetadata("data-retention");

const Layout = (props: Readonly<{ params: Promise<{ organizationId: string }>; children: ReactNode }>) =>
  DataRetentionLayout(props);

export default Layout;
