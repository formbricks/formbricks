"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { copyToClipboard } from "@/lib/utils/clipboard";
import { saveBlobAsFile } from "@/lib/utils/file-download";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { Checkbox } from "@/modules/ui/components/checkbox";
import { DialogBody, DialogFooter } from "@/modules/ui/components/dialog";
import { Label } from "@/modules/ui/components/label";

interface DisplayBackupCodesProps {
  readonly backupCodes: string[];
  readonly email: string;
  /** This browser's session was signed out with the others: "Done" leads to sign-in. */
  readonly signInAgain: boolean;
  readonly onDone: () => void;
}

const BACKUP_CODES_FILE_NAME = "formbricks-backup-codes.txt";

/** The codes exactly as stored, one per line: what a user copies is what they type later. */
const backupCodesText = (backupCodes: string[]) => backupCodes.join("\n");

const downloadBackupCodes = (backupCodes: string[]) =>
  saveBlobAsFile(new Blob([backupCodesText(backupCodes)], { type: "text/plain" }), BACKUP_CODES_FILE_NAME);

/**
 * Step three of turning 2FA on. 2FA is already on, so the dialog can only be closed with "Done", which
 * unlocks once the user copies, downloads or says they saved the codes. They are never shown again.
 */
export const DisplayBackupCodes = ({ backupCodes, email, signInAgain, onDone }: DisplayBackupCodesProps) => {
  const { t } = useTranslation();
  const [saved, setSaved] = useState(false);
  const noticeRef = useRef<HTMLDivElement>(null);

  // The code step is gone, and focus with it: start this one on the notice, so it is read out first.
  useEffect(() => {
    noticeRef.current?.focus();
  }, []);

  const copyCodes = async () => {
    if (await copyToClipboard(backupCodesText(backupCodes))) {
      setSaved(true);
      toast.success(t("common.copied_to_clipboard"));
    } else {
      toast.error(t("common.failed_to_copy_to_clipboard"));
    }
  };

  return (
    <div className="flex min-h-0 flex-col gap-y-6">
      <DialogBody className="flex flex-col gap-y-4">
        <Alert
          ref={noticeRef}
          tabIndex={-1}
          variant="success"
          alertRole="status"
          className="focus:outline-hidden"
          data-testid="two-factor-enabled-notice">
          <AlertDescription>
            {t("workspace.settings.profile.two_factor.enabled_notice", { email })}
          </AlertDescription>
        </Alert>
        <ul
          className="grid grid-cols-1 gap-x-4 gap-y-1.5 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 font-mono text-sm text-slate-800 tabular-nums min-[400px]:grid-cols-2"
          aria-label={t("workspace.settings.profile.two_factor.backup_codes")}
          data-testid="backup-codes-grid">
          {backupCodes.map((code) => (
            <li key={code} className="min-w-0 [overflow-wrap:anywhere]" data-testid="backup-code">
              {code}
            </li>
          ))}
        </ul>
        <p className="text-xs text-slate-500">
          {t("workspace.settings.profile.two_factor.backup_codes_shown_once")}
        </p>
        {signInAgain && (
          <Alert variant="warning" alertRole="status" data-testid="two-factor-sign-in-again-notice">
            <AlertDescription>
              {t("workspace.settings.profile.two_factor.sign_in_again_after_saving")}
            </AlertDescription>
          </Alert>
        )}
        <div className="flex items-center gap-2">
          <Checkbox
            id="two-factor-backup-codes-saved"
            checked={saved}
            onCheckedChange={(checked) => setSaved(checked === true)}
          />
          <Label htmlFor="two-factor-backup-codes-saved" className="font-normal">
            {t("workspace.settings.profile.two_factor.backup_codes_saved")}
          </Label>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" type="button" onClick={copyCodes} data-testid="copy-button">
          {t("common.copy")}
        </Button>
        <Button
          variant="secondary"
          type="button"
          onClick={() => {
            downloadBackupCodes(backupCodes);
            setSaved(true);
          }}
          data-testid="download-button">
          {t("common.download")}
        </Button>
        <Button type="button" onClick={onDone} disabled={!saved} data-testid="done-button">
          {t("common.done")}
        </Button>
      </DialogFooter>
    </div>
  );
};
