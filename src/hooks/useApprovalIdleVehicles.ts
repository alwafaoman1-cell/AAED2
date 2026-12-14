import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { VehicleCenterPage } from "@/lib/vehicleVisitLifecycle";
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

export function useApprovalIdleVehicles(options: ApprovalIdleQueryOptions & { pageSize: number }): UseQueryResult<VehicleCenterPage>;
export function useApprovalIdleVehicles(options?: ApprovalIdleQueryOptions): UseQueryResult<{ total: number }>;
export function useApprovalIdleVehicles({
  enabled = true, page = 1, pageSize, pause = false,
}: ApprovalIdleQueryOptions = {}) {
  const { profile } = useAuth();
  const summary = pageSize === undefined;
  const refreshMs = summary ? 300_000 : 60_000;
  const canView = Boolean(profile?.tenant_id && profile?.user_id && canViewApprovalIdleVehicles(profile.role));

  return useQuery({
    queryKey: ["vehicle_visit", "center", "approval_idle", profile?.tenant_id, profile?.user_id, profile?.role, page, pageSize ?? "count"],
    queryFn: async ({ signal, client, queryKey }) => {
      // A single approval can change the entry, claim, workflow and order.
      // Let the foreground mount first. Coalesce repeated invalidations into
      // one trailing count without holding the list's request queue.
      if (summary) {
        const state = client.getQueryState(queryKey);
        const delay = state?.dataUpdatedAt && !state.error
          ? Math.min(10_000, state.dataUpdatedAt + 10_000 - Date.now())
          : state?.error ? 0 : 350;
        if (delay > 0) await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            signal.removeEventListener("abort", cancel);
            resolve();
          }, delay);
          function cancel() {
            clearTimeout(timer);
            reject(new DOMException("Cancelled alert count", "AbortError"));
          }
          signal.addEventListener("abort", cancel, { once: true });
        });
      }
      // The site bell must not move the visit and work-order bundles into startup.
      const { countIdleApprovals, listVehicleVisitCenterPage } = await import("@/lib/vehicleVisitLifecycle");
      if (summary) return countIdleApprovals(signal);
      return listVehicleVisitCenterPage({ tab: "approval_idle", page, pageSize, signal });
    },
    enabled: enabled && canView,
    refetchOnWindowFocus: (query) => !isQueryDatabaseTimeout(query.state.error),
    staleTime: refreshMs,
    refetchInterval: (query) => pause ? false : isQueryDatabaseTimeout(query.state.error) ? 300_000 : refreshMs,
    retry: (failureCount, error) => failureCount === 0 && shouldRetryQuery(failureCount, error),
  });
}
