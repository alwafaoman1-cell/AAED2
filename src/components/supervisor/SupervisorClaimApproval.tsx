import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import { useUpdateClaimStatus } from "@/hooks/useInsuranceClaims";
import { supabase } from "@/integrations/supabase/client";
import { isUuid } from "@/lib/uuid";
import { parseMoneyInput } from "@/lib/formatters/numberFormat";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import "@/lib/i18n/vehicleVisitMessages";

/** Uses the existing approval mutation and its server guards. No new approval API. */
export function SupervisorClaimApproval({ claimId, onApproved, allowSupervisor = false }: {
  claimId: string;
  onApproved: () => void;
  allowSupervisor?: boolean;
}) {
  const { profile, hasRole } = useAuth();
  const { t } = useTranslation();
  const tr = (key: string) => t(`vehicleVisitMessages.${key}`);
  const authorized = hasRole("admin", "manager") || (allowSupervisor && hasRole("supervisor"));
  const query = useQuery({ queryKey: ["vehicle_visit", "approval", profile?.tenant_id, profile?.user_id, claimId],
    queryFn: async () => {
      const { data, error } = await supabase.from("insurance_claims")
        .select("id,status,approved_amount,estimated_amount")
        .eq("id", claimId).eq("tenant_id", profile!.tenant_id).is("deleted_at", null).maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("CLAIM_NOT_FOUND_OR_FORBIDDEN");
      return data;
    },
    enabled: authorized && !!profile?.tenant_id && isUuid(claimId),
    retry: false, staleTime: 0 });
  const update = useUpdateClaimStatus({ notify: false });
  const [amount, setAmount] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [failure, setFailure] = useState<"save" | "links" | null>(null);
  const pending = useRef(false);
  const scope = JSON.stringify([profile?.tenant_id, profile?.user_id, profile?.role, claimId]);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  useEffect(() => {
    currentScope.current = scope;
    setConfirmed(false); setAmount(null); setFailure(null);
    return () => { currentScope.current = ""; };
  }, [scope]);
  const value = amount ?? String(query.data?.approved_amount || query.data?.estimated_amount || "");
  async function approve() {
    const approvedAmount = parseMoneyInput(value);
    if (!authorized || !profile?.tenant_id || query.data?.status !== "pending" || !confirmed
      || pending.current || !Number.isFinite(approvedAmount) || approvedAmount <= 0) return;
    pending.current = true; setFailure(null);
    try {
      const saved: unknown = await update.mutateAsync({ id: claimId, status: "approved", approved_amount: approvedAmount, expected_status: "pending" });
      if (!saved || typeof saved !== "object" || Array.isArray(saved) || !("id" in saved) || saved.id !== claimId
        || !("tenant_id" in saved) || saved.tenant_id !== profile.tenant_id || !("status" in saved) || saved.status !== "approved"
        || !("approved_amount" in saved) || (typeof saved.approved_amount !== "number" && typeof saved.approved_amount !== "string")
        || !Number.isFinite(Number(saved.approved_amount)) || Math.abs(Number(saved.approved_amount) - approvedAmount) > 0.0005) throw new Error("approval_unconfirmed");
    } catch (error) {
      if (currentScope.current === scope) {
        setFailure(String((error as Error)?.message || error).includes("VEHICLE_VISIT_LINK_REVIEW_REQUIRED") ? "links" : "save");
        void query.refetch();
      }
      return;
    }
    finally { pending.current = false; }
    if (currentScope.current !== scope) return;
    setConfirmed(false);
    onApproved();
  }
  if (!authorized) return <p className="text-sm">{tr("approveRole")}</p>;
  if (query.isError) return <p role="alert">{tr("approveFailed")}</p>;
  if (query.isPending) return <p role="status">{tr("loading")}</p>;
  if (query.data?.status !== "pending") return <p role="status">{tr("approvalStatusChanged")}</p>;
  return <div className="space-y-3 rounded-lg border p-3">
    <label className="block space-y-2"><span>{tr("amount")}</span><Input inputMode="decimal" className="min-h-11" value={value}
      disabled={update.isPending} onChange={event => { setAmount(event.target.value); setConfirmed(false); }} /></label>
    <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="h-5 w-5" checked={confirmed} disabled={update.isPending}
      onChange={event => setConfirmed(event.target.checked)} /><span>{tr("approveConfirm")}</span></label>
    <Button type="button" className="min-h-11" disabled={!confirmed || update.isPending || query.isFetching || !(parseMoneyInput(value) > 0)} onClick={() => void approve()}>{tr("approve")}</Button>
    {failure && <p role="alert">{tr(failure === "links" ? "errors.CONFLICT" : "approveFailed")}</p>}
  </div>;
}
