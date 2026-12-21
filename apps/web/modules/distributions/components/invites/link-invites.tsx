"use client";

import { type ColumnDef, getCoreRowModel, useReactTable } from "@tanstack/react-table";
import type { TFunction } from "i18next";
import { LockIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TSegment } from "@formbricks/types/segment";
import { formatDateForDisplay } from "@/lib/utils/datetime";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Button } from "@/modules/ui/components/button";
import { StatusBadge, type TStatusBadgeStatus } from "@/modules/ui/components/survey-status-indicator";
import { ListTable, TableToolbar } from "@/modules/ui/components/table-toolbar";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { useInviteContactLabels, useLinkInvites } from "../../hooks/use-link-invites";
import type { TInviteContactLabel, TSurveyInvite } from "../../lib/invites-api-client";
import { GenerateInviteLinksDialog } from "./generate-invite-links-dialog";
import { InviteRowMenu } from "./invite-row-menu";
import { InviteSegmentDialog } from "./invite-segment-dialog";
import { NewInviteDialog } from "./new-invite-dialog";

const INVITE_STATUS_BADGES: Record<TSurveyInvite["status"], TStatusBadgeStatus> = {
  created: "inviteCreated",
  opened: "inviteOpened",
  started: "inviteStarted",
  completed: "inviteCompleted",
  expired: "inviteExpired",
  revoked: "inviteRevoked",
};

/** The end of an invite link, enough to tell rows apart; the whole link is one Copy away. */
const shortLink = (link: string) => `…${link.slice(link.lastIndexOf("/"))}`;

const DateCell = ({ value, locale }: Readonly<{ value: string | null; locale: string }>) => (
  <span className="truncate text-slate-500">
    {value ? formatDateForDisplay(new Date(value), locale) : "—"}
  </span>
);

const getColumns = ({
  t,
  locale,
  canEdit,
  contacts,
}: {
  t: TFunction;
  locale: string;
  canEdit: boolean;
  contacts: ReadonlyMap<string, TInviteContactLabel>;
}): ColumnDef<TSurveyInvite>[] => [
  {
    id: "link",
    header: t("workspace.surveys.distributions.invites.column_invite_link"),
    size: 160,
    cell: ({ row }) => (
      <span className="truncate font-medium text-slate-900">
        {row.original.link ? shortLink(row.original.link) : "—"}
      </span>
    ),
  },
  {
    id: "contact",
    header: t("common.contact"),
    size: 220,
    cell: ({ row }) => {
      const { contactId } = row.original;
      const label = contactId ? contacts.get(contactId) : undefined;
      return (
        <span className="truncate text-slate-500">
          {contactId ? (label?.email ?? label?.userId ?? contactId) : "—"}
        </span>
      );
    },
  },
  {
    id: "externalReference",
    header: t("workspace.surveys.distributions.invites.column_reference"),
    size: 160,
    cell: ({ row }) => (
      <span className="truncate text-slate-500">{row.original.externalReference ?? "—"}</span>
    ),
  },
  {
    id: "status",
    header: t("common.status"),
    size: 120,
    cell: ({ row }) => <StatusBadge status={INVITE_STATUS_BADGES[row.original.status]} />,
  },
  {
    id: "openedAt",
    header: t("workspace.surveys.distributions.invites.column_opened"),
    size: 130,
    cell: ({ row }) => <DateCell value={row.original.openedAt} locale={locale} />,
  },
  {
    id: "expiresAt",
    header: t("workspace.surveys.distributions.invites.column_expires"),
    size: 130,
    cell: ({ row }) => <DateCell value={row.original.expiresAt} locale={locale} />,
  },
  {
    id: "actions",
    header: () => <span className="sr-only">{t("common.actions")}</span>,
    size: 64,
    cell: ({ row }) => (
      <div className="flex w-full justify-end">
        <InviteRowMenu invite={row.original} canEdit={canEdit} />
      </div>
    ),
  },
];

type TInviteDialog = "new" | "generate" | "segment" | null;

interface LinkInvitesProps {
  surveyId: string;
  distributionId: string;
  isReadOnly: boolean;
  /** An archived Link takes no new invites; its list stays. */
  isArchived: boolean;
  /** Contacts access: "on" lets the creator invite a segment. */
  isContactsEnabled: boolean;
  segments: TSegment[];
}

/** A Link's invites (ADR 0092): each with its status, and the three ways to make more. */
export const LinkInvites = ({
  surveyId,
  distributionId,
  isReadOnly,
  isArchived,
  isContactsEnabled,
  segments,
}: Readonly<LinkInvitesProps>) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  const [dialog, setDialog] = useState<TInviteDialog>(null);
  const list = useLinkInvites({ surveyId, distributionId });
  const contactIds = useMemo(
    () => list.invites.flatMap((invite) => (invite.contactId ? [invite.contactId] : [])),
    [list.invites]
  );
  const contacts = useInviteContactLabels(surveyId, contactIds);
  const canEdit = !isReadOnly;
  const canCreate = canEdit && !isArchived;

  const columns = useMemo(() => getColumns({ t, locale, canEdit, contacts }), [t, locale, canEdit, contacts]);

  const table = useReactTable({
    data: list.invites,
    columns,
    getRowId: (invite) => invite.id,
    getCoreRowModel: getCoreRowModel(),
  });

  const segmentButton = (
    <Button
      variant="secondary"
      size="sm"
      aria-disabled={!isContactsEnabled}
      onClick={() => isContactsEnabled && setDialog("segment")}>
      {t("workspace.surveys.distributions.invites.invite_segment")}
      {!isContactsEnabled && <LockIcon className="size-3.5" aria-hidden="true" />}
    </Button>
  );

  const close = () => setDialog(null);

  return (
    <section className="space-y-3" aria-labelledby="link-invites-title">
      <h2 id="link-invites-title" className="text-lg font-semibold text-slate-800">
        {t("workspace.surveys.distributions.invites.title")}
      </h2>
      <TableToolbar
        isLoading={list.isLoading}
        actions={
          canCreate && (
            <>
              <Button variant="secondary" size="sm" onClick={() => setDialog("new")}>
                {t("workspace.surveys.distributions.invites.new_invite")}
              </Button>
              {isContactsEnabled ? (
                segmentButton
              ) : (
                <TooltipRenderer
                  tooltipContent={t("workspace.surveys.distributions.invites.segment_needs_contacts")}>
                  {segmentButton}
                </TooltipRenderer>
              )}
              <Button size="sm" onClick={() => setDialog("generate")}>
                {t("workspace.surveys.distributions.invites.generate_links")}
              </Button>
            </>
          )
        }
      />
      {list.isError && list.invites.length === 0 ? (
        <div className="flex w-full flex-col items-center justify-center gap-4 py-16 text-slate-600">
          <p>{getV3ApiErrorMessage(list.error, t("common.something_went_wrong_please_try_again"))}</p>
          <Button variant="secondary" size="sm" onClick={() => list.refetch()}>
            {t("common.try_again")}
          </Button>
        </div>
      ) : (
        <ListTable
          table={table}
          testId="invites-list-table"
          isLoading={list.isPending}
          hasFilters={false}
          onClearFilters={() => undefined}
          emptyContent={
            <p className="py-16 text-center text-sm text-slate-600">
              {t("workspace.surveys.distributions.invites.empty")}
            </p>
          }
          hasNextPage={list.hasNextPage}
          isFetchingNextPage={list.isFetchingNextPage}
          onLoadMore={() => void list.fetchNextPage()}
        />
      )}

      {dialog === "new" && (
        <NewInviteDialog surveyId={surveyId} distributionId={distributionId} onClose={close} />
      )}
      {dialog === "generate" && (
        <GenerateInviteLinksDialog surveyId={surveyId} distributionId={distributionId} onClose={close} />
      )}
      {dialog === "segment" && (
        <InviteSegmentDialog
          surveyId={surveyId}
          distributionId={distributionId}
          segments={segments}
          onClose={close}
        />
      )}
    </section>
  );
};
