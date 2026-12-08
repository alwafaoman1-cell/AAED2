import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, ShieldCheck, ReceiptText } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { salesStore } from "@/lib/salesStore";
import { useCreateClaimPayment, type PaymentMethod } from "@/hooks/useClaimPayments";
import { toast } from "sonner";
import type { PaymentTarget } from "@/lib/paymentTargets";
import { queryKeys } from "@/lib/queryKeys";
import { roundMoney, subtractMoney } from "@/lib/money";
import { calculateInsuranceSettlementPercentage } from "@/lib/insuranceSettlementPayment";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
  initialTarget?: PaymentTarget | null;
  lockInitialTarget?: boolean;
}

const METHOD_OPTIONS: { value: PaymentMethod; ar: string; en: string }[] = [
  { value: "cash", ar: "نقدي", en: "Cash" },
  { value: "bank_transfer", ar: "تحويل بنكي", en: "Bank transfer" },
  { value: "cheque", ar: "شيك", en: "Cheque" },
  { value: "offset", ar: "مقاصة", en: "Offset" },
];

function normalizeSearch(value: string) {
  return value.trim().replace(/\s+/g, " ");
}

export default function UnifiedAddPaymentDialog({ open, onOpenChange, onSaved, initialTarget = null, lockInitialTarget = false }: Props) {
  const { hasRole } = useAuth();
  const { i18n } = useTranslation();
  const text = (ar: string, en: string) => i18n.language.startsWith("en") ? en : ar;
  const canApproveSettlement = hasRole("admin", "manager");
  const createClaimPayment = useCreateClaimPayment();
  const queryClient = useQueryClient();
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [targets, setTargets] = useState<PaymentTarget[]>([]);
  const [selectedKey, setSelectedKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [amount, setAmount] = useState<string | null>(null);
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [settleWithDiscount, setSettleWithDiscount] = useState(false);
  const [settlementReason, setSettlementReason] = useState("");
  const [settlementPercentage, setSettlementPercentage] = useState("");

  const selected = useMemo(
    () => targets.find((target) => `${target.kind}:${target.id}` === selectedKey) || null,
    [targets, selectedKey],
  );

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setTargets(initialTarget ? [initialTarget] : []);
    setSelectedKey(initialTarget ? `${initialTarget.kind}:${initialTarget.id}` : "");
    setAmount(null);
    setMethod("cash");
    setDate(new Date().toISOString().slice(0, 10));
    setReference("");
    setNotes("");
    setSettleWithDiscount(false);
    setSettlementReason("");
    setSettlementPercentage("");
    void supabase.rpc("get_user_tenant_id").then(({ data, error }) => {
      if (error || !data) {
        setTenantId(null);
        toast.error(error?.message || (i18n.language.startsWith("en") ? "The organization could not be identified." : "تعذّر تحديد المؤسسة"));
      } else {
        setTenantId(String(data));
      }
    });
  }, [open, initialTarget, i18n]);

  useEffect(() => {
    setAmount(null);
    setSettleWithDiscount(false);
    setSettlementReason("");
    setSettlementPercentage("");
  }, [selected]);

  const insuranceInvoiceId = selected?.kind === "insurance_claim" ? selected.invoiceId : null;
  const insuranceClaimId = selected?.kind === "insurance_claim" ? selected.claimId : null;
  const canSettle = Boolean(insuranceInvoiceId && canApproveSettlement);
  const balance = useQuery({
    queryKey: [...queryKeys.insuranceInvoices.all, "settlement_balance", tenantId, insuranceInvoiceId, insuranceClaimId],
    enabled: Boolean(open && canSettle && settleWithDiscount && tenantId && method !== "cheque"),
    queryFn: async () => {
      const { data, error } = await supabase.from("insurance_invoices")
        .select("total,paid_amount,settlement_discount_amount,status")
        .eq("tenant_id", tenantId!)
        .eq("id", insuranceInvoiceId!)
        .eq("claim_id", insuranceClaimId!)
        .maybeSingle();
      if (error) throw error;
      if (!data || ["cancelled", "canceled", "void", "deleted"].includes(String(data.status).toLowerCase())) {
        throw new Error("SETTLEMENT_INVOICE_UNAVAILABLE");
      }
      const total = roundMoney(data.total);
      const paid = roundMoney(data.paid_amount);
      const recordedDiscount = roundMoney(data.settlement_discount_amount);
      return { total, paid, recordedDiscount, remaining: Math.max(0, subtractMoney(subtractMoney(total, paid), recordedDiscount)) };
    },
    refetchOnWindowFocus: false,
    retry: false,
  });

  const settlementBalance = settleWithDiscount ? balance.data : undefined;
  const currentBalance = settlementBalance?.remaining ?? roundMoney(selected?.remaining);
  const manualAmount = amount ?? (currentBalance > 0 ? currentBalance.toFixed(3) : "");
  const usesPercentage = settleWithDiscount && settlementPercentage.trim() !== "";
  const calculated = usesPercentage && settlementBalance
    ? calculateInsuranceSettlementPercentage(settlementBalance.total, settlementBalance.remaining, settlementPercentage)
    : null;
  const percentageAmounts = calculated?.status === "calculated" ? calculated : null;
  const paymentAmount = usesPercentage ? (percentageAmounts?.payment ?? 0) : roundMoney(manualAmount);
  const manualDiscount = settlementBalance && !usesPercentage
    ? Math.max(0, subtractMoney(settlementBalance.remaining, paymentAmount))
    : 0;
  const settlementDiscount = percentageAmounts?.discount ?? manualDiscount;
  const currency = (value: number) => `${Number(value || 0).toFixed(3)} ${text("ر.ع", "OMR")}`;
  const balanceError = text("تعذّر التحقق من الرصيد الحالي للفاتورة.", "The invoice balance could not be verified.");
  const changedBalance = text("تغيّرت قيمة الفاتورة أو رصيدها. راجع المبالغ الجديدة قبل الحفظ.", "The invoice total or balance changed. Review the updated amounts before saving.");
  const percentageError = calculated?.status === "invalid_percentage"
    ? text("أدخل نسبة أكبر من صفر وأقل من 100، حتى ثلاث خانات عشرية.", "Enter a percentage greater than 0 and less than 100, with up to three decimal places.")
    : calculated?.status === "zero_discount"
      ? text("النسبة المدخلة أقل من بيسة واحدة بعد التقريب.", "The discount rounds to less than one baisa.")
      : calculated?.status === "exceeds_balance"
        ? text("يجب أن يكون الخصم أقل من الرصيد المتبقي ليبقى مبلغ للدفعة.", "The discount must be less than the remaining balance so a payment is due.")
        : "";

  async function runSearch() {
    const needle = normalizeSearch(query);
    if (savingRef.current || loading) return;
    if (!tenantId) {
      toast.error(text("تعذّر تحديد المؤسسة", "The organization could not be identified."));
      return;
    }
    if (needle.length < 2) {
      toast.error(text("اكتب رقم فاتورة أو مطالبة أو اسم عميل أو رقم لوحة", "Enter an invoice number, claim number, customer name, or plate."));
      return;
    }
    setLoading(true);
    try {
      const pattern = `%${needle}%`;
      const [{ data: matchedCustomers, error: customerSearchError }, { data: matchedWorkOrders, error: workOrderSearchError }] = await Promise.all([
        (supabase.from("customers") as any)
          .select("id")
          .eq("tenant_id", tenantId)
          .or(`name.ilike.${pattern},phone.ilike.${pattern}`)
          .limit(25),
        (supabase.from("job_orders") as any)
          .select("id,order_number,vehicle_id")
          .eq("tenant_id", tenantId)
          .ilike("order_number", pattern)
          .limit(25),
      ]);
      if (customerSearchError) throw customerSearchError;
      if (workOrderSearchError) throw workOrderSearchError;
      const matchedCustomerIds = Array.from(new Set(((matchedCustomers || []) as any[]).map((row) => row.id).filter(Boolean)));
      const matchedWorkOrderIds = Array.from(new Set(((matchedWorkOrders || []) as any[]).map((row) => row.id).filter(Boolean)));
      const salesOr = [
        `doc_number.ilike.${pattern}`,
        `customer_name.ilike.${pattern}`,
        `vehicle_plate.ilike.${pattern}`,
        ...matchedCustomerIds.map((id) => `customer_id.eq.${id}`),
        ...matchedWorkOrderIds.map((id) => `work_order_id.eq.${id}`),
      ].join(",");
      const claimsOr = [
        `claim_number.ilike.${pattern}`,
        `vehicle_plate.ilike.${pattern}`,
        `insurance_company.ilike.${pattern}`,
        ...matchedCustomerIds.map((id) => `customer_id.eq.${id}`),
        ...matchedWorkOrderIds.map((id) => `job_order_id.eq.${id}`),
        ...matchedWorkOrderIds.map((id) => `auto_job_order_id.eq.${id}`),
      ].join(",");
      const [salesResult, claimsResult] = await Promise.all([
        (supabase.from("sales_documents") as any)
          .select("id,doc_number,subtotal,tax_total,total,paid_amount,balance_due,customer_id,customer_name,vehicle_plate,work_order_id,status")
          .eq("tenant_id", tenantId)
          .eq("doc_type", "invoice")
          .not("status", "in", "(cancelled,canceled,draft)")
          .or(salesOr)
          .limit(12),
        (supabase.from("insurance_claims") as any)
          .select("id,claim_number,customer_id,vehicle_id,vehicle_plate,insurance_company_id,insurance_company,estimated_amount,approved_amount,status,job_order_id,auto_job_order_id")
          .eq("tenant_id", tenantId)
          .not("status", "in", "(cancelled,rejected)")
          .or(claimsOr)
          .limit(12),
      ]);
      if (salesResult.error) throw salesResult.error;
      if (claimsResult.error) throw claimsResult.error;

      const claimRows = claimsResult.data || [];
      const claimIds = claimRows.map((row: any) => row.id);
      let paidByClaim = new Map<string, number>();
      let invoiceByClaim = new Map<string, { id: string; subtotal: number; vat: number; total: number; paid: number; settlementDiscount: number }>();
      if (claimIds.length) {
        const [{ data: payments, error }, { data: invoices, error: invoicesError }] = await Promise.all([
          (supabase.from("claim_payments") as any)
            .select("claim_id,amount,status")
            .eq("tenant_id", tenantId)
            .in("claim_id", claimIds)
            .neq("status", "bounced"),
          (supabase.from("insurance_invoices") as any)
            .select("id,claim_id,subtotal,vat,total,paid_amount,settlement_discount_amount,issued_at")
            .eq("tenant_id", tenantId)
            .in("claim_id", claimIds)
            .not("status", "in", "(cancelled,canceled,void,deleted)")
            .order("issued_at", { ascending: false }),
        ]);
        if (error) throw error;
        if (invoicesError) throw invoicesError;
        paidByClaim = (payments || []).reduce((map: Map<string, number>, row: any) => {
          map.set(row.claim_id, (map.get(row.claim_id) || 0) + Number(row.amount || 0));
          return map;
        }, paidByClaim);
        invoiceByClaim = (invoices || []).reduce((map: Map<string, { id: string; subtotal: number; vat: number; total: number; paid: number; settlementDiscount: number }>, row: any) => {
          if (!map.has(row.claim_id)) map.set(row.claim_id, {
            id: row.id,
            subtotal: Number(row.subtotal || 0),
            vat: Number(row.vat || 0),
            total: Number(row.total || 0),
            paid: Number(row.paid_amount || 0),
            settlementDiscount: Number(row.settlement_discount_amount || 0),
          });
          return map;
        }, invoiceByClaim);
      }

      const salesRows = salesResult.data || [];
      const workOrderIds = Array.from(new Set([
        ...salesRows.map((row: any) => row.work_order_id).filter(Boolean),
        ...claimRows.map((row: any) => row.job_order_id || row.auto_job_order_id).filter(Boolean),
      ]));
      let workOrdersById = new Map<string, { vehicle_id: string | null; order_number: string | null }>();
      if (workOrderIds.length) {
        const { data: workOrders, error } = await (supabase.from("job_orders") as any)
          .select("id,vehicle_id,order_number")
          .eq("tenant_id", tenantId)
          .in("id", workOrderIds);
        if (error) throw error;
        workOrdersById = (workOrders || []).reduce((map: Map<string, { vehicle_id: string | null; order_number: string | null }>, row: any) => {
          map.set(row.id, { vehicle_id: row.vehicle_id || null, order_number: row.order_number || null });
          return map;
        }, workOrdersById);
      }

      const customerIds = Array.from(new Set([
        ...claimRows.map((row: any) => row.customer_id).filter(Boolean),
        ...salesRows.map((row: any) => row.customer_id).filter(Boolean),
      ]));
      let customersById = new Map<string, string>();
      if (customerIds.length) {
        const { data: customers, error } = await (supabase.from("customers") as any)
          .select("id,name")
          .eq("tenant_id", tenantId)
          .in("id", customerIds);
        if (error) throw error;
        customersById = (customers || []).reduce((map: Map<string, string>, row: any) => {
          map.set(row.id, row.name || "—");
          return map;
        }, customersById);
      }

      const salesTargets: PaymentTarget[] = salesRows.map((row: any) => {
        const total = Number(row.total || 0);
        const paid = Number(row.paid_amount || 0);
        const remaining = Number(row.balance_due ?? Math.max(0, total - paid));
        const linkedWorkOrder = row.work_order_id ? workOrdersById.get(row.work_order_id) : null;
        return {
          kind: "sales_invoice",
          id: row.id,
          number: row.doc_number,
          customerId: row.customer_id || null,
          customerName: row.customer_name || "—",
          vehicleId: linkedWorkOrder?.vehicle_id || null,
          vehiclePlate: row.vehicle_plate || null,
          workOrderId: row.work_order_id || null,
          claimId: null,
          invoiceId: row.id,
          subtotal: Number(row.subtotal || 0),
          vat: Number(row.tax_total || 0),
          total,
          paid,
          remaining,
        };
      });

      const claimTargets: PaymentTarget[] = claimRows.map((row: any) => {
        const linkedInvoice = invoiceByClaim.get(row.id);
        const total = linkedInvoice?.total ?? Number(row.approved_amount || row.estimated_amount || 0);
        const paid = linkedInvoice?.paid ?? (paidByClaim.get(row.id) || 0);
        const discount = linkedInvoice?.settlementDiscount || 0;
        return {
          kind: "insurance_claim",
          id: row.id,
          number: row.claim_number,
          customerId: row.customer_id,
          customerName: customersById.get(row.customer_id) || "—",
          vehicleId: row.vehicle_id || null,
          vehiclePlate: row.vehicle_plate || null,
          workOrderId: row.job_order_id || row.auto_job_order_id || null,
          claimId: row.id,
          invoiceId: linkedInvoice?.id || null,
          insuranceCompanyId: row.insurance_company_id || null,
          insuranceCompany: row.insurance_company || "—",
          subtotal: linkedInvoice?.subtotal,
          vat: linkedInvoice?.vat,
          total,
          paid,
          settlementDiscount: discount,
          remaining: Math.max(0, total - paid - discount),
        };
      });

      const next = [...salesTargets, ...claimTargets].filter((target) => target.remaining > 0.001);
      setTargets(next);
      setSelectedKey(next[0] ? `${next[0].kind}:${next[0].id}` : "");
      if (!next.length) toast.info(text("لا توجد فاتورة أو مطالبة مفتوحة مطابقة للبحث", "No matching open invoices or claims."));
    } catch (error: any) {
      toast.error(error?.message || text("تعذر البحث عن الدفعة", "The search could not be completed."));
    } finally {
      setLoading(false);
    }
  }

  async function save() {
    if (savingRef.current) return;
    if (!tenantId) return toast.error(text("تعذّر تحديد المؤسسة", "The organization could not be identified."));
    if (!selected) return toast.error(text("اختر الفاتورة أو المطالبة", "Select an invoice or claim."));
    if (settleWithDiscount) {
      if (selected.kind !== "insurance_claim" || !selected.invoiceId) return toast.error(text("اختر فاتورة تأمين مرتبطة بالمطالبة.", "Select an insurance invoice linked to the claim."));
      if (!canApproveSettlement) return toast.error(text("خصم التسوية يحتاج صلاحية المدير", "A settlement discount requires manager permission."));
      if (method === "cheque") return toast.error(text("يُسجل الخصم عند تحصيل الشيك.", "The discount is recorded when the cheque clears."));
      if (!settlementBalance || balance.isError || balance.isFetching) return toast.error(balanceError);
      if (usesPercentage && !percentageAmounts) return toast.error(percentageError);
      if (settlementDiscount <= 0) return toast.error(text("يجب أن يكون المبلغ المستلم أقل من الرصيد لإضافة خصم تسوية.", "The payment must be less than the balance to record a settlement discount."));
      if (!settlementReason.trim()) return toast.error(text("اكتب سبب خصم التسوية.", "Enter a reason for the settlement discount."));
    }
    const value = paymentAmount;
    if (!Number.isFinite(value) || value <= 0) return toast.error(text("أدخل مبلغاً صحيحاً", "Enter a valid amount."));
    if (currentBalance <= 0) return toast.error(text("الفاتورة مدفوعة بالكامل ولا يمكن تسجيل دفعة إضافية", "The invoice has been paid in full."));
    if (value > currentBalance) return toast.error(text("المبلغ يتجاوز الرصيد المتبقي", "The amount exceeds the remaining balance") + ` (${currency(currentBalance)}).`);

    savingRef.current = true;
    setSaving(true);
    try {
      if (settlementBalance) {
        const latest = await balance.refetch();
        if (latest.error || !latest.data) throw new Error(balanceError);
        if (latest.data.total !== settlementBalance.total || latest.data.paid !== settlementBalance.paid
          || latest.data.recordedDiscount !== settlementBalance.recordedDiscount) {
          throw new Error(changedBalance);
        }
      }
      if (selected.kind === "sales_invoice") {
        const refreshed = await salesStore.refreshOne(selected.invoiceId);
        if (!refreshed) throw new Error(text("الفاتورة المرتبطة غير موجودة أو لم تعد متاحة", "The linked invoice is no longer available."));
        await salesStore.addPayment(selected.invoiceId, {
          amount: value,
          method,
          date,
          reference: reference || undefined,
          note: notes || undefined,
        });
      } else {
        const payment = await createClaimPayment.mutateAsync({
          tenant_id: tenantId,
          claim_id: selected.claimId,
          insurance_company_id: selected.insuranceCompanyId,
          amount: value,
          payment_method: method,
          payment_date: date,
          offset_against_invoice_id: selected.invoiceId,
          reference_number: reference || null,
          status: method === "cheque" ? "pending" : "cleared",
          notes: notes || null,
          settlement_discount_amount: settleWithDiscount ? settlementDiscount : 0,
          settlement_discount_reason: settleWithDiscount ? settlementReason.trim() : null,
        });
        if (settleWithDiscount && (!payment?.id || payment.claim_id !== selected.claimId
          || payment.offset_against_invoice_id !== selected.invoiceId || payment.status !== "cleared"
          || roundMoney(payment.amount) !== value || roundMoney(payment.settlement_discount_amount) !== settlementDiscount)) {
          throw new Error(text("لم يتأكد حفظ التسوية. راجع سجل الدفعات قبل إعادة المحاولة.",
            "The settlement could not be confirmed. Review the payment history before trying again."));
        }
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.workOrderFinancials.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.insuranceInvoices.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.claimPayments.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.reportCenter.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.reports.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.monthlyVehicleProfitability.all }),
        queryClient.invalidateQueries({ queryKey: ["sales_documents"] }),
        queryClient.invalidateQueries({ queryKey: ["sales_payments"] }),
        queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
        queryClient.invalidateQueries({ queryKey: ["accounting"] }),
      ]);
      toast.success(text("تم حفظ الدفعة وربطها رسميًا", "Payment saved."));
      onSaved?.();
      onOpenChange(false);
    } catch (error: any) {
      toast.error(error?.message || text("تعذر حفظ الدفعة", "The payment could not be saved."));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!savingRef.current) onOpenChange(next); }}>
      <DialogContent dir={i18n.dir()} className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{text("إضافة دفعة موحدة", "Add payment")}</DialogTitle>
        </DialogHeader>

        {!lockInitialTarget && <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-2">
          <div className="relative">
            <Search className="absolute top-2.5 start-3 h-4 w-4 text-muted-foreground" />
            <Input
              className="ps-9"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") void runSearch(); }}
              placeholder={text("ابحث بالعميل، الفاتورة، المطالبة، أو رقم اللوحة", "Search by customer, invoice, claim, or plate")}
            />
          </div>
          <Button onClick={runSearch} disabled={loading || saving}>{loading ? text("جارٍ البحث…", "Searching…") : text("بحث", "Search")}</Button>
        </div>}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label>{text("نتائج البحث", "Search results")}</Label>
            <div className="border rounded-lg divide-y max-h-72 overflow-y-auto">
              {targets.length === 0 ? (
                <div className="p-6 text-sm text-muted-foreground text-center">{text("ابحث لاختيار مصدر الدفعة", "Search for an invoice or claim")}</div>
              ) : targets.map((target) => {
                const key = `${target.kind}:${target.id}`;
                const active = selectedKey === key;
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={saving} onClick={() => setSelectedKey(key)}
                    className={`w-full text-start p-3 hover:bg-secondary/30 ${active ? "bg-primary/10" : ""}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        {target.kind === "insurance_claim" ? <ShieldCheck size={16} /> : <ReceiptText size={16} />}
                        <span className="font-semibold">{target.number}</span>
                      </div>
                      <Badge variant={target.kind === "insurance_claim" ? "secondary" : "outline"}>
                        {target.kind === "insurance_claim" ? text("مطالبة", "Claim") : text("فاتورة", "Invoice")}
                      </Badge>
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {target.customerName} {target.vehiclePlate ? `— ${target.vehiclePlate}` : ""}
                    </div>
                    <div className="mt-1 text-xs">
                      {text("المتبقي", "Balance")}: <span className="font-mono font-bold text-primary">{currency(active ? currentBalance : target.remaining)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-3">
            <div className="rounded-lg border bg-secondary/20 p-3 text-sm">
              {selected ? (
                <div className="space-y-1">
                  <div className="font-semibold">{selected.kind === "insurance_claim" ? text("مطالبة تأمين", "Insurance claim") : text("فاتورة مبيعات", "Sales invoice")}: {selected.number}</div>
                  <div>{text("العميل", "Customer")}: {selected.customerName}</div>
                  {selected.vehiclePlate && <div>{text("المركبة", "Vehicle")}: {selected.vehiclePlate}</div>}
                  {selected.kind === "insurance_claim" && <div>{text("شركة التأمين", "Insurer")}: {selected.insuranceCompany}</div>}
                  <div className="grid grid-cols-2 md:grid-cols-5 gap-2 pt-2">
                    <div><span className="text-muted-foreground">{text("قبل الضريبة", "Before VAT")}</span><br />{currency(selected.subtotal ?? Math.max(0, selected.total - (selected.vat || 0)))}</div>
                    <div><span className="text-muted-foreground">{text("ضريبة الفاتورة الكاملة", "Invoice VAT")}</span><br />{currency(selected.vat || 0)}</div>
                    <div><span className="text-muted-foreground">{text("الإجمالي شامل الضريبة", "Total including VAT")}</span><br />{currency(settlementBalance?.total ?? selected.total)}</div>
                    <div><span className="text-muted-foreground">{text("المدفوع", "Paid")}</span><br />{currency(settlementBalance?.paid ?? selected.paid)}</div>
                    <div><span className="text-muted-foreground">{text("المتبقي", "Balance")}</span><br /><b>{currency(currentBalance)}</b></div>
                  </div>
                  <div className="pt-2 text-xs text-muted-foreground">
                    {text("ضريبة الفاتورة ثابتة من إجمالي الفاتورة، والدفعة الجزئية تغيّر المدفوع والمتبقي فقط.",
                      "VAT is calculated on the invoice total. A partial payment updates the paid amount and balance.")}
                  </div>
                  {selected.kind === "insurance_claim" && Number(selected.settlementDiscount || 0) > 0 && (
                    <div className="text-xs text-amber-700">{text("خصم تسوية داخلي سابق", "Previous settlement discount")}: {currency(selected.settlementDiscount || 0)}</div>
                  )}
                </div>
              ) : text("اختر نتيجة لربط الدفعة رسميًا.", "Select a result to link the payment.")}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="unified-payment-amount">{text("المبلغ", "Amount")}</Label>
                <Input id="unified-payment-amount" type="number" step="0.001"
                  value={usesPercentage ? (percentageAmounts?.payment.toFixed(3) ?? "") : manualAmount}
                  readOnly={usesPercentage} disabled={saving} onChange={(event) => setAmount(event.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="unified-payment-date">{text("التاريخ", "Date")}</Label>
                <Input id="unified-payment-date" type="date" value={date} disabled={saving} onChange={(event) => setDate(event.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="unified-payment-method">{text("طريقة الدفع", "Payment method")}</Label>
                <Select value={method} dir={i18n.dir()} disabled={saving} onValueChange={(value) => {
                  setMethod(value as PaymentMethod);
                  if (value === "cheque") {
                    setSettleWithDiscount(false);
                    setSettlementReason("");
                    setSettlementPercentage("");
                  }
                }}>
                  <SelectTrigger id="unified-payment-method"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {METHOD_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{text(option.ar, option.en)}</SelectItem>)}
                  </SelectContent>
                </Select>
                {method === "cheque" && <p className="text-xs text-muted-foreground">{text("يُسجَّل الشيك معلقًا، ويمكن اعتماد خصم التسوية عند تأكيد تحصيله.",
                  "The cheque is recorded as pending. A settlement discount can be approved when it clears.")}</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="unified-payment-reference">{text("رقم المرجع", "Reference number")}</Label>
                <Input id="unified-payment-reference" value={reference} disabled={saving} onChange={(event) => setReference(event.target.value)} />
              </div>
              <div className="space-y-1.5 md:col-span-2">
                <Label htmlFor="unified-payment-notes">{text("ملاحظات", "Notes")}</Label>
                <Textarea id="unified-payment-notes" rows={2} value={notes} disabled={saving} onChange={(event) => setNotes(event.target.value)} />
              </div>
              {canSettle && (
                <div className="space-y-3 md:col-span-2 rounded-lg border border-amber-300 bg-amber-50/60 p-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <Label htmlFor="unified-settlement-discount">{text("إغلاق الفاتورة بخصم تسوية داخلي", "Close invoice with an internal settlement discount")}</Label>
                      <p className="text-xs text-muted-foreground">{text("يُسجل الخصم في التسوية الداخلية. يحتفظ مستند الفاتورة بإجماليه وضريبته.", "The discount is recorded in the internal settlement. The invoice document keeps its total and VAT.")}</p>
                    </div>
                    <Switch id="unified-settlement-discount" checked={settleWithDiscount} disabled={method === "cheque" || saving}
                      onCheckedChange={checked => {
                        setSettleWithDiscount(checked);
                        if (!checked) setSettlementPercentage("");
                      }} />
                  </div>
                  {settleWithDiscount && (
                    <>
                      {balance.isError ? <p role="alert" className="text-sm text-destructive">{balanceError}{" "}
                        <Button type="button" variant="link" className="h-auto p-0" onClick={() => void balance.refetch()}>{text("إعادة المحاولة", "Retry")}</Button>
                      </p> : !settlementBalance && <p role="status" className="text-sm">{text("جارٍ التحقق من الرصيد…", "Verifying the invoice balance…")}</p>}
                      <div className="space-y-1.5">
                        <Label htmlFor="unified-settlement-percentage">{text("نسبة الخصم (%)", "Discount percentage (%)")}</Label>
                        <Input id="unified-settlement-percentage" inputMode="decimal" dir="ltr" value={settlementPercentage}
                          disabled={saving || !settlementBalance || balance.isError}
                          aria-describedby="unified-settlement-percentage-hint"
                          aria-invalid={Boolean(percentageError)}
                          placeholder="10" onChange={event => setSettlementPercentage(event.target.value)} />
                        <p id="unified-settlement-percentage-hint" className="text-xs text-muted-foreground">
                          {text("تُحسب من إجمالي الفاتورة شامل الضريبة. اتركها فارغة لتحديد مبلغ الدفعة يدويًا.",
                            "Calculated from the invoice total including VAT. Leave blank to enter the payment amount manually.")}
                        </p>
                        {percentageError && <p role="alert" className="text-sm text-destructive">{percentageError}</p>}
                      </div>
                      {settlementBalance && (!usesPercentage || percentageAmounts) && (
                        <div className="grid grid-cols-2 gap-2 text-sm">
                          <div>{text("المبلغ المستلم", "Payment received")} <b>{currency(paymentAmount)}</b></div>
                          <div>{text("خصم التسوية", "Settlement discount")} <b className="text-amber-700">{currency(settlementDiscount)}</b></div>
                        </div>
                      )}
                      <div className="space-y-1.5">
                        <Label htmlFor="unified-settlement-reason">{text("سبب الخصم *", "Discount reason *")}</Label>
                        <Textarea id="unified-settlement-reason" rows={2} value={settlementReason} disabled={saving}
                          onChange={(event) => setSettlementReason(event.target.value)}
                          placeholder={text("مثال: خصم مقابل تسريع سداد شركة التأمين", "Example: Discount agreed for prompt insurer payment")} />
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>{text("إلغاء", "Cancel")}</Button>
          <Button onClick={save} disabled={saving || !selected || (settleWithDiscount && (!settlementBalance || balance.isError || balance.isFetching || Boolean(percentageError)))}>
            {saving ? text("جارٍ الحفظ…", "Saving…") : text("حفظ الدفعة", "Save payment")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
