import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { isQueryDatabaseTimeout, shouldRetryQuery } from "@/lib/queryRetry";

export const APPROVAL_IDLE_ALERT_PARAM = "approval-idle";
export const APPROVAL_IDLE_SUPERVISOR_PATH = `/supervisor?alert=${APPROVAL_IDLE_ALERT_PARAM}`;

export function canViewApprovalIdleVehicles(role: string | null | undefined) {
  return role === "admin" || role === "manager" || role === "supervisor";
}

interface ApprovalIdleQueryOptions {
  enabled?: boolean;
  page?: number;
  pageSize?: number;
  pause?: boolean;
}

export function useApprovalIdleVehicles({
  enabled = true, page = 1, pageSize = 1, pause = false,
}: ApprovalIdleQueryOptions = {}) {
  const { profile } = useAuth();
  const refreshMs = pageSize === 1 ? 300_000 : 60_000;
  const canView = Boolean(profile?.tenant_id && profile?.user_id && canViewApprovalIdleVehicles(profile.role));

  return useQuery({
    queryKey: ["vehicle_visit", "center", "approval_idle", profile?.tenant_id, profile?.user_id, profile?.role, page, pageSize],
    queryFn: async () => {
      // The site bell must not move the visit and work-order bundles into startup.
      const { listVehicleVisitCenterPage } = await import("@/lib/vehicleVisitLifecycle");
      return listVehicleVisitCenterPage({ tab: "approval_idle", page, pageSize });
    },
    enabled: enabled && canView,
    staleTime: refreshMs,
    refetchInterval: (query) => pause ? false : isQueryDatabaseTimeout(query.state.error) ? 300_000 : refreshMs,
    retry: (failureCount, error) => failureCount === 0 && shouldRetryQuery(failureCount, error),
  });
}
