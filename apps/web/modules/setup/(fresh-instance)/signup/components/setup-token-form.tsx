"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { FormProvider, type SubmitHandler, useForm } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { SETUP_TOKEN_INVALID_ERROR_CODE } from "@formbricks/types/errors";
import { SETUP_TOKEN_MAX_LENGTH } from "@formbricks/types/instance";
import { getV3ApiErrorMessage, getV3ApiErrorReason } from "@/modules/api/lib/v3-client";
import { verifySetupToken } from "@/modules/auth/lib/pre-login-api-client";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { CodeBlock } from "@/modules/ui/components/code-block";
import {
  FormControl,
  FormDescription,
  FormError,
  FormField,
  FormItem,
  FormLabel,
} from "@/modules/ui/components/form";
import { PasswordInput } from "@/modules/ui/components/password-input";

const LOG_COMMAND = "docker compose logs formbricks | grep setup_token";
const DOCS_URL = "https://formbricks.com/docs/self-hosting/setup/setup-token";

// Trimmed: a value copied from a terminal often brings a space or a line break along.
const getSetupTokenFormSchema = (invalidMessage: string) =>
  z.object({ token: z.string().trim().min(1, invalidMessage).max(SETUP_TOKEN_MAX_LENGTH, invalidMessage) });
type TSetupTokenForm = z.infer<ReturnType<typeof getSetupTokenFormSchema>>;

interface SetupTokenFormProps {
  /** The operator set `SETUP_TOKEN`, so there is nothing to look up in the logs. */
  isOperatorSet: boolean;
  /** The address the proof cookie is meant for. */
  webAppUrl: string;
  /** An SSO sign-up came back without a valid setup proof. */
  isReturningFromSso: boolean;
}

/**
 * The first step of creating the administrator (ENG-7531): exchange the setup token for the proof cookie.
 * The page then renders the sign-up options instead of this form.
 */
export const SetupTokenForm = ({
  isOperatorSet,
  webAppUrl,
  isReturningFromSso,
}: Readonly<SetupTokenFormProps>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const [isRefreshing, startRefresh] = useTransition();
  // The token was right, yet the page still asks for it: the browser dropped the cookie, as it does with a
  // `Secure` one when the instance is opened over plain HTTP.
  const [isCookieMissing, setIsCookieMissing] = useState(false);
  const form = useForm<TSetupTokenForm>({
    defaultValues: { token: "" },
    resolver: zodResolver(getSetupTokenFormSchema(t("setup.signup.setup_token_invalid"))),
  });

  const handleSubmit: SubmitHandler<TSetupTokenForm> = async ({ token }) => {
    setIsCookieMissing(false);
    try {
      await verifySetupToken(token);
    } catch (error) {
      const message = getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again"));
      if (getV3ApiErrorReason(error, message) === SETUP_TOKEN_INVALID_ERROR_CODE) {
        form.setError("token", { type: "manual", message: t("setup.signup.setup_token_invalid") });
      } else {
        toast.error(message);
      }
      return;
    }
    // In one transition, so the state only shows if this form is still here after the refresh.
    startRefresh(() => {
      setIsCookieMissing(true);
      // Drop the `error` of an earlier SSO sign-in, or the sign-up options would open under a stale alert.
      if (isReturningFromSso) router.replace("/setup/signup");
      router.refresh();
    });
  };

  return (
    <FormProvider {...form}>
      <form onSubmit={form.handleSubmit(handleSubmit)} className="w-full max-w-md space-y-4 text-left">
        {(isCookieMissing || isReturningFromSso) && (
          <Alert variant="error" alertRole="alert">
            <AlertDescription>
              {isCookieMissing
                ? t("setup.signup.setup_token_not_kept", { url: webAppUrl })
                : t("setup.signup.setup_token_required")}
            </AlertDescription>
          </Alert>
        )}
        <FormField
          control={form.control}
          name="token"
          render={({ field }) => (
            <FormItem className="w-full">
              <FormLabel>{t("setup.signup.setup_token")}</FormLabel>
              <FormDescription>
                {isOperatorSet
                  ? t("setup.signup.setup_token_description_configured")
                  : t("setup.signup.setup_token_description")}
              </FormDescription>
              {!isOperatorSet && (
                <CodeBlock language="bash" noMargin>
                  {LOG_COMMAND}
                </CodeBlock>
              )}
              <FormControl>
                <PasswordInput
                  data-testid="setup-token"
                  name="token"
                  value={field.value}
                  onBlur={field.onBlur}
                  onChange={(e) => field.onChange(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  required
                />
              </FormControl>
              <FormError role="alert" />
            </FormItem>
          )}
        />
        <Button
          data-testid="setup-token-submit"
          type="submit"
          className="h-11 w-full justify-center sm:h-10"
          disabled={!form.watch("token").trim()}
          loading={form.formState.isSubmitting || isRefreshing}>
          {t("common.continue")}
        </Button>
        {!isOperatorSet && (
          <p className="text-center text-xs">
            <Link
              href={DOCS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-slate-500 underline hover:text-slate-700">
              {t("setup.signup.setup_token_docs_link")}
            </Link>
          </p>
        )}
      </form>
    </FormProvider>
  );
};
