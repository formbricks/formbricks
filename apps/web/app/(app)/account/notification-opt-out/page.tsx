import { SettingsIcon } from "lucide-react";
import Link from "next/link";
import { z } from "zod";
import { NOTIFICATION_SWITCH_TYPES } from "@/app/(app)/workspaces/[workspaceId]/settings/account/notifications/lib/notification-switch-id";
import { getTranslate } from "@/lingodotdev/server";
import { ApiQueryClientProvider } from "@/modules/api/components/api-query-client-provider";
import { accountSettingsPath } from "@/modules/settings/lib/routes";
import { Button } from "@/modules/ui/components/button";
import { NotificationOptOut } from "./NotificationOptOut";

const ZEmailOptOut = z.object({
  type: z.enum(NOTIFICATION_SWITCH_TYPES),
  elementId: z.cuid2(),
});

const Page = async ({
  searchParams,
}: Readonly<{ searchParams: Promise<Record<string, string | string[] | undefined>> }>) => {
  const t = await getTranslate();
  const target = ZEmailOptOut.safeParse(await searchParams);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-50 px-4 py-10">
      <div className="flex w-full max-w-lg flex-col items-start gap-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-xl font-semibold text-slate-900">{t("common.notifications")}</h1>
        <output className="text-base text-slate-700">
          {target.success ? (
            <ApiQueryClientProvider>
              <NotificationOptOut key={target.data.type + target.data.elementId} {...target.data} />
            </ApiQueryClientProvider>
          ) : (
            t("s.link_not_valid")
          )}
        </output>
        <Button asChild className="h-auto min-h-11 whitespace-normal">
          <Link href={accountSettingsPath("notifications")}>
            <SettingsIcon aria-hidden />
            {t("common.account_settings")}
          </Link>
        </Button>
      </div>
    </main>
  );
};

export default Page;
