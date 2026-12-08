import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { workshopDateTime } from "@/lib/workshopDateTime";
import { APPROVAL_IDLE_ALERT_PARAM, APPROVAL_IDLE_SUPERVISOR_PATH, canViewApprovalIdleVehicles } from "@/hooks/useApprovalIdleVehicles";

const shownInMemory = new Map<string, string>();

/** Store only the date this browser showed the popup. The count comes from the cloud. */
function markPopupShown(account: string, date: string) {
  const key = `approval-idle-popup:${account}`;
  if (shownInMemory.get(key) === date) return false;
  try {
    if (window.sessionStorage.getItem(key) === date) return false;
    window.sessionStorage.setItem(key, date);
  } catch {
    // Browsers can disable session storage. Keep the popup deduplicated in memory.
  }
  shownInMemory.set(key, date);
  return true;
}

export function ApprovalIdleToast({ count }: { count: number | undefined }) {
  const { profile } = useAuth();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const { t } = useTranslation();
  const alreadyInList = pathname === "/supervisor" && new URLSearchParams(search).get("alert") === APPROVAL_IDLE_ALERT_PARAM;
  const account = profile?.tenant_id && profile.user_id && canViewApprovalIdleVehicles(profile.role)
    ? `${profile.tenant_id}:${profile.user_id}` : null;

  useEffect(() => {
    if (!account || !count || alreadyInList || !markPopupShown(account, workshopDateTime(Date.now()).date)) return;
    toast.warning(t("approvalIdleVehicles.title"), {
      description: t("approvalIdleVehicles.matching", { count }),
      duration: 12_000,
      action: { label: t("approvalIdleVehicles.open"), onClick: () => navigate(APPROVAL_IDLE_SUPERVISOR_PATH) },
    });
  }, [account, alreadyInList, count, navigate, t]);

  return null;
}
