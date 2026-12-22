"use client";

import { useState } from "react";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { useRevokeMcpGrant } from "../hooks/use-revoke-mcp-grant";
import { getMcpGrantRevokeFailureMessage } from "../lib/revoke-grant";

interface RevokeMcpGrantButtonProps {
  clientId: string;
  clientName: string;
}

/** Revoke on Authorized apps: asks to confirm, then ends the client's access from its next call. */
export const RevokeMcpGrantButton = ({ clientId, clientName }: Readonly<RevokeMcpGrantButtonProps>) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const revoke = useRevokeMcpGrant();

  const handleRevoke = () => {
    revoke.mutate(clientId, {
      onSuccess: () => toast.success(t("auth.oauth.consent_revoked")),
      onError: (error) => toast.error(getMcpGrantRevokeFailureMessage(error, t)),
      onSettled: () => setOpen(false),
    });
  };

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        aria-label={t("auth.oauth.revoke_access_label", { clientName })}
        onClick={() => setOpen(true)}>
        {t("auth.oauth.revoke")}
      </Button>
      <ConfirmationModal
        open={open}
        setOpen={(nextOpen) => {
          if (!revoke.isPending) setOpen(nextOpen);
        }}
        title={t("auth.oauth.revoke_confirmation")}
        wrapTitle
        body={<span className="wrap-anywhere">{clientName}</span>}
        buttonText={t("auth.oauth.revoke")}
        buttonLoading={revoke.isPending}
        onConfirm={handleRevoke}
      />
    </>
  );
};
