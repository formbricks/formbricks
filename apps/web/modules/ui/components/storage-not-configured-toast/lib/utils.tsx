import toast from "react-hot-toast";
import { StorageNotConfiguredToast } from "../index";

export const showStorageNotConfiguredToast = (
  variant: "notConfigured" | "uploadUnavailable" = "notConfigured"
) => {
  return toast.error((instance) => <StorageNotConfiguredToast variant={variant} toastId={instance.id} />, {
    id: "storage-not-configured-toast",
  });
};
