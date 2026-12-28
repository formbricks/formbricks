import { SettingsIcon } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import {
  getNotificationTarget,
  readNotificationSettings,
} from "@/app/(app)/workspaces/[workspaceId]/settings/account/notifications/lib/notification-settings";
import {
  NOTIFICATION_SWITCH_TYPES,
  isNotificationSwitchChecked,
  notificationSwitchPatch,
} from "@/app/(app)/workspaces/[workspaceId]/settings/account/notifications/lib/notification-switch-id";
import { ZNotificationTargetId } from "@/app/api/internal/users/me/schemas";
import { isSurveyVisibilityReady } from "@/lib/authzed/scope-readiness";
import { getUser } from "@/lib/user/service";
import { getTranslate } from "@/lingodotdev/server";
import { ApiQueryClientProvider } from "@/modules/api/components/api-query-client-provider";
import { getSession } from "@/modules/auth/lib/session";
import { accountSettingsPath } from "@/modules/settings/lib/routes";
import { Button } from "@/modules/ui/components/button";
import { Card } from "@/modules/ui/components/card";
import { H1 } from "@/modules/ui/components/typography";
import { NotificationOptOut } from "./NotificationOptOut";

const ZEmailOptOut = z.object({
  type: z.enum(NOTIFICATION_SWITCH_TYPES),
  elementId: ZNotificationTargetId,
});

const getOptOut = async (userId: string, { type, elementId }: z.infer<typeof ZEmailOptOut>) => {
  const toggle = notificationSwitchPatch(type, elementId, false);
  const [user, target] = await Promise.all([
    getUser(userId),
    isSurveyVisibilityReady().then((ready) => getNotificationTarget(userId, toggle, ready)),
  ]);
  if (!user || !target) return null;
  const enabled = isNotificationSwitchChecked(
    readNotificationSettings(user.notificationSettings),
    type,
    elementId
  );
  return { name: target.name, email: user.email, enabled, toggle: { ...toggle, expectedUserId: userId } };
};

const Page = async ({
  searchParams,
}: Readonly<{ searchParams: Promise<Record<string, string | string[] | undefined>> }>) => {
  const session = await getSession();
  if (!session?.user) redirect("/auth/login");
  const t = await getTranslate();
  const target = ZEmailOptOut.safeParse(await searchParams);
  const optOut = target.success ? await getOptOut(session.user.id, target.data) : null;

  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-50 px-4 py-10">
      <Card className="flex w-full max-w-lg min-w-0 flex-col items-start gap-4 p-6 wrap-anywhere">
        <H1 className="text-xl font-semibold text-slate-900 lg:text-xl">{t("common.notifications")}</H1>
        {optOut ? (
          <>
            <div>
              <p className="line-clamp-2 font-medium text-slate-900">{optOut.name}</p>
              <p className="text-sm text-slate-600">{optOut.email}</p>
            </div>
            <ApiQueryClientProvider>
              <NotificationOptOut toggle={optOut.toggle} enabled={optOut.enabled} />
            </ApiQueryClientProvider>
          </>
        ) : (
          <output>{t("s.link_not_valid")}</output>
        )}
        <Button variant="secondary" asChild className="h-auto min-h-11 whitespace-normal max-sm:hidden">
          <Link href={accountSettingsPath("notifications")}>
            <SettingsIcon aria-hidden />
            {t("common.account_settings")}
          </Link>
        </Button>
      </Card>
    </main>
  );
};

export default Page;
