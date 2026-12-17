import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";

interface DisableLinkModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly type: "multi-use" | "single-use";
  readonly onDisable: () => void;
}

export const DisableLinkModal = ({ open, onOpenChange, type, onDisable }: DisableLinkModalProps) => {
  const { t } = useTranslation();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent width="narrow" className="flex flex-col" hideCloseButton disableCloseOnOutsideClick>
        <DialogHeader>
          <DialogTitle className="text-sm font-medium text-slate-900">
            {type === "multi-use"
              ? t("workspace.surveys.share.anonymous_links.disable_multi_use_link_modal_title")
              : t("workspace.surveys.share.anonymous_links.disable_single_use_link_modal_title")}
          </DialogTitle>
        </DialogHeader>

        <DialogBody>
          {type === "multi-use" ? (
            <>
              <p>{t("workspace.surveys.share.anonymous_links.disable_multi_use_link_modal_description")}</p>

              <br />

              <p>
                {t(
                  "workspace.surveys.share.anonymous_links.disable_multi_use_link_modal_description_subtext"
                )}
              </p>
            </>
          ) : (
            <p>{t("workspace.surveys.share.anonymous_links.disable_single_use_link_modal_description")}</p>
          )}
        </DialogBody>

        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            onClick={() => {
              onDisable();
              onOpenChange(false);
            }}>
            {type === "multi-use"
              ? t("workspace.surveys.share.anonymous_links.disable_multi_use_link_modal_button")
              : t("workspace.surveys.share.anonymous_links.disable_single_use_link_modal_button")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
