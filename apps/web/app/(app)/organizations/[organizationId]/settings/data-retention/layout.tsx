import type { ReactNode } from "react";
import { SETTINGS_ITEM_FEATURES } from "@/app/(app)/workspaces/[workspaceId]/lib/settings-sections";
import { DataRetentionLayout } from "@/modules/ee/data-retention/layout";
import { organizationFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";

export const generateMetadata = organizationFeatureMetadata(SETTINGS_ITEM_FEATURES.dataRetention);

const Layout = (props: Readonly<{ params: Promise<{ organizationId: string }>; children: ReactNode }>) =>
  DataRetentionLayout(props);

export default Layout;
