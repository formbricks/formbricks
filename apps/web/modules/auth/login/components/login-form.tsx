"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FormProvider, SubmitHandler, useForm } from "react-hook-form";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { cn } from "@/lib/cn";
import { FORMBRICKS_LOGGED_IN_WITH_LS, readLocalStorage, writeLocalStorage } from "@/lib/localStorage";
import { openAsNewPage } from "@/lib/page-navigation";
import { buildAttributionQuerySuffix } from "@/modules/auth/lib/attribution";
import { authClient } from "@/modules/auth/lib/auth-client";
import { getOAuthErrorVariant } from "@/modules/auth/lib/oauth-error";
import { getTwoFactorSignInErrorMessage } from "@/modules/auth/login/lib/two-factor-error-message";
import { SSOOptions } from "@/modules/ee/sso/components/sso-options";
import { formatSsoSignInRequiredProviders } from "@/modules/ee/sso/lib/sso-sign-in-required";
import { TwoFactor } from "@/modules/ee/two-factor-auth/components/two-factor";
import { TwoFactorBackup } from "@/modules/ee/two-factor-auth/components/two-factor-backup";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { FormControl, FormError, FormField, FormItem, FormLabel } from "@/modules/ui/components/form";
import { Input } from "@/modules/ui/components/input";
import { PasswordInput } from "@/modules/ui/components/password-input";

const ZLoginForm = z.object({
  email: z.email(),
  password: z
    .string()
    .min(8, {
      error: "Password must be at least 8 characters long",
    })
    .max(128, {
      error: "Password must be 128 characters or less",
    }),
  totpCode: z.string().optional(),
  backupCode: z.string().optional(),
});

type TLoginForm = z.infer<typeof ZLoginForm>;

interface LoginFormProps {
  emailAuthEnabled: boolean;
  publicSignUpEnabled: boolean;
  passwordResetEnabled: boolean;
  googleOAuthEnabled: boolean;
  githubOAuthEnabled: boolean;
  azureOAuthEnabled: boolean;
  oidcOAuthEnabled: boolean;
  oidcDisplayName?: string;
  isMultiOrgEnabled: boolean;
  isSsoEnabled: boolean;
  samlSsoEnabled: boolean;
  /** Whether the instance's one SAML connection exists, looked up where the page renders. */
  samlConnectionExists: boolean;
  oauthError?: string;
  emailJustVerified?: boolean;
  prefilledEmail?: string;
  inviteToken?: string | null;
  resolvedCallbackPath: string;
  resolvedCallbackUrl: string;
}

export const LoginForm = ({
  emailAuthEnabled,
  publicSignUpEnabled,
  passwordResetEnabled,
  googleOAuthEnabled,
  githubOAuthEnabled,
  azureOAuthEnabled,
  oidcOAuthEnabled,
  oidcDisplayName,
  isMultiOrgEnabled,
  isSsoEnabled,
  samlSsoEnabled,
  samlConnectionExists,
  oauthError,
  emailJustVerified,
  prefilledEmail,
  inviteToken,
  resolvedCallbackPath,
  resolvedCallbackUrl,
}: Readonly<LoginFormProps>) => {
  const [isOpeningApp, setIsOpeningApp] = useState(false);
  const searchParams = useSearchParams();
  const emailRef = useRef<HTMLInputElement>(null);
  // Any SSO callback failure lands here as `?error=<code>`; classify it so the user is told what
  // happened instead of meeting an untouched form (ENG-2089).
  const oauthErrorVariant = getOAuthErrorVariant(oauthError);
  const { t, i18n } = useTranslation();

  // The `t("…")` calls are written out per variant because `scan-translations` only recognizes literal
  // keys; a key reached through a lookup table reads as unused and fails `pnpm i18n:validate`.
  const oauthErrorAlert = useMemo(() => {
    switch (oauthErrorVariant) {
      case "account_not_linked":
        return {
          title: t("auth.login.oauth_account_not_linked_title"),
          description: t("auth.login.oauth_account_not_linked_description"),
        };
      case "signup_domain_blocked":
        return {
          title: t("auth.login.oauth_signup_not_allowed_title"),
          description: t("auth.signup.email_domain_not_allowed"),
        };
      case "signup_not_allowed":
        return {
          title: t("auth.login.oauth_signup_not_allowed_title"),
          description: t("auth.login.oauth_signup_not_allowed_description"),
        };
      case "misconfigured":
        return {
          title: t("auth.login.oauth_misconfigured_title"),
          description: t("auth.login.oauth_misconfigured_description"),
        };
      case "second_factor_unavailable":
        return {
          title: t("auth.login.oauth_second_factor_unavailable_title"),
          description: t("auth.login.oauth_second_factor_unavailable_description"),
        };
      case "recovery_link_not_opened":
        return {
          title: t("auth.login.oauth_recovery_link_not_opened_title"),
          description: t("auth.login.oauth_recovery_link_not_opened_description"),
        };
      case "generic":
        return {
          title: t("auth.login.oauth_generic_error_title"),
          description: t("auth.login.oauth_generic_error_description"),
        };
      case null:
        return null;
      default: {
        // A variant without a case would render no alert at all; make that a type error instead.
        const unhandledVariant: never = oauthErrorVariant;
        return unhandledVariant;
      }
    }
  }, [oauthErrorVariant, t]);

  const signupHref = useMemo(() => {
    const base = inviteToken ? `/auth/signup?inviteToken=${inviteToken}` : "/auth/signup";
    const attributionSuffix = buildAttributionQuerySuffix(searchParams);
    if (!attributionSuffix) return base;
    return `${base}${base.includes("?") ? "&" : "?"}${attributionSuffix}`;
  }, [inviteToken, searchParams]);

  const form = useForm<TLoginForm>({
    defaultValues: {
      email: prefilledEmail ?? "",
      password: "",
      totpCode: "",
      backupCode: "",
    },
    resolver: zodResolver(ZLoginForm),
  });

  // As a new page: this one's policy blocks the images of survey content.
  const openApp = () => {
    setIsOpeningApp(true);
    openAsNewPage(resolvedCallbackPath || "/");
  };

  const onSubmit: SubmitHandler<TLoginForm> = async (data) => {
    writeLocalStorage(FORMBRICKS_LOGGED_IN_WITH_LS, "Email");
    try {
      // Step 2 — the user is answering a two-factor challenge. Better Auth issued a partial
      // session on the first step; verifying the TOTP or backup code promotes it to a full session.
      if (totpLogin || totpBackup) {
        const { error } = totpBackup
          ? await authClient.twoFactor.verifyBackupCode({ code: data.backupCode ?? "" })
          : await authClient.twoFactor.verifyTotp({ code: data.totpCode ?? "" });

        if (error) {
          toast.error(getTwoFactorSignInErrorMessage(error, t));
          return;
        }

        openApp();
        return;
      }

      // Step 1 — email + password.
      const { data: signInData, error } = await authClient.signIn.email({
        email: data.email.toLowerCase(),
        password: data.password,
        // For an unverified address Better Auth (sendOnSignIn) resends the verification email and builds
        // its link around this callbackURL; without it the post-verify redirect falls back to "/", so an
        // unverified user signing in from an invite/deep-link would lose the original destination.
        callbackURL: resolvedCallbackUrl,
      });

      if (error) {
        // An account linked to SSO, with the right password, while its provider is offered (ENG-2590).
        // Only a caller who knew the password gets this answer.
        const ssoProviders = formatSsoSignInRequiredProviders(error, i18n.resolvedLanguage);
        if (ssoProviders) {
          toast.error(t("auth.login.sso_sign_in_required", { providers: ssoProviders }));
          return;
        }
        // One message for every credential failure (ENG-670, ENG-2099). An unverified account with the
        // right password gets it too: the server answers it as a wrong password, so the screen cannot
        // tell anyone whether the address is registered. Its fresh verification link is in the inbox.
        toast.error(error.message ?? t("common.something_went_wrong"));
        return;
      }

      // Two-factor is enabled: Better Auth returns `twoFactorRedirect` instead of a session. No
      // client `twoFactorPage` is configured, so surface the inline TOTP/backup challenge here.
      if (signInData && "twoFactorRedirect" in signInData && signInData.twoFactorRedirect) {
        setTotpLogin(true);
        return;
      }

      openApp();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  const [showLogin, setShowLogin] = useState(false);
  const [totpLogin, setTotpLogin] = useState(false);
  const [totpBackup, setTotpBackup] = useState(false);
  const [lastLoggedInWith, setLastLoggedInWith] = useState("");

  // Focus Email in the commit that shows it, before anyone can reach Password: a later focus would pull
  // whatever is being typed there into Email (ENG-7925).
  useLayoutEffect(() => {
    if (showLogin) emailRef.current?.focus();
  }, [showLogin]);

  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect -- localStorage exists only after hydration; the server renders the default
    setLastLoggedInWith(readLocalStorage(FORMBRICKS_LOGGED_IN_WITH_LS) ?? "");
  }, []);

  // Neither of these was memoized for a reason worth keeping: one picks a translated string, the
  // other builds a single element. Both listed `form`, which react-hook-form mutates in place, so
  // the memo could hold a value built against form state that has since moved on (ENG-2366).
  const getFormLabel = () => {
    if (totpBackup) {
      return t("auth.login.enter_your_backup_code");
    }

    if (totpLogin) {
      return t("auth.login.enter_your_two_factor_authentication_code");
    }

    return t("auth.login.login_to_your_account");
  };
  const formLabel = getFormLabel();

  const renderTwoFactor = () => {
    if (totpBackup) {
      return <TwoFactorBackup form={form} />;
    }

    if (totpLogin) {
      return <TwoFactor form={form} />;
    }

    return null;
  };
  const TwoFactorComponent = renderTwoFactor();

  return (
    <FormProvider {...form}>
      <div className="text-center">
        <h1 className="mb-4 text-xl font-semibold text-balance text-slate-800">{formLabel}</h1>
        {emailJustVerified && (
          <Alert variant="success" className="mb-4 text-left" alertRole="status">
            <AlertTitle>{t("auth.login.email_verified_sign_in_title")}</AlertTitle>
            <AlertDescription>
              <p>{t("auth.login.email_verified_sign_in_description")}</p>
            </AlertDescription>
          </Alert>
        )}
        {oauthErrorAlert && (
          <Alert variant="error" className="mb-4 text-left" alertRole="status">
            <AlertTitle>{oauthErrorAlert.title}</AlertTitle>
            <AlertDescription>
              <p>{oauthErrorAlert.description}</p>
            </AlertDescription>
          </Alert>
        )}

        <div className="space-y-2">
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-2">
            {TwoFactorComponent}
            {showLogin && (
              <div className={cn(totpLogin && "hidden", "space-y-2")}>
                <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem className="w-full text-left">
                      <FormLabel>{t("common.email")}</FormLabel>
                      <FormControl>
                        <Input
                          ref={emailRef}
                          type="email"
                          autoComplete="email"
                          inputMode="email"
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          required
                          name={field.name}
                          value={field.value}
                          onBlur={field.onBlur}
                          onChange={(email) => field.onChange(email)}
                          placeholder="work@email.com"
                        />
                      </FormControl>
                      <FormError role="alert" />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="password"
                  render={({ field }) => (
                    <FormItem className="w-full text-left">
                      <FormLabel>{t("common.password")}</FormLabel>
                      <FormControl>
                        <PasswordInput
                          autoComplete="current-password"
                          placeholder="*******"
                          required
                          name={field.name}
                          value={field.value}
                          onBlur={field.onBlur}
                          onChange={(password) => field.onChange(password)}
                        />
                      </FormControl>
                      <FormError role="alert" />
                    </FormItem>
                  )}
                />
                {passwordResetEnabled && (
                  <div className="text-right transition-all duration-500 ease-in-out">
                    <Link
                      href="/auth/forgot-password"
                      className="inline-flex min-h-6 items-center rounded-sm py-1 text-sm text-slate-500 hover:text-brand-dark focus-visible:ring-2 focus-visible:ring-brand-dark focus-visible:outline-hidden">
                      {t("auth.login.forgot_your_password")}
                    </Link>
                  </div>
                )}
              </div>
            )}
            {emailAuthEnabled && (
              <Button
                type={showLogin ? "submit" : "button"}
                onClick={
                  showLogin
                    ? undefined
                    : () => {
                        setShowLogin(true);
                      }
                }
                className="h-11 w-full min-w-0 justify-center sm:h-9"
                loading={form.formState.isSubmitting || isOpeningApp}>
                <span className="truncate">
                  {totpLogin ? t("common.submit") : t("auth.login.login_with_email")}
                </span>
                {lastLoggedInWith && lastLoggedInWith === "Email" ? (
                  <span className="shrink-0 text-xs opacity-50">{t("auth.last_used")}</span>
                ) : null}
              </Button>
            )}
          </form>
          {isSsoEnabled && (
            <SSOOptions
              googleOAuthEnabled={googleOAuthEnabled}
              githubOAuthEnabled={githubOAuthEnabled}
              azureOAuthEnabled={azureOAuthEnabled}
              oidcOAuthEnabled={oidcOAuthEnabled}
              oidcDisplayName={oidcDisplayName}
              samlSsoEnabled={samlSsoEnabled}
              samlConnectionExists={samlConnectionExists}
              returnToUrl={resolvedCallbackUrl}
              source="signin"
            />
          )}
        </div>

        {publicSignUpEnabled && !totpLogin && isMultiOrgEnabled && (
          <div className="mt-9 text-center text-xs">
            <span className="leading-5 text-slate-500">{t("auth.login.new_to_formbricks")}</span>
            <br />
            <Link
              href={signupHref}
              className="inline-flex min-h-6 items-center justify-center rounded-sm py-1 font-semibold text-slate-600 underline hover:text-slate-700 focus-visible:ring-2 focus-visible:ring-brand-dark focus-visible:outline-hidden">
              {t("auth.login.create_an_account")}
            </Link>
          </div>
        )}
      </div>

      {totpLogin && !totpBackup && (
        <div className="mt-9 text-center text-xs">
          <span className="leading-5 text-slate-500">{t("auth.login.lost_access")}</span>
          <br />
          <div className="flex flex-col">
            <button
              type="button"
              className="inline-flex min-h-6 items-center justify-center rounded-sm py-1 font-semibold text-slate-600 underline hover:text-slate-700 focus-visible:ring-2 focus-visible:ring-brand-dark focus-visible:outline-hidden"
              onClick={() => {
                setTotpBackup(true);
              }}>
              {t("auth.login.use_a_backup_code")}
            </button>

            <button
              type="button"
              className="mt-4 inline-flex min-h-6 items-center justify-center rounded-sm py-1 font-semibold text-slate-600 underline hover:text-slate-700 focus-visible:ring-2 focus-visible:ring-brand-dark focus-visible:outline-hidden"
              onClick={() => {
                setTotpLogin(false);
              }}>
              {t("common.go_back")}
            </button>
          </div>
        </div>
      )}

      {totpBackup && (
        <div className="mt-9 text-center text-xs">
          <button
            type="button"
            className="inline-flex min-h-6 items-center justify-center rounded-sm py-1 font-semibold text-slate-600 underline hover:text-slate-700 focus-visible:ring-2 focus-visible:ring-brand-dark focus-visible:outline-hidden"
            onClick={() => {
              setTotpBackup(false);
            }}>
            {t("common.go_back")}
          </button>
        </div>
      )}
    </FormProvider>
  );
};
