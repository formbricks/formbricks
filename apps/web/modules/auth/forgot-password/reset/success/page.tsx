import { getTranslate } from "@/lingodotdev/server";
import { BackToLoginButton } from "@/modules/auth/components/back-to-login-button";
import { FormWrapper } from "@/modules/auth/components/form-wrapper";
import {
  RESET_OTHER_SESSIONS_ACTIVE,
  RESET_OTHER_SESSIONS_PARAM,
} from "@/modules/auth/forgot-password/reset/constants";

interface ResetPasswordSuccessPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export const ResetPasswordSuccessPage = async ({ searchParams }: Readonly<ResetPasswordSuccessPageProps>) => {
  const t = await getTranslate();
  // The password changed either way; this only says whether every other device is signed out too.
  const otherSessionsActive =
    (await searchParams)[RESET_OTHER_SESSIONS_PARAM] === RESET_OTHER_SESSIONS_ACTIVE;
  return (
    <FormWrapper>
      <div>
        <h1 className="mb-4 text-center leading-2 font-bold">
          {t("auth.forgot-password.reset.success.heading")}
        </h1>
        <p className="text-center">
          {otherSessionsActive
            ? t("auth.forgot-password.reset.success.other_sessions_active")
            : t("auth.forgot-password.reset.success.text")}
        </p>
        <div className="mt-3 text-center">
          <BackToLoginButton />
        </div>
      </div>
    </FormWrapper>
  );
};
