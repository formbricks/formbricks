import { Metadata } from "next";
import {
  EMAIL_AUTH_ENABLED,
  EMAIL_VERIFICATION_DISABLED,
  IS_FORMBRICKS_CLOUD,
  IS_TURNSTILE_CONFIGURED,
  OIDC_DISPLAY_NAME,
  PRIVACY_URL,
  TERMS_URL,
  TURNSTILE_SITE_KEY,
  WEBAPP_URL,
} from "@/lib/constants";
import { isSetupTokenOperatorSet } from "@/lib/instance/setup-token";
import { findMatchingLocale } from "@/lib/utils/locale";
import { getTranslate } from "@/lingodotdev/server";
import { isSetupAuthorized, readSetupProofCookie } from "@/modules/auth/lib/setup-authorization";
import type { TSsoProvisioningRejectReason } from "@/modules/auth/lib/sso-provisioning-reject-reasons";
import { SignupForm } from "@/modules/auth/signup/components/signup-form";
import { getSamlConnectionExists } from "@/modules/ee/sso/lib/saml-connection";
import {
  getSsoAvailability,
  hasUsableSsoProvider,
  toSsoFormProps,
} from "@/modules/ee/sso/lib/sso-availability";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { SetupTokenForm } from "./components/setup-token-form";

export const metadata: Metadata = {
  title: "Sign up",
  description: "Open-source Experience Management. Free & open source.",
};

/**
 * What a refused SSO callback lands here with: this browser had no valid setup proof, or it has one the
 * sign-in was not started with.
 */
const SETUP_TOKEN_REQUIRED: TSsoProvisioningRejectReason = "setup_token_required";

/** The email and SSO sign-up options, once this browser may create the administrator. */
const AdministratorSignup = async () => {
  const [locale, ssoAvailability] = await Promise.all([findMatchingLocale(), getSsoAvailability()]);
  const samlConnectionExists = await getSamlConnectionExists(ssoAvailability);

  // The licence behind SSO can only be checked once an organization exists, so with email sign-up off a new
  // instance usually has no way in. Say what to change instead of showing an empty form.
  if (!EMAIL_AUTH_ENABLED && !hasUsableSsoProvider(ssoAvailability, samlConnectionExists)) {
    const t = await getTranslate();
    return (
      <Alert variant="error" alertRole="alert" className="w-full max-w-md text-left">
        <AlertDescription>{t("setup.signup.no_sign_up_method")}</AlertDescription>
      </Alert>
    );
  }

  return (
    <SignupForm
      webAppUrl={WEBAPP_URL}
      termsUrl={TERMS_URL}
      privacyUrl={PRIVACY_URL}
      emailVerificationDisabled={EMAIL_VERIFICATION_DISABLED}
      emailAuthEnabled={EMAIL_AUTH_ENABLED}
      {...toSsoFormProps(ssoAvailability)}
      samlConnectionExists={samlConnectionExists}
      oidcDisplayName={OIDC_DISPLAY_NAME}
      userLocale={locale}
      isTurnstileConfigured={IS_TURNSTILE_CONFIGURED}
      turnstileSiteKey={TURNSTILE_SITE_KEY}
      isFormbricksCloud={IS_FORMBRICKS_CLOUD}
    />
  );
};

export const SignupPage = async ({
  searchParams,
}: Readonly<{ searchParams: Promise<Record<string, string | string[] | undefined>> }>) => {
  const t = await getTranslate();
  // ENG-7531: the token first, then email or SSO. The sign-up route and the SSO gate check the same proof;
  // this only decides which step to show.
  const isAuthorized = await isSetupAuthorized({ setupProof: await readSetupProofCookie() });
  const isReturningFromSso = (await searchParams).error === SETUP_TOKEN_REQUIRED;

  return (
    <div className="flex w-full flex-col items-center">
      <h2 className="mb-6 text-xl font-medium">{t("setup.signup.create_administrator")}</h2>
      <p className="text-sm text-slate-800">{t("setup.signup.this_user_has_all_the_power")}</p>
      <hr className="my-6 w-full border-slate-200" />
      {isAuthorized ? (
        <>
          {isReturningFromSso && (
            <Alert variant="error" alertRole="alert" className="mb-6 w-full max-w-md text-left">
              <AlertDescription>{t("setup.signup.sso_sign_in_not_started_here")}</AlertDescription>
            </Alert>
          )}
          <AdministratorSignup />
        </>
      ) : (
        <SetupTokenForm
          isOperatorSet={isSetupTokenOperatorSet()}
          webAppUrl={WEBAPP_URL}
          isReturningFromSso={isReturningFromSso}
        />
      )}
    </div>
  );
};
