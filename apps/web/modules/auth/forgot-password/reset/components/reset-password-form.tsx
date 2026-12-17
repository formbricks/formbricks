"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter, useSearchParams } from "next/navigation";
import { SubmitHandler, useForm } from "react-hook-form";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import {
  INVALID_PASSWORD_RESET_TOKEN_ERROR_CODE,
  PASSWORD_COMPROMISED_ERROR_CODE,
} from "@formbricks/types/errors";
import { ZUserPassword } from "@formbricks/types/user";
import { getV3ApiErrorMessage, getV3ApiErrorReason } from "@/modules/api/lib/v3-client";
import {
  RESET_OTHER_SESSIONS_ACTIVE,
  RESET_OTHER_SESSIONS_PARAM,
} from "@/modules/auth/forgot-password/reset/constants";
import { completePasswordReset } from "@/modules/auth/lib/pre-login-api-client";
import { PasswordChecks } from "@/modules/auth/signup/components/password-checks";
import { Button } from "@/modules/ui/components/button";
import { FormField } from "@/modules/ui/components/form";
import { PasswordInput } from "@/modules/ui/components/password-input";

const ZPasswordResetForm = z.object({
  password: ZUserPassword,
  confirmPassword: ZUserPassword,
});

type TPasswordResetForm = z.infer<typeof ZPasswordResetForm>;

const passwordInputProps = {
  autoComplete: "new-password",
  placeholder: "*******",
  required: true,
  className: "focus:border-brand-dark focus:ring-brand-dark mt-2 block w-full rounded-md shadow-xs",
};

export const ResetPasswordForm = () => {
  const { t } = useTranslation();
  const searchParams = useSearchParams();
  const router = useRouter();

  const form = useForm<TPasswordResetForm>({
    defaultValues: {
      password: "",
      confirmPassword: "",
    },
    resolver: zodResolver(ZPasswordResetForm),
  });

  const handleSubmit: SubmitHandler<TPasswordResetForm> = async (data) => {
    if (data.password !== data.confirmPassword) {
      toast.error(t("auth.forgot-password.reset.passwords_do_not_match"));
      return;
    }
    const token = searchParams?.get("token");
    if (!token) {
      toast.error(t("auth.forgot-password.reset.no_token_provided"));
      return;
    }
    try {
      const result = await completePasswordReset({ token, password: data.password });
      // The password changed either way; the success page says so, and whether other devices are out.
      router.push(
        result?.otherSessionsSignedOut === false
          ? `/auth/forgot-password/reset/success?${RESET_OTHER_SESSIONS_PARAM}=${RESET_OTHER_SESSIONS_ACTIVE}`
          : "/auth/forgot-password/reset/success"
      );
    } catch (error) {
      const reason = getV3ApiErrorReason(error, "");
      if (reason === PASSWORD_COMPROMISED_ERROR_CODE) {
        toast.error(t("auth.password_compromised"));
        return;
      }
      toast.error(
        reason === INVALID_PASSWORD_RESET_TOKEN_ERROR_CODE
          ? t("c.link_expired_description")
          : getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again"))
      );
    }
  };

  return (
    <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-6">
      <div className="space-y-4">
        <div>
          <label htmlFor="password" className="block text-sm font-medium text-slate-800">
            {t("auth.forgot-password.reset.new_password")}
          </label>
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => <PasswordInput {...passwordInputProps} {...field} id="password" />}
          />
        </div>
        <div>
          <label htmlFor="confirmPassword" className="block text-sm font-medium text-slate-800">
            {t("auth.forgot-password.reset.confirm_password")}
          </label>
          <FormField
            control={form.control}
            name="confirmPassword"
            render={({ field }) => <PasswordInput {...passwordInputProps} {...field} id="confirmPassword" />}
          />
        </div>

        <PasswordChecks password={form.watch("password")} />
      </div>

      <div>
        <Button
          type="submit"
          disabled={!form.formState.isValid}
          className="h-11 w-full justify-center sm:h-9"
          loading={form.formState.isSubmitting}>
          {t("auth.forgot-password.reset_password")}
        </Button>
      </div>
    </form>
  );
};
