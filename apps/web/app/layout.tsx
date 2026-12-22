import { Metadata } from "next";
import React from "react";
import { NoScriptWarning } from "@/app/components/NoScriptWarning";
import { CspBootstrapScript } from "@/lib/csp/CspBootstrapScript";
import { CspNonceProvider } from "@/lib/csp/nonce";
import { getServerCspNonce } from "@/lib/csp/server-nonce";
import { SentryClientConfigScript } from "@/lib/sentry/SentryClientConfigScript";
import { I18nProvider } from "@/lingodotdev/client";
import { getLocale } from "@/lingodotdev/language";
import { LinkSurveyBootWatchdogScript } from "@/modules/survey/link/components/link-survey-boot-watchdog-script";
import "../modules/ui/globals.css";

export const metadata: Metadata = {
  title: {
    template: "%s | Formbricks",
    default: "Formbricks",
  },
  description: "Open-Source Survey Suite",
};

const RootLayout = async ({ children }: { readonly children: React.ReactNode }) => {
  const [locale, nonce] = await Promise.all([getLocale(), getServerCspNonce()]);

  return (
    <html lang={locale} translate="no">
      <body className="flex h-dvh flex-col bg-white transition-all ease-in-out">
        {/* First in the body, to hear the CSP violations of the scripts after it and vet what they load. */}
        <CspBootstrapScript nonce={nonce} />
        {/* Ahead of the bundles so instrumentation-client.ts can start Sentry as early as possible. */}
        <SentryClientConfigScript nonce={nonce} />
        {/* Before any of Next's chunks can run, so it hears one that fails to load or parse (ENG-7616). */}
        <LinkSurveyBootWatchdogScript nonce={nonce} />
        <NoScriptWarning locale={locale} />
        <CspNonceProvider nonce={nonce}>
          <I18nProvider language={locale}>{children}</I18nProvider>
        </CspNonceProvider>
      </body>
    </html>
  );
};

export default RootLayout;
