"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { FormProvider, SubmitHandler, useForm } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { NEXT_BASE_PATH } from "@/lib/env-client";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { requestPasswordReset } from "@/modules/auth/lib/pre-login-api-client";
import { Button } from "@/modules/ui/components/button";
import { FormControl, FormError, FormField, FormItem, FormLabel } from "@/modules/ui/components/form";
import { Input } from "@/modules/ui/components/input";

const ZForgotPasswordForm = z.object({
  email: z.email(),
});

type TForgotPasswordForm = z.infer<typeof ZForgotPasswordForm>;

export const ForgotPasswordForm = () => {
  const router = useRouter();
  const { t } = useTranslation();
  const form = useForm<TForgotPasswordForm>({
    defaultValues: {
      email: "",
    },
    resolver: zodResolver(ZForgotPasswordForm),
  });

  const handleSubmit: SubmitHandler<TForgotPasswordForm> = async (data) => {
    try {
      await requestPasswordReset(data.email);
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
      return;
    }
    router.push("/auth/forgot-password/email-sent");
  };

  return (
    <FormProvider {...form}>
      <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-6">
        <FormField
          control={form.control}
          name="email"
          render={({ field }) => (
            <FormItem className="w-full text-left">
              <FormLabel>{t("common.email")}</FormLabel>
              <FormControl>
                <Input
                  name="email"
                  type="email"
                  value={field.value}
                  onBlur={field.onBlur}
                  onChange={(e) => field.onChange(e)}
                  autoComplete="email"
                  inputMode="email"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  required
                />
              </FormControl>
              <FormError role="alert" />
            </FormItem>
          )}
        />

        <div>
          <Button
            type="submit"
            className="h-11 w-full justify-center sm:h-9"
            loading={form.formState.isSubmitting}>
            {t("auth.forgot-password.reset_password")}
          </Button>
          <div className="mt-3 text-center">
            <Button variant="ghost" className="h-11 w-full justify-center sm:h-9" asChild>
              <a href={`${NEXT_BASE_PATH}/auth/login`}>{t("auth.forgot-password.back_to_login")}</a>
            </Button>
          </div>
        </div>
      </form>
    </FormProvider>
  );
};
