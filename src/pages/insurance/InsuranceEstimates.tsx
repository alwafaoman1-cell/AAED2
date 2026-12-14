// قائمة تقديرات الإصلاح — مأخوذة من المطالبات (lump_sum / UPL)
// مع زر text("تحويل إلى فاتورة ضريبية", "Convert to tax invoice") يُنشئ سجلًا في insurance_invoices
// بنفس صيغة فاتورة الضريبة في صفحة الموافقة، ثم يفتح محرر الفاتورة.
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Search, Eye, FileText, Receipt, Filter, CheckCircle2, AlertTriangle, FileSpreadsheet, ArrowLeftRight,
  Printer, X, CheckSquare, Plus,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import StatCard from "@/components/StatCard";
import PdfPreviewDialog from "@/components/PdfPreviewDialog";
import EditInsuranceInvoiceDialog from "@/components/insurance/EditInsuranceInvoiceDialog";
import { useInsuranceClaims, useUpdateClaimStatus, type InsuranceClaim } from "@/hooks/useInsuranceClaims";
import { useInsuranceCompanies } from "@/hooks/useInsuranceCompanies";
import {
  useInsuranceInvoices,
  useCreateInsuranceInvoice,
  type InsuranceInvoice,
} from "@/hooks/useInsuranceInvoices";
import { getClaimTaxInvoiceHtml } from "@/lib/insurancePdfTemplates";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import {
  buildRepairEstimateHtml, prepareRepairEstimate, joinEstimatePages, loadRepairEstimateTerms,
  normalizeClaimEstimationType, repairEstimateTotal, repairEstimatePlate, readEstimateSource, shareEstimatePreview,
} from "@/lib/repairEstimate";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { formatDateLatin } from "@/lib/numberUtils";
import { buildPublicUrl } from "@/lib/publicAccessSettingsStore";
import { insuranceInvoiceError, readInsuranceBillingEvidence } from "@/lib/insuranceInvoiceEligibility";
import { getClaimEstimateNumberState } from "@/lib/claimEstimateLifecycle";

const AR_STATUS_LABEL: Record<string, string> = {
  pending: "قيد الانتظار",
  approved: "معتمدة",
  rejected: "مرفوضة",
  paid: "مدفوعة",
  cancelled: "ملغاة",
};
const STATUS_COLORS: Record<string, string> = {
  pending: "bg-warning/15 text-warning",
  approved: "bg-success/15 text-success",
  rejected: "bg-destructive/15 text-destructive",
  paid: "bg-info/15 text-info",
  cancelled: "bg-muted text-muted-foreground",
};

export default function InsuranceEstimates() {
  const navigate = useNavigate();
  const { data: claims, isLoading, refetch } = useInsuranceClaims();
  const { i18n } = useTranslation();
  const { hasRole } = useAuth();
  const language = i18n.language.startsWith("en") ? "en" : "ar";
  const text = (ar: string, en: string) => language === "en" ? en : ar;
  const STATUS_LABEL: Record<string, string> = language === "en" ? {
    pending: "Pending", approved: "Approved", rejected: "Rejected", paid: "Paid", cancelled: "Cancelled",
  } : AR_STATUS_LABEL;
  const estimateLabel = (type: string) => type === "upl" ? "UPL" : type === "auto"
    ? text("تلقائي", "Initial") : text("إجمالي", "Lump sum");
  const estimateDate = (c: InsuranceClaim) => (c as InsuranceClaim & { estimate_date?: string }).estimate_date || c.created_at?.slice(0, 10);
  const [previewFile, setPreviewFile] = useState<{ name: string; blob?: Blob; claimId?: string; number?: string }>();
  const [preparing, setPreparing] = useState(false);
  const { data: invoices } = useInsuranceInvoices();
  const { data: companiesList } = useInsuranceCompanies();
  const createInvoice = useCreateInsuranceInvoice();
  const updateStatus = useUpdateClaimStatus();

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all"); // all | lump_sum | upl
  const [convertedFilter, setConvertedFilter] = useState("all"); // all | converted | not_converted

  const [previewHtml, setPreviewHtml] = useState("");
  const [previewTitle, setPreviewTitle] = useState("");
  const [showPreview, setShowPreview] = useState(false);
  const [editInvoice, setEditInvoice] = useState<InsuranceInvoice | null>(null);
  const [busyClaimId, setBusyClaimId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  // Map claim_id → invoice (latest) لمعرفة المُحوّل إلى فاتورة
  const invoiceByClaim = useMemo(() => {
    const m = new Map<string, InsuranceInvoice>();
    (invoices || []).forEach((inv) => {
      if (inv.status === "cancelled") return;
      for (const claimId of [inv.claim_id, ...(inv.covered_claim_ids || [])]) {
        if (!m.has(claimId)) m.set(claimId, inv);
      }
    });
    return m;
  }, [invoices]);

  const filtered = useMemo(() => {
    return (claims || []).filter((c) => {
      if (statusFilter !== "all" && c.status !== statusFilter) return false;
      const t = normalizeClaimEstimationType(c.estimation_type);
      if (typeFilter !== "all" && t !== typeFilter) return false;
      const hasInv = invoiceByClaim.has(c.id);
      if (convertedFilter === "converted" && !hasInv) return false;
      if (convertedFilter === "not_converted" && hasInv) return false;
      if (!search) return true;
      const s = search.toLowerCase();
      return (
        c.claim_number.toLowerCase().includes(s) ||
        c.insurance_company.toLowerCase().includes(s) ||
        repairEstimatePlate(c).toLowerCase().includes(s) ||
        (c.customer?.name || "").toLowerCase().includes(s)
      );
    });
  }, [claims, search, statusFilter, typeFilter, convertedFilter, invoiceByClaim]);

  const totalEstimated = filtered.reduce((s, c) => s + repairEstimateTotal(c), 0);
  const totalApproved = filtered.reduce((s, c) => s + Number(c.approved_amount || 0), 0);
  const convertedCount = filtered.filter((c) => invoiceByClaim.has(c.id)).length;

  function getClaimItems(c: InsuranceClaim, subtotal: number): { description: string; quantity: number; unit_price: number }[] {
    const t = normalizeClaimEstimationType(c.estimation_type);
    const upl = (c as any).upl_items as any[] | undefined;
    if (t === "upl" && Array.isArray(upl) && upl.length) {
      const sourceTotal = upl.reduce((sum, it) => sum + (Number(it.quantity) || 1) * (Number(it.unit_price) || 0), 0);
      if (sourceTotal > 0) return upl.map((it) => ({
        description: String(it.description ?? ""),
        quantity: Number(it.quantity) || 1,
        unit_price: Number(((Number(it.unit_price) || 0) * subtotal / sourceTotal).toFixed(3)),
      }));
    }
    return [{
      description: `إصلاح أضرار المركبة - مطالبة ${c.claim_number}`,
      quantity: 1,
      unit_price: subtotal,
    }];
  }

  async function handlePreviewEstimate(c: InsuranceClaim) {
    if (preparing) return;
    setPreparing(true);
    try {
      const canWrite = hasRole("admin", "manager", "insurance") && !["cancelled", "rejected"].includes(c.status);
      const reference = await getClaimEstimateNumberState(c.id, canWrite);
      if (!reference.number || reference.historical_conflict) {
        toast.error(text("راجع رقم التقدير داخل المطالبة.", "Review the estimate number in the claim."));
        return;
      }
      const number = reference.number;
      const { html, saved, archiveUnavailable } = canWrite
        ? await prepareRepairEstimate(c.id, { number, language })
        : { html: buildRepairEstimateHtml(await readEstimateSource(c.id, number),
          { number, language, terms: await loadRepairEstimateTerms() }), saved: null, archiveUnavailable: false };
      if (archiveUnavailable) toast.warning(text("معاينة محلية. لم يُحفظ PDF في الأرشيف.", "Local preview. The PDF was not archived."));
      if (saved && !saved.reused) void refetch();
      setPreviewFile({ name: "Estimate-" + number, blob: saved?.blob, claimId: c.id, number });
      setPreviewHtml(html);
      setPreviewTitle(text("تقدير الإصلاح ", "Repair estimate ") + number);
      setShowPreview(true);
    } catch {
      toast.error(text("تعذّر تأكيد حفظ التقدير. حدّث المطالبة وحاول مجددًا.", "Could not verify the estimate. Refresh the claim and retry."));
    } finally { setPreparing(false); }
  }

  async function handlePreviewInvoice(inv: InsuranceInvoice) {
    const claim = (claims || []).find((c) => c.id === inv.claim_id);
    const storedItems = Array.isArray(inv.items) && inv.items.length
      ? inv.items.map((it: any) => ({
          description: String(it.description ?? ""),
          quantity: Number(it.quantity) || 1,
          unit_price: Number(it.unit_price) || 0,
        }))
      : [{
          description: `إصلاح أضرار المركبة - مطالبة ${claim?.claim_number || "—"}`,
          quantity: 1,
          unit_price: Number(inv.subtotal),
        }];
    const company = (companiesList || []).find((c) => c.id === (inv as any).insurance_company_id);
    const html = await getClaimTaxInvoiceHtml({
      invoiceNumber: inv.invoice_number,
      invoiceDate: inv.invoice_date || inv.issued_at.slice(0, 10),
      dueDate: inv.due_date,
      claimNumber: claim?.claim_number || "—",
      insuranceCompany: inv.insurance_company_name,
      insuranceCompanyLogoUrl: (company as any)?.logo_url ?? null,
      vehicle: {
        make: inv.vehicle_make, model: inv.vehicle_model, plate: inv.vehicle_plate,
        year: claim?.vehicle?.year,
      },
      customerName: claim?.customer?.name,
      items: storedItems,
      vatRate: inv.subtotal > 0 ? (Number(inv.vat) / Number(inv.subtotal)) * 100 : 5,
      notes: inv.notes,
      lpoNumber: inv.lpo_number,
      estimationType: (claim?.estimation_type as any) || null,
      verifyUrl: (inv as any).secure_token ? buildPublicUrl(`/invoice/view/${(inv as any).secure_token}`) : null,
    }, language);
    setPreviewHtml(html);
    setPreviewFile(undefined);
    setPreviewTitle(text("فاتورة ", "Invoice ") + inv.invoice_number);
    setShowPreview(true);
  }

  async function convertToInvoice(c: InsuranceClaim) {
    if (c.status !== "approved" && c.status !== "paid") {
      toast.error(text("لا يمكن تحويل مطالبة غير معتمدة إلى فاتورة", "Approve the claim before invoicing"));
      return;
    }
    setBusyClaimId(c.id);
    try {
      const { subtotal, vat, total, lpo_number } = await readInsuranceBillingEvidence(c.id);
      const items = getClaimItems(c, subtotal);

      const { data: tenant } = await supabase.rpc("get_user_tenant_id");
      if (!tenant) throw new Error(text("تعذّر التعرف على المستأجر", "Workshop not identified"));

      const created = await createInvoice.mutateAsync({
        tenant_id: tenant as string,
        claim_id: c.id,
        insurance_company_id: c.insurance_company_id ?? null,
        insurance_company_name: c.insurance_company,
        vehicle_make: c.vehicle?.brand ?? (c as any).vehicle_make ?? null,
        vehicle_model: c.vehicle?.model ?? (c as any).vehicle_model ?? null,
        vehicle_plate: c.vehicle?.plate_number ?? (c as any).vehicle_plate ?? null,
        subtotal,
        vat,
        total,
        paid_amount: 0,
        status: "issued",
        lpo_number,
        items,
      });
      // افتح محرر الفاتورة لتعديل الـ L.P.O / الملاحظات / الاستحقاق قبل الإصدار
      setEditInvoice(created as any);
      return true;
    } catch (e: any) {
      toast.error(insuranceInvoiceError(e));
      return false;
    } finally {
      setBusyClaimId(null);
    }
  }

  function exportCsv() {
    if (!filtered.length) { toast.error(text("لا توجد بيانات للتصدير", "No data to export")); return; }
    const headers = language === "en" ? ["Claim number", "Date", "Company", "Vehicle", "Type", "Estimate", "Approved", "Status", "Invoiced"]
      : ["رقم المطالبة", "التاريخ", "الشركة", "المركبة", "النوع", "المبلغ المقدّر", "المعتمد", "الحالة", "محولة لفاتورة"];
    const rows = filtered.map((c) => {
      const t = normalizeClaimEstimationType(c.estimation_type);
      return [
        c.claim_number,
        estimateDate(c),
        c.insurance_company,
        `${c.vehicle?.brand || (c as any).vehicle_make || ""} ${c.vehicle?.model || (c as any).vehicle_model || ""}`.trim(),
        estimateLabel(t),
        repairEstimateTotal(c).toFixed(3),
        Number(c.approved_amount).toFixed(3),
        STATUS_LABEL[c.status] || c.status,
        invoiceByClaim.has(c.id) ? text("نعم", "Yes") : text("لا", "No"),
      ];
    });
    const csv = [headers, ...rows]
      .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `claim-estimates-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(text("تم تصدير الملف", "File exported"));
  }

  // ===== Bulk actions =====
  const allSelected = filtered.length > 0 && filtered.every((c) => selected.has(c.id));
  function toggleAll() {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(filtered.map((c) => c.id)));
  }
  function toggleOne(id: string) {
    setSelected((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });
  }
  const selectedClaims = useMemo(
    () => filtered.filter((c) => selected.has(c.id)),
    [filtered, selected]
  );

  async function bulkChangeStatus(status: "pending" | "approved" | "rejected" | "paid" | "cancelled") {
    if (!selectedClaims.length) return;
    setBulkBusy(true);
    try {
      for (const c of selectedClaims) {
        if (c.status === status) continue;
        await updateStatus.mutateAsync({ id: c.id, status });
      }
      toast.success(text(`تم تحديث ${selectedClaims.length} تقدير`, `Updated ${selectedClaims.length} estimates`));
      setSelected(new Set());
    } catch (e: any) {
      toast.error(e.message || text("فشل تحديث الحالات", "Could not change status"));
    } finally {
      setBulkBusy(false);
    }
  }

  async function bulkConvertToInvoice() {
    const eligible = selectedClaims.filter(
      (c) => (c.status === "approved" || c.status === "paid") && !invoiceByClaim.has(c.id)
    );
    if (!eligible.length) {
      toast.error(text("لا توجد تقديرات معتمدة قابلة للتحويل ضمن المحدد", "No eligible approved estimates selected"));
      return;
    }
    setBulkBusy(true);
    try {
      let issued = 0;
      for (const c of eligible) if (await convertToInvoice(c)) issued++;
      if (issued) toast.success(text(`تم تحويل ${issued} من ${eligible.length} إلى فواتير`, `Invoiced ${issued} of ${eligible.length}`));
      setSelected(new Set());
    } finally {
      setBulkBusy(false);
    }
  }

  async function bulkPrintEstimates() {
    if (!selectedClaims.length || bulkBusy) return;
    setBulkBusy(true);
    try {
      const terms = await loadRepairEstimateTerms();
      const parts: string[] = [];
      // Bulk printing must never allocate numbers or create records as a side effect.
      for (const claim of selectedClaims) {
        const { number, historical_conflict } = await getClaimEstimateNumberState(claim.id);
        if (!number || historical_conflict) {
          toast.error(text("أنشئ أو راجع رقم التقدير أولًا للمطالبة ", "Create or review the estimate number first for claim ") + claim.claim_number);
          return;
        }
        parts.push(buildRepairEstimateHtml(await readEstimateSource(claim.id, number), { number, language, terms }));
      }
      setPreviewHtml(joinEstimatePages(parts));
      setPreviewFile({ name: "Repair-estimates" });
      setPreviewTitle(text("تقديرات الإصلاح", "Repair estimates"));
      setShowPreview(true);
    } catch {
      toast.error(text("تعذّر تجهيز التقديرات المحددة.", "Could not prepare the selected estimates."));
    } finally { setBulkBusy(false); }
  }


  return (
    <div dir={language === "en" ? "ltr" : "rtl"} className="space-y-4 md:space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div>
          <h1 className="text-xl md:text-2xl font-bold text-foreground">{text("قائمة تقديرات الإصلاح", "Repair estimates")}</h1>
          <p className="text-xs md:text-sm text-muted-foreground">{text("راجع تقديرات الإصلاح وأصدر الفواتير للمطالبات المستوفية للشروط.", "Review repair estimates and invoice eligible claims.")}</p>
        </div>
        <div className="flex flex-col md:flex-row gap-2 w-full md:w-auto">
          <Button onClick={() => navigate("/insurance/independent-estimates?new=1")} className="gap-2 w-full md:w-auto">
            <Plus size={16} /> {text("تقدير يدوي جديد", "New independent estimate")}
          </Button>
          <Button variant="outline" onClick={exportCsv} className="gap-2 w-full md:w-auto">
            <FileSpreadsheet size={16} /> {text("تصدير CSV", "Export CSV")}
          </Button>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-4">
        <StatCard title={text("إجمالي التقديرات", "Estimated total")} value={`${totalEstimated.toLocaleString()} ${text("ر.ع", "OMR")}`} icon={FileText} variant="info" />
        <StatCard title={text("المعتمد", "Approved total")} value={`${totalApproved.toLocaleString()} ${text("ر.ع", "OMR")}`} icon={CheckCircle2} variant="success" />
        <StatCard title={text("عدد التقديرات", "Estimates")} value={filtered.length} icon={Filter} variant="gold" />
        <StatCard title={text("محوّلة لفواتير", "Invoiced")} value={`${convertedCount} / ${filtered.length}`} icon={Receipt} variant="warning" />
      </div>

      {/* Bulk Action Bar */}
      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl border border-primary/30 bg-primary/5 shadow-sm">
          <div className="flex items-center gap-2 text-sm font-medium">
            <CheckSquare size={16} className="text-primary" />
            <span>{selected.size} {text("تقدير محدد", "selected")}</span>
          </div>
          <div className="flex-1" />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline" disabled={bulkBusy}>{text("تغيير الحالة", "Change status")}</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {Object.entries(STATUS_LABEL).map(([k, v]) => (
                <DropdownMenuItem key={k} onClick={() => bulkChangeStatus(k as any)}>{v}</DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button size="sm" variant="outline" onClick={bulkConvertToInvoice} disabled={bulkBusy} className="gap-1">
            <ArrowLeftRight size={14} /> {text("تحويل لفواتير", "Create invoices")}
          </Button>
          <Button size="sm" variant="outline" onClick={bulkPrintEstimates} disabled={bulkBusy} className="gap-1">
            <Printer size={14} /> {text("طباعة جماعية", "Print selected")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())} className="gap-1">
            <X size={14} /> {text("إلغاء", "Cancel")}
          </Button>
        </div>
      )}

      {/* Filters — responsive (تتدفق على الجوال) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2">
        <div className="relative sm:col-span-2 md:col-span-1">
          <Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input placeholder={text("بحث: رقم/شركة/لوحة/عميل...", "Search by claim, company, plate or customer")} value={search} onChange={(e) => setSearch(e.target.value)} className="pr-9" />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger><SelectValue placeholder={text("الحالة", "Status")} /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{text("كل الحالات", "All statuses")}</SelectItem>
            {Object.entries(STATUS_LABEL).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={typeFilter} onValueChange={setTypeFilter}>
          <SelectTrigger><SelectValue placeholder={text("نوع التقدير", "Estimate type")} /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{text("كل الأنواع", "All types")}</SelectItem>
            <SelectItem value="auto">{estimateLabel("auto")}</SelectItem>
            <SelectItem value="lump_sum">{text("إجمالي (Lump Sum)", "Lump sum")}</SelectItem>
            <SelectItem value="upl">{text("بنود (UPL)", "UPL items")}</SelectItem>
          </SelectContent>
        </Select>
        <Select value={convertedFilter} onValueChange={setConvertedFilter}>
          <SelectTrigger><SelectValue placeholder={text("حالة التحويل", "Invoice status")} /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{text("الكل", "All")}</SelectItem>
            <SelectItem value="converted">{text("محوّلة لفاتورة", "Invoiced")}</SelectItem>
            <SelectItem value="not_converted">{text("لم تُحوَّل بعد", "Not invoiced")}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* List — جدول للكمبيوتر، بطاقات للجوال */}
      {isLoading ? (
        <Card className="p-8 text-center text-muted-foreground">{text("جاري التحميل...", "Loading…")}</Card>
      ) : !filtered.length ? (
        <Card className="p-8 text-center text-muted-foreground">{text("لا توجد تقديرات مطابقة", "No matching estimates")}</Card>
      ) : (
        <>
          {/* Mobile cards */}
          <div className="md:hidden space-y-2">
            {filtered.map((c) => {
              const t = normalizeClaimEstimationType(c.estimation_type);
              const inv = invoiceByClaim.get(c.id);
              return (
                <Card key={c.id} className="p-3 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      <Checkbox
                        checked={selected.has(c.id)}
                        onCheckedChange={() => toggleOne(c.id)}
                        className="mt-1"
                      />
                      <div className="min-w-0 flex-1">
                      <div className="font-mono text-xs text-primary truncate">{c.claim_number}</div>
                      <div className="text-sm font-semibold truncate">{c.insurance_company}</div>
                      <div className="text-xs text-muted-foreground truncate">
                        {(c.vehicle?.brand || (c as any).vehicle_make) || "—"} {(c.vehicle?.model || (c as any).vehicle_model) || ""}
                        {" • "}
                        <span className="font-mono">{repairEstimatePlate(c) || "—"}</span>
                      </div>
                      </div>
                    </div>
                    <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium whitespace-nowrap ${STATUS_COLORS[c.status] || ""}`}>
                      {STATUS_LABEL[c.status] || c.status}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">
                      {estimateLabel(t)} • {formatDateLatin(estimateDate(c))}
                    </span>
                    <span className="font-bold" dir="ltr">
                      {repairEstimateTotal(c).toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 })} OMR
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 pt-1 border-t border-border">
                    <Button size="sm" variant="ghost" className="flex-1 h-8 text-xs" disabled={preparing} onClick={() => handlePreviewEstimate(c)}>
                      <Eye size={14} className="ml-1" /> {text("معاينة", "Preview")}
                    </Button>
                    {inv ? (
                      <Button size="sm" variant="outline" className="flex-1 h-8 text-xs gap-1" onClick={() => handlePreviewInvoice(inv)}>
                        <Receipt size={14} /> {text("فاتورة #", "Invoice #")}{inv.invoice_number.split("-").pop()}
                      </Button>
                    ) : (
                      <Button
                        size="sm" className="flex-1 h-8 text-xs gap-1"
                        onClick={() => convertToInvoice(c)}
                        disabled={busyClaimId === c.id || (c.status !== "approved" && c.status !== "paid")}
                      >
                        <ArrowLeftRight size={14} />
                        {busyClaimId === c.id ? "..." : text("تحويل لفاتورة", "Invoice")}
                      </Button>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>

          {/* Desktop table */}
          <div className="hidden md:block bg-card border border-border rounded-xl shadow-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-secondary/30">
                    <th className="py-3 px-3 w-10">
                      <Checkbox checked={allSelected} onCheckedChange={toggleAll} />
                    </th>
                    <th className="text-start py-3 px-4 text-muted-foreground font-medium text-xs">{text("رقم المطالبة", "Claim number")}</th>
                    <th className="text-start py-3 px-4 text-muted-foreground font-medium text-xs">{text("التاريخ", "Date")}</th>
                    <th className="text-start py-3 px-4 text-muted-foreground font-medium text-xs">{text("الشركة", "Company")}</th>
                    <th className="text-start py-3 px-4 text-muted-foreground font-medium text-xs">{text("المركبة", "Vehicle")}</th>
                    <th className="text-start py-3 px-4 text-muted-foreground font-medium text-xs">{text("النوع", "Type")}</th>
                    <th className="text-start py-3 px-4 text-muted-foreground font-medium text-xs">{text("المبلغ", "Estimate")}</th>
                    <th className="text-start py-3 px-4 text-muted-foreground font-medium text-xs">{text("الحالة", "Status")}</th>
                    <th className="text-start py-3 px-4 text-muted-foreground font-medium text-xs">{text("الفاتورة", "Invoice")}</th>
                    <th className="text-start py-3 px-4 text-muted-foreground font-medium text-xs">{text("إجراءات", "Actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((c) => {
                    const t = normalizeClaimEstimationType(c.estimation_type);
                    const inv = invoiceByClaim.get(c.id);
                    const amount = repairEstimateTotal(c);
                    return (
                      <tr key={c.id} className={`border-b border-border/50 hover:bg-secondary/20 ${selected.has(c.id) ? "bg-primary/5" : ""}`}>
                        <td className="py-3 px-3">
                          <Checkbox checked={selected.has(c.id)} onCheckedChange={() => toggleOne(c.id)} />
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-primary">{c.claim_number}</td>
                        <td className="py-3 px-4 text-muted-foreground" dir="ltr">{formatDateLatin(estimateDate(c))}</td>
                        <td className="py-3 px-4 text-foreground">{c.insurance_company}</td>
                        <td className="py-3 px-4 text-muted-foreground">
                          {`${c.vehicle?.brand || (c as any).vehicle_make || ""} ${c.vehicle?.model || (c as any).vehicle_model || ""}`.trim() || "—"}
                          <span className="text-[10px] block font-mono">{repairEstimatePlate(c)}</span>
                        </td>
                        <td className="py-3 px-4">
                          <span className={`text-[10px] px-2 py-0.5 rounded font-medium ${t === "upl" ? "bg-info/15 text-info" : "bg-muted text-muted-foreground"}`}>
                            {estimateLabel(t)}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-foreground font-medium" dir="ltr">
                          {amount.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 })} OMR
                        </td>
                        <td className="py-3 px-4">
                          <span className={`text-[10px] px-2 py-1 rounded-full font-medium ${STATUS_COLORS[c.status] || ""}`}>
                            {STATUS_LABEL[c.status] || c.status}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          {inv ? (
                            <button
                              className="text-xs font-mono text-success hover:underline"
                              onClick={() => handlePreviewInvoice(inv)}
                              title={text("معاينة الفاتورة", "Preview invoice")}
                            >
                              {inv.invoice_number}
                            </button>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-1">
                            <Button variant="ghost" size="icon" className="h-7 w-7" disabled={preparing} onClick={() => handlePreviewEstimate(c)} title={text("معاينة التقدير", "Preview estimate")}>
                              <Eye size={14} />
                            </Button>
                            {!inv && (
                              <Button
                                variant="default" size="sm" className="h-7 text-xs gap-1"
                                onClick={() => convertToInvoice(c)}
                                disabled={busyClaimId === c.id || (c.status !== "approved" && c.status !== "paid")}
                                title={c.status !== "approved" ? text("اعتمد المطالبة أولاً", "Approve the claim first") : text("تحويل إلى فاتورة ضريبية", "Convert to tax invoice")}
                              >
                                <ArrowLeftRight size={12} />
                                {busyClaimId === c.id ? "..." : text("تحويل لفاتورة", "Invoice")}
                              </Button>
                            )}
                            <Button
                              variant="ghost" size="icon" className="h-7 w-7"
                              onClick={() => navigate(`/insurance/${c.id}`)}
                              title={text("فتح المطالبة", "Open claim")}
                            >
                              <FileText size={14} />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      <PdfPreviewDialog
        open={showPreview}
        onOpenChange={setShowPreview}
        htmlContent={previewHtml}
        title={previewTitle}
        fileName={previewFile?.name} preparedBlob={previewFile?.blob}
        allowShare={!previewFile || !!previewFile.claimId}
        prepareSharedPdf={previewFile?.claimId && previewFile.number
          ? () => shareEstimatePreview(previewFile.claimId!, previewFile.number!, previewHtml, language)
          : undefined}
      />

      <EditInsuranceInvoiceDialog
        invoice={editInvoice}
        open={!!editInvoice}
        onOpenChange={(o) => !o && setEditInvoice(null)}
      />
    </div>
  );
}
