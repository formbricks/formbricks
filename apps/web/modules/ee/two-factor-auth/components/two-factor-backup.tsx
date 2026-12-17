"use client";

import { UseFormReturn } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { BackupCodeInput } from "@/modules/ee/two-factor-auth/components/backup-code-input";
import { FormControl, FormField, FormItem } from "@/modules/ui/components/form";

interface TwoFactorBackupProps {
  readonly form: UseFormReturn<{
    email: string;
    password: string;
    totpCode?: string | undefined;
    backupCode?: string | undefined;
  }>;
}

export const TwoFactorBackup = ({ form }: TwoFactorBackupProps) => {
  const { t } = useTranslation();

  return (
    <div className="mb-2 transition-all duration-500 ease-in-out">
      <label htmlFor="totpBackup" className="sr-only">
        {t("auth.login.backup_code")}
      </label>
      <FormField
        control={form.control}
        name="backupCode"
        render={({ field }) => (
          <FormItem className="w-full">
            <FormControl>
              <BackupCodeInput
                id="totpBackup"
                required
                className="block w-full rounded-md border-slate-300 shadow-xs focus:border-brand-dark focus:ring-brand-dark sm:text-sm"
                value={field.value ?? ""}
                onChange={field.onChange}
              />
            </FormControl>
          </FormItem>
        )}
      />
    </div>
  );
};
