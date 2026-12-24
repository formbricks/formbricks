"use client";

import { LockIcon, ShieldCheckIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { FieldError, getFieldErrorAria } from "@/modules/ui/components/field-error";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import { Slider } from "@/modules/ui/components/slider";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { FeatureUpsellInline } from "@/modules/upsell/components/feature-upsell-context";
import type { TLinkEditorForm } from "../../lib/link-editor-form";

type TProtection = Pick<TLinkEditorForm, "pinEnabled" | "pin" | "isVerifyEmailEnabled" | "recaptcha">;

interface ProtectionPanelProps {
  value: TProtection;
  onChange: (change: Partial<TProtection>) => void;
  /** Invites skip the PIN and email verification, so on an invite-only Link they don't apply. */
  isInviteOnly: boolean;
  /** A PIN is stored; it never reaches the browser, so the field starts empty and keeps it. */
  hasStoredPin: boolean;
  pinError: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Spam protection on the plan and reCAPTCHA keys on the instance. */
  isSpamProtectionAllowed: boolean;
  /** Read-only. The slider is not a form control, so the page's disabled fieldset doesn't reach it. */
  disabled: boolean;
}

/** A switch that doesn't apply on an invite-only Link: shown disabled, with a lock whose tooltip says why. */
const SkippedByInvites = ({ isSkipped, children }: Readonly<{ isSkipped: boolean; children: ReactNode }>) => {
  const { t } = useTranslation();
  if (!isSkipped) return <>{children}</>;
  const reason = t("workspace.surveys.distributions.editor.invites_skip_this");
  return (
    <div className="flex items-center">
      <div className="min-w-0 flex-1">{children}</div>
      <TooltipRenderer tooltipContent={reason}>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={reason} className="text-slate-400">
          <LockIcon aria-hidden="true" />
        </Button>
      </TooltipRenderer>
    </div>
  );
};

export const ProtectionPanel = ({
  value,
  onChange,
  isInviteOnly,
  hasStoredPin,
  pinError,
  open,
  onOpenChange,
  isSpamProtectionAllowed,
  disabled,
}: Readonly<ProtectionPanelProps>) => {
  const { t } = useTranslation();
  const on: string[] = [];
  if (value.pinEnabled && !isInviteOnly) on.push(t("workspace.surveys.distributions.editor.pin"));
  if (value.isVerifyEmailEnabled && !isInviteOnly) {
    on.push(t("workspace.surveys.distributions.editor.email_verification"));
  }
  if (value.recaptcha.enabled) on.push(t("workspace.surveys.distributions.editor.spam_protection"));

  return (
    <EditorPanel
      title={t("workspace.surveys.distributions.editor.protection")}
      icon={ShieldCheckIcon}
      open={open}
      onOpenChange={onOpenChange}
      attention={pinError ? "error" : undefined}
      summary={on.length > 0 ? on.join(", ") : t("common.off")}
      description={t("workspace.surveys.distributions.editor.protection_description")}>
      <div className="space-y-1">
        <SkippedByInvites isSkipped={isInviteOnly}>
          <AdvancedOptionToggle
            htmlId="distributionPin"
            customContainerClass="px-0"
            isChecked={value.pinEnabled}
            onToggle={(pinEnabled) => onChange({ pinEnabled, pin: "" })}
            disabled={isInviteOnly || disabled}
            title={t("workspace.surveys.distributions.editor.pin_title")}
            description={t("workspace.surveys.distributions.editor.pin_description")}
            childBorder>
            {!isInviteOnly && (
              <div className="w-full p-4">
                <Label htmlFor="distributionPinValue" className="sr-only">
                  {t("workspace.surveys.distributions.editor.pin")}
                </Label>
                <Input
                  id="distributionPinValue"
                  className="bg-white"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={4}
                  value={value.pin}
                  isInvalid={Boolean(pinError)}
                  aria-describedby={hasStoredPin ? "distributionPinValue-hint" : undefined}
                  {...getFieldErrorAria("distributionPinValue-error", pinError)}
                  placeholder={
                    hasStoredPin ? "••••" : t("workspace.surveys.distributions.editor.pin_placeholder")
                  }
                  onChange={(event) => onChange({ pin: event.target.value.replaceAll(/\D/g, "") })}
                />
                {hasStoredPin && !pinError && (
                  <Alert id="distributionPinValue-hint" variant="info" alertRole="note" className="mt-2">
                    <AlertTitle>{t("workspace.surveys.distributions.editor.pin_stored_title")}</AlertTitle>
                    <AlertDescription>
                      {t("workspace.surveys.distributions.editor.pin_stored_description")}
                    </AlertDescription>
                  </Alert>
                )}
                <FieldError id="distributionPinValue-error" message={pinError} className="mt-1" />
              </div>
            )}
          </AdvancedOptionToggle>
        </SkippedByInvites>

        <SkippedByInvites isSkipped={isInviteOnly}>
          <AdvancedOptionToggle
            htmlId="distributionVerifyEmail"
            customContainerClass="px-0"
            isChecked={value.isVerifyEmailEnabled}
            onToggle={(isVerifyEmailEnabled) => onChange({ isVerifyEmailEnabled })}
            disabled={isInviteOnly || disabled}
            title={t("workspace.surveys.distributions.editor.verify_email_title")}
            description={t("workspace.surveys.distributions.editor.verify_email_description")}
          />
        </SkippedByInvites>

        {isSpamProtectionAllowed ? (
          <AdvancedOptionToggle
            htmlId="distributionRecaptcha"
            customContainerClass="px-0"
            isChecked={value.recaptcha.enabled}
            onToggle={(enabled) => onChange({ recaptcha: { enabled, threshold: value.recaptcha.threshold } })}
            disabled={disabled}
            title={t("workspace.surveys.distributions.editor.spam_protection")}
            description={t("workspace.surveys.distributions.editor.spam_protection_description")}
            childBorder>
            <div className="w-full px-2 py-4">
              <p className="text-sm font-semibold text-slate-800">
                {t("workspace.surveys.distributions.editor.spam_threshold", {
                  threshold: value.recaptcha.threshold,
                })}
              </p>
              <p className="mb-2 text-xs text-slate-500">
                {t("workspace.surveys.distributions.editor.spam_threshold_description")}
              </p>
              <Slider
                value={[value.recaptcha.threshold]}
                min={0.1}
                max={0.9}
                step={0.1}
                disabled={disabled}
                thumbAriaLabel={t("workspace.surveys.distributions.editor.spam_threshold_label")}
                onValueChange={([threshold]) =>
                  // Steps of 0.1 as the API takes them, without float noise (0.30000000000000004).
                  onChange({ recaptcha: { enabled: true, threshold: Math.round(threshold * 10) / 10 } })
                }
              />
              <Alert variant="warning" className="mt-3" alertRole="status">
                <AlertTitle>{t("workspace.surveys.distributions.editor.spam_protection_note")}</AlertTitle>
              </Alert>
            </div>
          </AdvancedOptionToggle>
        ) : (
          <FeatureUpsellInline
            feature="spam-protection"
            title={t("workspace.surveys.distributions.editor.spam_protection")}
            description={t("workspace.surveys.distributions.editor.spam_protection_upsell")}
          />
        )}
      </div>
    </EditorPanel>
  );
};
