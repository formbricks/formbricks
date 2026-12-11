"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ZodError } from "zod";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Button } from "@/modules/ui/components/button";
import { Checkbox } from "@/modules/ui/components/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { Label } from "@/modules/ui/components/label";
import {
  type TKnowledgeGraphCredentialChoice,
  type TKnowledgeGraphSummary,
  knowledgeGraphKeys,
  readKnowledgeGraphCredential,
  updateKnowledgeGraphCredential,
} from "../lib/api-client";
import {
  IncompleteKnowledgeGraphGrantSelectionError,
  type TKnowledgeGraphCredentialAccess,
  prepareKnowledgeGraphCredentialUpdate,
} from "../lib/credential-editor";
import { KNOWLEDGE_GRAPH_LIMITS } from "../lib/document";
import { KnowledgeGraphCredentialPermissions } from "./credential-permissions";
import { KnowledgeGraphCredentialPicker } from "./credential-picker";

type TCredentialEditorProps = Readonly<{
  organizationId: string;
  credential: TKnowledgeGraphCredentialChoice;
  graphs: TKnowledgeGraphSummary[];
  onClose: () => void;
  onBack: () => void;
  onBusyChange: (busy: boolean) => void;
}>;

const CredentialForm = ({
  access,
  reloading,
  onReload,
  ...props
}: TCredentialEditorProps &
  Readonly<{
    access: TKnowledgeGraphCredentialAccess;
    reloading: boolean;
    onReload: () => void;
  }>) => {
  const { t } = useTranslation();
  const checkboxId = useId();
  const cache = useQueryClient();
  const [baseline] = useState(access);
  const [canCreate, setCanCreate] = useState(access.canCreate);
  const [grants, setGrants] = useState(access.grants);
  const graphIds = new Set(props.graphs.map(({ id }) => id));
  const editable =
    baseline.nextCursor === null &&
    baseline.grants.length <= KNOWLEDGE_GRAPH_LIMITS.credentialSelections &&
    baseline.grants.every(({ graphId }) => graphIds.has(graphId));
  const save = useMutation({
    mutationFn: async () => {
      const update = prepareKnowledgeGraphCredentialUpdate(baseline, { canCreate, grants });
      return update
        ? updateKnowledgeGraphCredential(props.organizationId, props.credential, update)
        : baseline;
    },
    onMutate: () => props.onBusyChange(true),
    onSettled: () => props.onBusyChange(false),
    onSuccess: (result) => {
      cache.setQueryData(
        knowledgeGraphKeys.credential(props.organizationId, props.credential.type, props.credential.id),
        result
      );
      props.onClose();
    },
  });
  const invalidSelection =
    save.error instanceof ZodError || save.error instanceof IncompleteKnowledgeGraphGrantSelectionError;
  const disabled = save.isPending || reloading;
  return (
    <>
      <DialogBody className="space-y-4">
        <p className="text-sm break-words">
          {props.credential.name}
          <span className="block text-xs text-slate-500">{props.credential.id}</span>
        </p>
        <div className="flex items-center gap-3">
          <Checkbox
            id={checkboxId}
            checked={canCreate}
            disabled={disabled}
            onCheckedChange={(checked) => setCanCreate(checked === true)}
          />
          <Label htmlFor={checkboxId}>{t("knowledge_graphs.credential_can_create")}</Label>
        </div>
        {!editable && (
          <p className="text-sm text-slate-600">{t("knowledge_graphs.credential_preserve_selection")}</p>
        )}
        <KnowledgeGraphCredentialPermissions
          graphs={props.graphs}
          grants={grants}
          disabled={disabled || !editable}
          onChange={setGrants}
        />
        {props.credential.type === "mcpGrant" && (
          <p className="text-sm text-slate-600">
            {t("knowledge_graphs.credential_mcp_scope")}{" "}
            <Link
              href="/account/settings/authorized-apps"
              target="_blank"
              rel="noopener noreferrer"
              className="underline">
              {t("knowledge_graphs.authorized_apps")}
            </Link>
          </p>
        )}
        {save.isError && (
          <>
            <p role="alert">
              {invalidSelection
                ? t("knowledge_graphs.credential_invalid_selection")
                : getV3ApiErrorMessage(save.error, t("knowledge_graphs.credential_save_failed"))}
            </p>
            <p className="text-xs text-slate-500">{t("knowledge_graphs.credential_reload_help")}</p>
            <Button type="button" variant="secondary" disabled={disabled} onClick={onReload}>
              {t("knowledge_graphs.reload_saved_access")}
            </Button>
          </>
        )}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="secondary" disabled={disabled} onClick={props.onClose}>
          {t("common.cancel")}
        </Button>
        <Button type="button" variant="secondary" disabled={disabled} onClick={props.onBack}>
          {t("knowledge_graphs.choose_another_credential")}
        </Button>
        <Button type="button" loading={save.isPending} disabled={reloading} onClick={() => save.mutate()}>
          {t("knowledge_graphs.save_access")}
        </Button>
      </DialogFooter>
    </>
  );
};

const CredentialEditor = (props: TCredentialEditorProps) => {
  const { t } = useTranslation();
  const [reload, setReload] = useState(0);
  const access = useQuery({
    queryKey: knowledgeGraphKeys.credential(props.organizationId, props.credential.type, props.credential.id),
    queryFn: ({ signal }) => readKnowledgeGraphCredential(props.organizationId, props.credential, signal),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (access.data && !access.isError)
    return (
      <CredentialForm
        {...props}
        key={`${access.data.updatedAt ?? "none"}:${reload}`}
        access={access.data}
        reloading={access.isFetching}
        onReload={() => {
          void access.refetch().then((result) => {
            if (result.isSuccess) setReload((count) => count + 1);
          });
        }}
      />
    );
  return (
    <>
      <DialogBody>
        {access.isError ? (
          <p role="alert">{getV3ApiErrorMessage(access.error, t("knowledge_graphs.load_failed"))}</p>
        ) : (
          <output>{t("common.loading")}</output>
        )}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="secondary" onClick={props.onClose}>
          {t("common.cancel")}
        </Button>
        <Button type="button" variant="secondary" onClick={props.onBack}>
          {t("knowledge_graphs.choose_another_credential")}
        </Button>
      </DialogFooter>
    </>
  );
};

export const KnowledgeGraphCredentialAccessDialog = ({
  organizationId,
  graphs,
  onClose,
}: Readonly<{
  organizationId: string;
  graphs: TKnowledgeGraphSummary[];
  onClose: () => void;
}>) => {
  const { t } = useTranslation();
  const [credential, setCredential] = useState<TKnowledgeGraphCredentialChoice | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}>
      <DialogContent disableCloseOnOutsideClick hideCloseButton={busy}>
        <DialogHeader>
          <DialogTitle>{t("knowledge_graphs.credential_access_title")}</DialogTitle>
          <DialogDescription>{t("knowledge_graphs.credential_access_description")}</DialogDescription>
        </DialogHeader>
        {credential ? (
          <CredentialEditor
            organizationId={organizationId}
            graphs={graphs}
            credential={credential}
            onClose={onClose}
            onBack={() => setCredential(null)}
            onBusyChange={setBusy}
          />
        ) : (
          <>
            <DialogBody>
              <KnowledgeGraphCredentialPicker
                organizationId={organizationId}
                disabled={busy}
                onReview={setCredential}
              />
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={onClose}>
                {t("common.cancel")}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};
