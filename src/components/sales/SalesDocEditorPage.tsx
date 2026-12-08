import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Plus, Trash2, Save, ArrowLeft, FileSearch, Car, ClipboardList, X,
  AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label as ShadLabel } from "@/components/ui/label";
import { toast } from "sonner";
import { getTemplateSettings } from "@/lib/pdfGenerator";
import { useAuth } from "@/contexts/AuthContext";
import { useInvoiceNumberCorrectionWindow } from "@/hooks/useInvoiceNumberCorrectionWindow";
import { invoiceNumberCorrectionError, isInvoiceNumberCorrectionOpen } from "@/lib/invoiceNumberCorrection";
import { fetchNextNonInvoiceNumber } from "@/lib/salesDocumentQueries";
import {
  salesStore,
  makeEmptyDoc,
  calculateTotals,
  cryptoRandom,
  SalesDoc,
  SalesDocType,
  SalesLineItem,
} from "@/lib/salesStore";
import { getWorkOrderById, type WorkOrder } from "@/lib/workOrdersStore";
import type { WorkOrderPartsQuoteSource } from "@/lib/workOrderPartsQuote";
import { getExpensesForWorkOrder } from "@/lib/expensesStore";
import { vehiclesStore } from "@/lib/vehiclesStore";
import { customersStore } from "@/lib/customersStore";
import CustomerAutocomplete from "@/components/customers/CustomerAutocomplete";
import PartAutocomplete from "./PartAutocomplete";
import TemplatePicker from "@/components/print/TemplatePicker";
import WorkOrderPickerDialog from "@/components/workorders/WorkOrderPickerDialog";
import VehiclePickerDialog from "./VehiclePickerDialog";
import ImportItemsFromExcelButton from "./ImportItemsFromExcelButton";
import {
  netUnitPriceForChangedTaxRate,
  netUnitPriceFromVatInclusive,
  vatInclusiveUnitPrice,
} from "@/lib/vatInclusiveSalesPricing";

interface Props {
  type: SalesDocType;
  title: string;
  backRoute: string;
  detailRoute: (id: string) => string;
  workOrderPartsQuote?: WorkOrderPartsQuoteSource;
}

/** خيارات شروط الدفع المعتمدة */
const PAYMENT_TERMS_OPTIONS_AR = [
  "نقداً",
  "تحويل بنكي - حساب الشركة",
  "تحويل بنكي - حساب شخصي",
  "آجل / على الحساب",
];
const PAYMENT_TERMS_OPTIONS_EN: Record<string, string> = {
  "نقداً": "Cash",
  "تحويل بنكي - حساب الشركة": "Bank transfer - Company account",
  "تحويل بنكي - حساب شخصي": "Bank transfer - Personal account",
  "آجل / على الحساب": "On account / Credit",
};

function emptyItem(taxRate?: number): SalesLineItem {
  const settings = getTemplateSettings();
  const defaultRate = settings.taxEnabled === false ? 0 : (settings.vatRate ?? 5);
  return { id: cryptoRandom(), description: "", quantity: 1, unitPrice: 0, discount: 0, tax: taxRate ?? defaultRate };
}

export default function SalesDocEditorPage({ type, title, backRoute, detailRoute, workOrderPartsQuote }: Props) {
  const { id } = useParams();
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { i18n } = useTranslation();
  const isAr = i18n.language === "ar";
  const isRtl = i18n.dir() === "rtl";
  const { profile, hasRole } = useAuth();
  const [numberCorrectionOpen, setNumberCorrectionOpen] = useState(false);
  const [numberCorrectionValue, setNumberCorrectionValue] = useState("");
  const [numberCorrectionReason, setNumberCorrectionReason] = useState("");
  const [correctingNumber, setCorrectingNumber] = useState(false);
  const [suggestedQuoteNumber, setSuggestedQuoteNumber] = useState("");

  const [doc, setDoc] = useState<SalesDoc>(() => {
    if (id) {
      const existing = salesStore.get(id);
      if (existing) {
        // ضمان وجود بند واحد على الأقل
        if (!existing.items || existing.items.length === 0) existing.items = [emptyItem()];
        return existing;
      }
      return makeEmptyDoc(type);
    }
    const base = makeEmptyDoc(type);
    if (type === "quote") base.number = "";
    base.items = [emptyItem()]; // بند ثابت أول
    base.paymentTerms = "نقداً"; // افتراضي
    if (type === "quote" && workOrderPartsQuote) {
      const { parts, ...details } = workOrderPartsQuote;
      return {
        ...base,
        ...details,
        items: parts.map((part) => ({ ...emptyItem(), ...part })),
      };
    }
    const routeState = location.state as { prefillCustomer?: string } | null;
    if (routeState?.prefillCustomer) base.customerName = routeState.prefillCustomer;

    // Pre-fill from a Work Order: ?fromWorkOrder=<id>
    const woId = params.get("fromWorkOrder");
    if (woId) {
      const wo = getWorkOrderById(woId);
      if (wo) return applyWorkOrderToDoc(base, wo);
    }
    return base;
  });
  const correctionWindow = useInvoiceNumberCorrectionWindow(type === "invoice" && doc.invoiceStatus === "issued");
  const canCorrectIssuedNumber = hasRole("admin") && isInvoiceNumberCorrectionOpen(correctionWindow.data);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [vehiclePickerOpen, setVehiclePickerOpen] = useState(false);
  const [savingMode, setSavingMode] = useState<"draft" | "issue" | null>(null);
  const [loadingExisting, setLoadingExisting] = useState(!!id);
  const [loadError, setLoadError] = useState(false);
  const [loadingNewNumber, setLoadingNewNumber] = useState(!id && type !== "invoice");
  const [newNumberError, setNewNumberError] = useState(false);
  const [revisionReason, setRevisionReason] = useState("");

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    void salesStore.refreshOne(id).then((fresh) => {
      if (cancelled) return;
      if (!fresh) { setLoadError(true); return; }
      setDoc({ ...fresh, items: fresh.items?.length ? fresh.items : [emptyItem()] });
      setLoadError(false);
    }).catch(() => {
      if (!cancelled) setLoadError(true);
    }).finally(() => {
      if (!cancelled) setLoadingExisting(false);
    });
    return () => { cancelled = true; };
  }, [id]);

  useEffect(() => {
    if (id || type === "invoice" || !profile?.tenant_id) return;
    let active = true;
    void fetchNextNonInvoiceNumber(profile.tenant_id, type).then((number) => {
      if (!active) return;
      if (type === "quote") setSuggestedQuoteNumber(number);
      setDoc((current) => ({ ...current, number }));
      setLoadingNewNumber(false);
      setNewNumberError(false);
    }).catch(() => {
      if (!active) return;
      setLoadingNewNumber(false);
      // A quote's suggestion is optional; the server assigns the number at save time.
      if (type === "quote") {
        setSuggestedQuoteNumber("");
        setDoc((current) => ({ ...current, number: "" }));
      }
      setNewNumberError(type !== "quote");
    });
    return () => { active = false; };
  }, [id, profile?.tenant_id, type]);

  useEffect(() => {
    const isFinancialDocument = type === "invoice" || type === "credit_note" || type === "return_invoice";
    const lockedInvoice = type === "invoice" && doc.invoiceStatus === "credited";
    if (id && !loadingExisting && isFinancialDocument &&
        (lockedInvoice || (type !== "invoice" && doc.status !== "draft"))) {
      toast.error(isAr
        ? "لا يمكن تعديل فاتورة أُصدر لها إشعار دائن. استخدم مسار تصحيح مستقل."
        : "A credited invoice cannot be edited. Use a separate correction workflow.");
      navigate(detailRoute(doc.id), { replace: true });
    }
  }, [id, type, doc.id, doc.status, doc.invoiceStatus, loadingExisting, isAr, navigate, detailRoute]);

  // ===== Tax toggle (per invoice) =====
  const taxSettings = getTemplateSettings();
  const defaultTaxRate = taxSettings.vatRate ?? 5;
  const taxEnabled = (doc.items || []).some((it) => (it.tax || 0) > 0);
  function toggleTax(on: boolean) {
    setDoc((d) => ({
      ...d,
      items: (d.items || []).map((it) => {
        const nextTax = on ? defaultTaxRate : 0;
        return { ...it, unitPrice: netUnitPriceForChangedTaxRate(it.unitPrice, it.tax, nextTax), tax: nextTax };
      }),
    }));
    toast.success(on ? `تم تفعيل الضريبة (${defaultTaxRate}%)` : "تم إيقاف الضريبة لهذه الفاتورة");
  }

  function applyWorkOrderToDoc(d: SalesDoc, wo: WorkOrder): SalesDoc {
    const items: SalesLineItem[] = [];
    if ((wo.laborCost ?? 0) > 0) {
      items.push({
        id: cryptoRandom(),
        description: `أجرة عمل — ${wo.serviceType || ""}`.trim(),
        quantity: 1,
        unitPrice: netUnitPriceFromVatInclusive(wo.laborCost || 0, 5),
        discount: 0,
        tax: 5,
      });
    }
    let partsAdded = 0;
    (wo.partsNeeded || []).forEach((p) => {
      partsAdded++;
      items.push({
        id: cryptoRandom(),
        description: p.name + (p.notes ? ` — ${p.notes}` : ""),
        quantity: p.quantity || 1,
        unitPrice: 0,
        discount: 0,
        tax: 5,
      });
    });
    // ⬇️ إضافة قطع الغيار من سندات المصروف المرتبطة بأمر العمل (بسعر البيع)
    const expenses = getExpensesForWorkOrder(wo).filter(
      (e) => e.partName && (e.unitSellPrice ?? 0) > 0,
    );
    expenses.forEach((e) => {
      partsAdded++;
      items.push({
        id: `EXP::${e.id}`,
        itemName: e.partNumber || e.partName || "قطعة غيار",
        description: `${e.partName ?? ""}${e.partNumber ? ` (#${e.partNumber})` : ""}`.trim() || "قطعة غيار",
        quantity: e.partQty ?? 1,
        unitPrice: netUnitPriceFromVatInclusive(e.unitSellPrice ?? 0, 5),
        discount: 0,
        tax: 5,
      });
    });
    // ⬇️ إذا لم تُضَف أي قطعة بشكل تفصيلي ولكن أمر العمل فيه تكلفة قطع، أضِفها كبند إجمالي
    if (partsAdded === 0 && (wo.partsCost ?? 0) > 0) {
      items.push({
        id: cryptoRandom(),
        description: "قطع غيار",
        quantity: 1,
        unitPrice: netUnitPriceFromVatInclusive(wo.partsCost || 0, 5),
        discount: 0,
        tax: 5,
      });
    }
    if (items.length === 0) items.push(emptyItem());
    const workOrderCloudId = wo.cloudId || wo.id;
    return {
      ...d,
      customerName: wo.customer || d.customerName,
      fromDocId: `WO-${workOrderCloudId}`,
      notes: [
        `#WO:${wo.id}`,
        wo.description ? `الوصف: ${wo.description}` : "",
        wo.diagnosis ? `التشخيص: ${wo.diagnosis}` : "",
      ].filter(Boolean).join("\n") || d.notes,
      vehicle: {
        plate: wo.plate,
        make: wo.vehicleType,
        model: wo.model,
        year: wo.year,
        vin: wo.vin,
      },
      items,
    };
  }


  function applyWorkOrder(wo: WorkOrder) {
    setDoc((d) => applyWorkOrderToDoc(d, wo));
    toast.success(isAr ? `تم جلب بيانات أمر العمل ${wo.id}` : `Loaded work order ${wo.id}`);
  }

  function applyVehicle(v: any) {
    setDoc((d) => ({
      ...d,
      customerName: v.owner || d.customerName,
      customerId: v.owner && v.owner !== d.customerName ? undefined : d.customerId,
      vehicle: {
        plate: v.plate || "",
        make: (v.type || "").split(" ")[0] || v.type || "",
        model: (v.type || "").split(" ").slice(1).join(" ") || "",
        year: v.year || "",
        vin: v.vin || "",
      },
    }));
    toast.success(isAr ? `تم جلب بيانات السيارة ${v.plate}` : `Loaded vehicle ${v.plate}`);
  }

  function clearVehicle() {
    setDoc((d) => ({ ...d, vehicle: undefined }));
  }

  // إعادة احتساب الإجماليات عند تغير البنود
  useEffect(() => {
    const t = calculateTotals(doc.items);
    setDoc((d) => ({
      ...d,
      ...t,
      balanceDue: Math.max(0, t.total - d.paidTotal),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(doc.items)]);

  function addItem() {
    setDoc((d) => ({ ...d, items: [...d.items, emptyItem()] }));
  }
  function updateItem(idx: number, patch: Partial<SalesLineItem>) {
    setDoc((d) => ({
      ...d,
      items: d.items.map((it, i) => (i === idx ? { ...it, ...patch } : it)),
    }));
  }
  function removeItem(idx: number) {
    // البند الأول ثابت — لا يُحذف
    if (idx === 0) {
      toast.info(isAr ? "البند الأول إجباري — لا يمكن حذفه" : "First item is required");
      return;
    }
    setDoc((d) => ({ ...d, items: d.items.filter((_, i) => i !== idx) }));
  }

  function updateVehicle(patch: Partial<NonNullable<SalesDoc["vehicle"]>>) {
    setDoc((d) => ({ ...d, vehicle: { ...(d.vehicle || {}), ...patch } }));
  }

  function findDuplicateNumber(number: string) {
    const normalized = number.trim().toLowerCase();
    if (!normalized) return undefined;
    return salesStore
      .list({ type, includeDeleted: false })
      .find((d) => (
        d.id !== doc.id
        && !d.isDeleted
        && d.status !== "cancelled"
        && String(d.number || "").trim().toLowerCase() === normalized
      ));
  }

  async function save(mode: "draft" | "issue" = "draft") {
    if (loadingExisting || loadError || loadingNewNumber || newNumberError) return;
    if (type === "invoice" && doc.invoiceStatus === "credited") {
      toast.error(isAr
        ? "لا يمكن تعديل فاتورة أُصدر لها إشعار دائن."
        : "A credited invoice cannot be edited.");
      return;
    }
    const revisingIssued = type === "invoice" && doc.invoiceStatus === "issued";
    if (revisingIssued && revisionReason.trim().length < 4) {
      toast.error(isAr ? "اكتب سبب التعديل (4 أحرف على الأقل)." : "Enter a correction reason (at least 4 characters).");
      return;
    }
    const trimmedNumber = doc.number.trim();
    const allocateQuoteNumber = type === "quote" && !id &&
      (!trimmedNumber || trimmedNumber.toLowerCase() === suggestedQuoteNumber.toLowerCase());
    if (type !== "invoice" && !trimmedNumber && !allocateQuoteNumber) {
      toast.error(type === "quote"
        ? (isAr ? "أدخل رقم عرض السعر" : "Quote number is required")
        : (isAr ? "أدخل رقم الفاتورة" : "Invoice number is required"));
      return;
    }
    // The quote number is checked atomically in the cloud. A cached value may
    // also be a historical duplicate or a proposal already consumed elsewhere.
    const duplicate = type !== "quote" && !revisingIssued && trimmedNumber ? findDuplicateNumber(trimmedNumber) : undefined;
    if (duplicate) {
      toast.error(
        isAr
          ? `رقم الفاتورة مستخدم مسبقًا: ${duplicate.number}`
          : `Invoice number already exists: ${duplicate.number}`
      );
      return;
    }
    const requestedNumber = doc.requestedInvoiceNumber?.trim().toUpperCase() || "";
    if (type === "invoice" && !revisingIssued && requestedNumber) {
      const year = doc.date.slice(0, 4);
      if (!/^INV-\d{2}-\d{6,}$/.test(requestedNumber) ||
          requestedNumber.split("-")[1] !== year.slice(-2)) {
        toast.error(isAr
          ? "اكتب رقمًا مثل INV-26-000024 يطابق سنة تاريخ الفاتورة."
          : "Use a number such as INV-26-000024 matching the invoice date year.");
        return;
      }
    }
    if (!doc.customerName.trim()) {
      toast.error(isAr ? "اكتب اسم العميل" : "Customer name required");
      return;
    }
    const validItems = doc.items.filter((it) => ((it.itemName || "").trim() || it.description.trim()) && (Number(it.quantity) || 0) > 0);
    if (validItems.length === 0) {
      toast.error(
        isAr
          ? "يجب إضافة بند واحد على الأقل (الوصف + الكمية مطلوبان)"
          : "At least one item required (description + qty)"
      );
      return;
    }
    const previousNumber = id ? salesStore.get(doc.id)?.number : undefined;
    const numberChanged = !!previousNumber && previousNumber !== trimmedNumber;
    const prepared: SalesDoc = {
      ...doc,
      number: trimmedNumber,
      documentReference: doc.documentReference?.trim() || undefined,
      requestedInvoiceNumber: requestedNumber || undefined,
      items: validItems,
      activity: numberChanged
        ? [
            ...doc.activity,
            {
              id: cryptoRandom(),
              at: new Date().toISOString(),
              text: type === "quote"
                ? (isAr ? `تعديل رقم عرض السعر إلى ${trimmedNumber}` : `Quote number changed to ${trimmedNumber}`)
                : (isAr ? `تعديل رقم الفاتورة إلى ${trimmedNumber}` : `Invoice number changed to ${trimmedNumber}`),
            },
          ]
        : doc.activity,
    };

    setSavingMode(mode);
    try {
      let saved: SalesDoc;
      if (revisingIssued) {
        saved = await salesStore.reviseIssuedInvoice(prepared, revisionReason);
      } else if (type === "invoice" && prepared.invoiceStatus !== "issued") {
        customersStore.getOrCreateByName(doc.customerName);
        saved = mode === "issue"
          ? await salesStore.issueInvoice(prepared)
          : await salesStore.saveDraft(prepared);
      } else {
        if (!workOrderPartsQuote || !doc.customerId) customersStore.getOrCreateByName(doc.customerName);
        // Wait for Supabase before reporting success; optimistic upsert can
        // otherwise claim a document was saved after its cloud write failed.
        if (type === "quote" && !id) {
          saved = await salesStore.saveDraft(prepared, { allocateQuoteNumber });
        } else {
          saved = await salesStore.saveDraft(prepared);
        }
      }
      toast.success(
        revisingIssued
          ? (isAr ? `حُفظ تعديل الفاتورة ${saved.number} مع سجل التصحيح` : `Invoice ${saved.number} corrected with an audit record`)
          : type === "invoice" && mode === "issue"
          ? saved.invoiceStatus === "issued"
            ? (isAr ? `تم إصدار الفاتورة ${saved.number}` : `Invoice issued: ${saved.number}`)
            : (isAr ? `فاتورة تاريخية محفوظة برقمها الأصلي ${saved.number}` : `Historical invoice retained: ${saved.number}`)
          : type === "invoice" && saved.invoiceStatus !== "issued"
            ? (isAr ? "تم حفظ المسودة" : "Draft saved")
            : type === "quote" && !id
              ? (isAr ? `تم حفظ عرض السعر ${saved.number}` : `Quote saved: ${saved.number}`)
              : (isAr ? "تم حفظ التعديلات" : "Changes saved")
      );
      navigate(detailRoute(saved.id));
    } catch (error: any) {
      const message = String(error?.message || "");
      if (type === "quote" && (message.includes("SALES_QUOTE_NUMBER_EXISTS") || error?.code === "23505")) {
        toast.error(isAr ? "رقم عرض السعر مستخدم مسبقًا. اختر رقمًا آخر." : "This quote number is already in use. Choose another number.");
        return;
      }
      const manualNumberErrors: Record<string, [string, string]> = {
        MANUAL_INVOICE_NUMBER_ALREADY_USED: ["رقم الفاتورة مستخدم مسبقًا في النظام.", "This invoice number has already been used."],
        MANUAL_NUMBER_NOT_AN_EARLIER_GAP: ["هذا الرقم ليس فراغًا سابقًا في التسلسل الحالي.", "This number is not an earlier gap in the current sequence."],
        MANUAL_NUMBER_YEAR_OR_FORMAT_INVALID: ["الرقم لا يطابق سنة الفاتورة أو صيغتها.", "The number does not match the invoice year or format."],
        MANUAL_NUMBER_REQUIRES_UNNUMBERED_DRAFT: ["يمكن اختيار رقم يدوي لفاتورة جديدة غير صادرة فقط.", "A manual number is available only for a new unissued invoice."],
        MANUAL_INVOICE_NUMBER_PERMISSION_DENIED: ["اختيار رقم يدوي متاح للمدير فقط.", "Only a manager can select a manual number."],
        INVOICE_REVISION_ACCOUNTING_POSTED: ["الفاتورة مرتبطة بقيد محاسبي؛ لا يمكن تعديلها مباشرة. يلزم تصحيح محاسبي رسمي.", "This invoice has an accounting entry; use a formal accounting correction."],
        INVOICE_REVISION_PERMISSION_DENIED: ["تعديل الفاتورة الصادرة متاح للمدير فقط.", "Only a manager can correct an issued invoice."],
        INVOICE_REVISION_CUSTOMER_NOT_FOUND: ["العميل المختار غير موجود في المؤسسة الحالية. أعد اختياره.", "The selected customer is not in this tenant. Select a valid customer."],
        INVOICE_REVISION_INVALID_ITEM: ["أحد بنود الفاتورة غير صالح. راجع الوصف والكمية والسعر والضريبة.", "An invoice line is invalid. Check its description, quantity, price and tax."],
        INVOICE_REVISION_BELOW_PAID: ["الإجمالي الجديد أقل من الدفعات المسجلة. راجع الدفعات أولًا.", "The new total is below recorded payments. Review payments first."],
        INVOICE_REVISION_STALE: ["تغيرت الفاتورة أثناء التعديل. أعد فتحها ثم راجع البيانات الجديدة.", "The invoice changed while you edited it. Reopen and review it."],
        INVOICE_REVISION_PERIOD_CLOSED: ["الفترة المحاسبية مغلقة؛ لا يمكن تغيير تاريخ الفاتورة أو بنودها المالية مباشرة.", "This accounting period is closed; the invoice date or financial lines cannot be changed directly."],
        INVOICE_REVISION_NOT_ISSUED_CASH: ["هذه الفاتورة غير مؤهلة للتعديل المباشر؛ قد تكون مؤرشفة أو لها نسخة نهائية معتمدة.", "This invoice cannot be directly corrected; it may be archived or have a final snapshot."],
        INVOICE_REVISION_NUMBER_YEAR_MISMATCH: ["تاريخ التعديل يجب أن يبقى ضمن سنة رقم الفاتورة الرسمي.", "The corrected date must remain in the invoice number's year."],
        INVOICE_REVISION_CURRENCY_IMMUTABLE: ["لا يمكن تغيير عملة الفاتورة بعد إصدارها.", "The invoice currency cannot be changed after issue."],
        INVOICE_REVISION_NO_CHANGES: ["لا توجد تغييرات لحفظها.", "There are no changes to save."],
        ISSUED_CASH_INVOICE_REVISION_REQUIRED: ["يلزم حفظ التعديل من مسار التصحيح المعتمد.", "Use the approved invoice correction flow."],
      };
      const knownError = Object.entries(manualNumberErrors).find(([code]) => message.includes(code));
      const unavailable = type === "invoice" &&
        ((!!requestedNumber && !revisingIssued &&
          (error?.code === "PGRST202" || message.includes("issue_sales_document_invoice_with_number"))) ||
          (revisingIssued && (error?.code === "PGRST202" || message.includes("revise_issued_cash_invoice"))));
      toast.error(knownError
        ? knownError[1][isAr ? 0 : 1]
        : unavailable
          ? (isAr ? "مسار التعديل غير مفعّل بعد في قاعدة البيانات؛ لم تُحفظ التغييرات." : "The correction flow is not active in the database; changes were not saved.")
          : message || (type === "quote"
            ? (isAr ? "تعذّر حفظ عرض السعر" : "Quote save failed")
            : (isAr ? "تعذر حفظ الفاتورة" : "Invoice save failed")));
    } finally {
      setSavingMode(null);
    }
  }

  const docTypeForTemplate = type === "quote" ? "quote" : "tax_invoice";
  const totals = useMemo(() => calculateTotals(doc.items), [doc.items]);
  const revisingIssued = type === "invoice" && doc.invoiceStatus === "issued";

  const correctNumber = async () => {
    if (!id || correctingNumber || !canCorrectIssuedNumber) return;
    setCorrectingNumber(true);
    try {
      const number = await salesStore.correctIssuedInvoiceNumber(
        id, doc.number, numberCorrectionValue.trim(), numberCorrectionReason.trim(),
      );
      setNumberCorrectionOpen(false);
      toast.success(isAr
        ? `صُحح الرقم إلى ${number} وحُفظ الرقم السابق في التدقيق`
        : `Corrected to ${number}; the previous number remains in the audit trail`);
      navigate(detailRoute(id));
    } catch (error) {
      toast.error(invoiceNumberCorrectionError(error, isAr));
    } finally {
      setCorrectingNumber(false);
    }
  };

  if (loadingExisting || loadError || loadingNewNumber || newNumberError) {
    return <div className="py-12 text-center text-sm text-muted-foreground">
      {loadingExisting
        ? (isAr ? "جارٍ تحميل الفاتورة..." : "Loading invoice...")
        : loadingNewNumber ? (isAr ? "جارٍ التحقق من رقم المستند..." : "Checking document number...")
        : newNumberError ? (isAr ? "تعذر التحقق من رقم المستند؛ لن يُحفظ برقم محتمل التكرار." : "Could not verify the document number; saving is blocked.")
        : (isAr ? "تعذر تحميل الفاتورة من Supabase. ارجع وحاول مرة أخرى." : "Could not load the invoice from Supabase. Go back and retry.")}
    </div>;
  }

  return (
    <div className="space-y-4 max-w-6xl mx-auto" dir={isRtl ? "rtl" : "ltr"}>
      {/* ===== Header bar ===== */}
      <div className="flex items-center justify-between border-b pb-3">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => navigate(backRoute)}>
            <ArrowLeft className={`h-4 w-4 ${isRtl ? "rotate-180" : ""}`} />
          </Button>
          <h1 className="text-xl font-bold">{title} — {doc.number || (isAr ? "مسودة" : "Draft")}</h1>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          {/* Tax toggle */}
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-border bg-card">
            <Switch
              id="tax-toggle"
              checked={taxEnabled}
              onCheckedChange={toggleTax}
              aria-label="تشغيل/إيقاف الضريبة"
            />
            <ShadLabel htmlFor="tax-toggle" className="text-xs cursor-pointer">
              {isAr ? `ضريبة ${defaultTaxRate}%` : `Tax ${defaultTaxRate}%`}
              <span className={`ms-1.5 text-[10px] font-semibold ${taxEnabled ? "text-success" : "text-muted-foreground"}`}>
                {taxEnabled ? (isAr ? "مفعّلة" : "ON") : (isAr ? "موقوفة" : "OFF")}
              </span>
            </ShadLabel>
          </div>
          <TemplatePicker docType={docTypeForTemplate as any} size="sm" />
          {type === "invoice" && !revisingIssued ? (
            <>
              <Button variant="outline" onClick={() => void save("draft")} disabled={savingMode !== null} className="gap-2">
                <Save className="h-4 w-4" /> {isAr ? "حفظ مسودة" : "Save Draft"}
              </Button>
              <Button onClick={() => void save("issue")} disabled={savingMode !== null} className="gap-2">
                <Save className="h-4 w-4" /> {isAr ? "إصدار الفاتورة" : "Issue Invoice"}
              </Button>
            </>
          ) : (
            <Button onClick={() => void save("draft")} disabled={savingMode !== null} className="gap-2">
              <Save className="h-4 w-4" /> {revisingIssued
                ? (isAr ? "حفظ تعديل الفاتورة" : "Save invoice correction")
                : (isAr ? "حفظ" : "Save")}
            </Button>
          )}
        </div>
      </div>

      {revisingIssued && (
        <div className="rounded-lg border border-amber-300 bg-amber-50/70 p-4 text-sm dark:bg-amber-950/20">
          <p className="mb-3">
            {isAr
              ? "يمكن تعديل بيانات ومبالغ فاتورة الكاش الصادرة مع حفظ نسخة تدقيق. رقمها لا يتغير عند حفظ هذه البيانات؛ تصحيح الرقم له إجراء مستقل ومؤقت أدناه. لا يتغير وقت الإصدار الأصلي، ويُمنع تعديل المبالغ عند وجود قيد محاسبي أو إذا أصبح الإجمالي أقل من الدفعات."
              : "You can correct an issued cash invoice with an audit snapshot. Saving these fields does not change its number; number correction has a separate temporary action below. The original issue time stays unchanged. Linked accounting or a total below payments blocks amount edits."}
          </p>
          <Label htmlFor="issued-invoice-revision-reason">{isAr ? "سبب التعديل *" : "Correction reason *"}</Label>
          <Textarea id="issued-invoice-revision-reason" value={revisionReason}
            onChange={(event) => setRevisionReason(event.target.value)} maxLength={500}
            placeholder={isAr ? "اكتب سببًا واضحًا للتعديل" : "Explain why this invoice is being corrected"} />
        </div>
      )}

      {/* ===== Customer & dates ===== */}
      <div className="rounded-lg border bg-card p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
        <div>
          <Label>{type === "quote"
            ? (isAr ? "رقم عرض السعر" : "Quote number")
            : (isAr ? "رقم الفاتورة" : "Invoice number")}{type === "invoice" ? "" : " *"}</Label>
          <Input
            value={type === "invoice" && doc.invoiceStatus !== "issued" ? (doc.requestedInvoiceNumber || "") : doc.number}
            onChange={(e) => type === "invoice"
              ? setDoc((current) => ({ ...current, requestedInvoiceNumber: e.target.value }))
              : setDoc((current) => ({ ...current, number: e.target.value }))}
            readOnly={type === "invoice" && doc.invoiceStatus === "issued"}
            placeholder={type === "invoice" || (type === "quote" && !id)
              ? (isAr ? "اتركه فارغًا للترقيم التلقائي" : "Leave blank for automatic numbering")
              : "00001"}
            className="font-mono"
          />
          {type === "quote" && !id && (
            <p className="mt-1 text-[11px] text-muted-foreground">
              {isAr
                ? "الرقم المقترح يُثبّت عند الحفظ. يمكنك إدخال رقم مختلف أو ترك الحقل فارغًا للترقيم التلقائي."
                : "The suggested number is confirmed on save. Enter a different number or leave it blank for automatic numbering."}
            </p>
          )}
          {revisingIssued && hasRole("admin") && (
            <div className="mt-2 flex flex-wrap gap-2 items-center">
              <Button type="button" size="sm" variant="outline" disabled={!canCorrectIssuedNumber}
                onClick={() => { setNumberCorrectionValue(""); setNumberCorrectionReason(""); setNumberCorrectionOpen(true); }}>
                {isAr ? "تصحيح رقم الفاتورة الصادرة" : "Correct issued invoice number"}
              </Button>
              {!canCorrectIssuedNumber && (
                <Button type="button" size="sm" variant="link" onClick={() => navigate("/settings/numbering")}>
                  {isAr ? "فتح التصحيح من الإعدادات" : "Enable in Settings"}
                </Button>
              )}
            </div>
          )}
          {type === "invoice" && doc.invoiceStatus !== "issued" && (
            <p className="mt-1 text-[11px] text-muted-foreground">
              {isAr
                ? "اختياري: رقم قديم غير مستخدم من نفس السنة وأقل من الرقم التالي. يُفحص ويُحجز عند الإصدار فقط؛ المسودة لا تستهلك رقمًا."
                : "Optional: an unused earlier number from the same year. It is checked and reserved only when issued; drafts do not consume a number."}
            </p>
          )}
        </div>
        {type === "invoice" && (
          <div>
            <Label htmlFor="sales-invoice-reference">
              {isAr ? "مرجع إضافي غير رسمي (اختياري)" : "Additional non-official reference (optional)"}
            </Label>
            <Input
              id="sales-invoice-reference"
              value={doc.documentReference || ""}
              onChange={(event) => setDoc((current) => ({ ...current, documentReference: event.target.value }))}
              maxLength={160}
              dir="ltr"
              placeholder="PO-2026-001"
            />
            <p className="mt-1 text-[11px] text-muted-foreground">
              {isAr
                ? "يظهر كمرجع منفصل في الفاتورة المطبوعة؛ لا يستبدل رقم الفاتورة الرسمي ولا يغيّر تسلسله."
                : "Printed as a separate reference; it does not replace or advance the official invoice number."}
            </p>
          </div>
        )}
        <div>
          <Label>{isAr ? "العميل" : "Customer"} *</Label>
          <CustomerAutocomplete
            value={doc.customerName}
            onChange={(name) => setDoc((current) => ({
              ...current,
              customerName: name,
              customerId: name === current.customerName ? current.customerId : undefined,
            }))}
            onSelect={(c) =>
              setDoc((current) => ({
                ...current,
                customerId: c.id,
                customerName: c.name,
                customerPhone: c.phone || current.customerPhone,
                customerAddress: c.address || current.customerAddress,
                customerTaxNo: (c as any).idNumber || current.customerTaxNo,
              }))
            }
          />
        </div>
        <div>
          <Label>{isAr ? "هاتف العميل" : "Customer phone"}</Label>
          <Input
            dir="ltr"
            value={doc.customerPhone || ""}
            onChange={(event) => setDoc((current) => ({ ...current, customerPhone: event.target.value }))}
          />
        </div>
        <div>
          <Label>{isAr ? "العنوان" : "Address"}</Label>
          <Input
            value={doc.customerAddress || ""}
            onChange={(e) => setDoc({ ...doc, customerAddress: e.target.value })}
          />
        </div>
        <div>
          <Label>{isAr ? "الرقم الضريبي" : "Tax No."}</Label>
          <Input
            value={doc.customerTaxNo || ""}
            onChange={(e) => setDoc({ ...doc, customerTaxNo: e.target.value })}
          />
        </div>
        <div>
          <Label>{isAr ? "التاريخ" : "Date"}</Label>
          <Input
            type="date"
            value={doc.date}
            onChange={(e) => setDoc({ ...doc, date: e.target.value })}
          />
        </div>
        {type === "invoice" && (
          <div>
            <Label>{isAr ? "تاريخ الاستحقاق" : "Due date"}</Label>
            <Input
              type="date"
              value={doc.dueDate || ""}
              onChange={(e) => setDoc({ ...doc, dueDate: e.target.value })}
            />
          </div>
        )}
        <div>
          <Label>{isAr ? "العملة" : "Currency"}</Label>
          <Select value={doc.currency} onValueChange={(v) => setDoc({ ...doc, currency: v })}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="OMR">OMR ر.ع</SelectItem>
              <SelectItem value="USD">USD $</SelectItem>
              <SelectItem value="AED">AED د.إ</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* ===== Payment terms (dropdown) ===== */}
        <div className="md:col-span-3">
          <Label>{isAr ? "شروط الدفع" : "Payment terms"}</Label>
          <Select
            value={doc.paymentTerms || "نقداً"}
            onValueChange={(v) => setDoc({ ...doc, paymentTerms: v })}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PAYMENT_TERMS_OPTIONS_AR.map((opt) => (
                <SelectItem key={opt} value={opt}>
                  {isAr ? opt : PAYMENT_TERMS_OPTIONS_EN[opt]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* ===== Vehicle Information ===== */}
      <div className="rounded-lg border bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Car className="h-4 w-4 text-primary" />
            {isAr ? "بيانات السيارة" : "Vehicle Information"}
          </h3>
          <div className="flex gap-2 flex-wrap">
            {!revisingIssued && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setPickerOpen(true)}
                className="gap-1.5 text-xs"
              >
                <ClipboardList className="h-3.5 w-3.5" />
                {isAr ? "من أمر عمل" : "From Work Order"}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setVehiclePickerOpen(true)}
              className="gap-1.5 text-xs"
            >
              <Car className="h-3.5 w-3.5" />
              {isAr ? "من سيارة عميل" : "From Vehicle"}
            </Button>
            {doc.vehicle && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={clearVehicle}
                className="gap-1 text-xs text-destructive hover:text-destructive"
              >
                <X className="h-3 w-3" />
                {isAr ? "مسح" : "Clear"}
              </Button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <div>
            <Label className="text-[11px] text-muted-foreground">
              {isAr ? "الماركة" : "Make"}
            </Label>
            <Input
              value={doc.vehicle?.make || ""}
              onChange={(e) => updateVehicle({ make: e.target.value })}
              className="h-9"
            />
          </div>
          <div>
            <Label className="text-[11px] text-muted-foreground">
              {isAr ? "الموديل" : "Model"}
            </Label>
            <Input
              value={doc.vehicle?.model || ""}
              onChange={(e) => updateVehicle({ model: e.target.value })}
              className="h-9"
            />
          </div>
          <div>
            <Label className="text-[11px] text-muted-foreground">
              {isAr ? "السنة" : "Year"}
            </Label>
            <Input
              value={doc.vehicle?.year || ""}
              onChange={(e) => updateVehicle({ year: e.target.value })}
              className="h-9"
            />
          </div>
          <div>
            <Label className="text-[11px] text-muted-foreground">
              {isAr ? "اللوحة" : "Plate"}
            </Label>
            <Input
              value={doc.vehicle?.plate || ""}
              onChange={(e) => updateVehicle({ plate: e.target.value })}
              className="h-9 font-mono"
            />
          </div>
          <div>
            <Label className="text-[11px] text-muted-foreground">VIN</Label>
            <Input
              value={doc.vehicle?.vin || ""}
              onChange={(e) => updateVehicle({ vin: e.target.value })}
              className="h-9 font-mono"
            />
          </div>
        </div>
      </div>

      {/* ===== Header extra lines (تظهر تحت الهيدر مباشرة قبل البنود) ===== */}
      <div className="rounded-lg border bg-card p-4 space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <FileSearch className="h-4 w-4 text-primary" />
            {isAr ? "بنود إضافية تحت الهيدر" : "Additional header lines"}
            <span className="text-[10px] text-muted-foreground font-normal">
              {isAr ? "(تظهر فوق جدول الأصناف — مثال: مرجع الطلب، رقم العقد...)" : "(Shown above items)"}
            </span>
          </h3>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="gap-1.5 text-xs"
            onClick={() =>
              setDoc((d) => ({ ...d, headerLines: [...(d.headerLines || []), ""] }))
            }
          >
            <Plus className="h-3 w-3" /> {isAr ? "إضافة سطر" : "Add line"}
          </Button>
        </div>
        {(!doc.headerLines || doc.headerLines.length === 0) ? (
          <p className="text-xs text-muted-foreground text-center py-2">
            {isAr ? "لا توجد بنود إضافية" : "No additional lines"}
          </p>
        ) : (
          <div className="space-y-2">
            {doc.headerLines.map((line, idx) => (
              <div key={idx} className="flex gap-2">
                <Input
                  value={line}
                  onChange={(e) =>
                    setDoc((d) => ({
                      ...d,
                      headerLines: (d.headerLines || []).map((l, i) => (i === idx ? e.target.value : l)),
                    }))
                  }
                  placeholder={isAr ? `سطر ${idx + 1}` : `Line ${idx + 1}`}
                  className="flex-1"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() =>
                    setDoc((d) => ({
                      ...d,
                      headerLines: (d.headerLines || []).filter((_, i) => i !== idx),
                    }))
                  }
                >
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ===== Items ===== */}
      <div className="rounded-lg border bg-card">
        <div className="flex items-center justify-between p-3 border-b">
          <h3 className="font-semibold flex items-center gap-2">
            {isAr ? "البنود" : "Items"}
            <span className="text-[10px] text-destructive font-normal">
              {isAr ? "* البند الأول إجباري" : "* First item required"}
            </span>
          </h3>
          <div className="flex items-center gap-2 flex-wrap">
            <ImportItemsFromExcelButton
              isAr={isAr}
              defaultTax={taxEnabled ? defaultTaxRate : 0}
              onImport={(imported) =>
                setDoc((d) => {
                  const normalizedImported = imported.map((item) => ({
                    ...item,
                    unitPrice: netUnitPriceFromVatInclusive(item.unitPrice, item.tax),
                  }));
                  // إذا البند الأول فارغ تماماً نستبدله، وإلا نضيف بعده
                  const first = d.items[0];
                  const firstEmpty =
                    !first?.itemName?.trim() &&
                    !first?.description?.trim() &&
                    !(first?.quantity > 0) &&
                    !(first?.unitPrice > 0);
                  const rest = firstEmpty ? d.items.slice(1) : d.items;
                  return { ...d, items: [...normalizedImported, ...rest] };
                })
              }
            />
            <Button size="sm" variant="outline" onClick={addItem} className="gap-2">
              <Plus className="h-3 w-3" /> {isAr ? "إضافة بند" : "Add item"}
            </Button>
          </div>
        </div>
        <table className="w-full text-sm table-fixed">
          <thead className="bg-muted/40 text-xs">
            <tr>
              <th className="p-2 text-start w-[22%]">{isAr ? "الصنف / Item" : "Item"}</th>
              <th className="p-2 text-start w-[34%]">{isAr ? "الوصف" : "Description"}</th>
              <th className="p-2 w-[7%]">{isAr ? "الكمية" : "Qty"}</th>
              <th className="p-2 w-[10%]">{isAr ? "السعر شامل الضريبة" : "Price incl. VAT"}</th>
              <th className="p-2 w-[7%]">{isAr ? "خصم %" : "Disc %"}</th>
              <th className="p-2 w-[7%]">{isAr ? "ض %" : "Tax %"}</th>
              <th className="p-2 w-[10%] text-end">{isAr ? "الإجمالي" : "Total"}</th>
              <th className="p-2 w-[3%]"></th>
            </tr>
          </thead>
          <tbody>
            {doc.items.map((it, idx) => {
              const line = it.quantity * it.unitPrice;
              const disc = (line * (it.discount || 0)) / 100;
              const taxable = line - disc;
              const lineTax = (taxable * (it.tax || 0)) / 100;
              // السعر المدخل والإجمالي الظاهر شاملان للضريبة؛ صافي السعر يبقى محفوظًا محاسبيًا.
              const total = taxable + lineTax;
              const isFirst = idx === 0;
              return (
                <tr key={it.id} className={`border-t align-top ${isFirst ? "bg-primary/5" : ""}`}>
                  <td className="p-2">
                    <PartAutocomplete
                      value={it.itemName || ""}
                      partId={(it as any).inventoryId}
                      onChange={(v) => updateItem(idx, { itemName: v })}
                      onSelect={(p) =>
                        updateItem(idx, {
                          itemName: `${p.name}${p.partNumber ? ` (${p.partNumber})` : ""}`,
                          description: it.description || p.name,
                          unitPrice: netUnitPriceFromVatInclusive(p.sellPrice, it.tax),
                          inventoryId: p.id,
                        } as any)
                      }
                      placeholder={isAr ? "ابحث في المخزن أو اكتب اسم الصنف" : "Search inventory or item name"}
                    />
                  </td>
                  <td className="p-2">
                    <Textarea
                      value={it.description}
                      onChange={(e) => updateItem(idx, { description: e.target.value })}
                      placeholder={isAr ? (isFirst ? "وصف البند (إجباري)" : "وصف تفصيلي") : "Detailed description"}
                      rows={2}
                      className="min-h-[40px] resize-y"
                    />
                  </td>
                  <td className="p-2">
                    <Input
                      type="number"
                      value={it.quantity}
                      onChange={(e) => updateItem(idx, { quantity: Number(e.target.value) || 0 })}
                    />
                  </td>
                  <td className="p-2">
                    <Input
                      type="number"
                      step="0.001"
                      value={vatInclusiveUnitPrice(it.unitPrice, it.tax)}
                      onChange={(e) => updateItem(idx, { unitPrice: netUnitPriceFromVatInclusive(Number(e.target.value) || 0, it.tax) })}
                    />
                  </td>
                  <td className="p-2">
                    <Input
                      type="number"
                      value={it.discount}
                      onChange={(e) => updateItem(idx, { discount: Number(e.target.value) || 0 })}
                    />
                  </td>
                  <td className="p-2">
                    <Input
                      type="number"
                      value={it.tax}
                      onChange={(e) => {
                        const nextTax = Number(e.target.value) || 0;
                        updateItem(idx, {
                          unitPrice: netUnitPriceForChangedTaxRate(it.unitPrice, it.tax, nextTax),
                          tax: nextTax,
                        });
                      }}
                    />
                  </td>
                  <td className="p-2 text-end font-mono">{total.toFixed(3)}</td>
                  <td className="p-2">
                    {isFirst ? (
                      <span
                        className="inline-flex items-center justify-center h-8 w-8 text-[10px] text-muted-foreground"
                        title={isAr ? "إجباري" : "Required"}
                      >
                        🔒
                      </span>
                    ) : (
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => removeItem(idx)}
                        aria-label={isAr ? "حذف" : "Remove"}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* ===== Notes + Totals ===== */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="rounded-lg border bg-card p-4">
          <Label>{isAr ? "ملاحظات" : "Notes"}</Label>
          <Textarea
            value={doc.notes || ""}
            onChange={(e) => setDoc({ ...doc, notes: e.target.value })}
            rows={4}
          />
          <Label className="mt-3 block">{isAr ? "الشروط والأحكام" : "Terms"}</Label>
          <Textarea
            value={doc.terms || ""}
            onChange={(e) => setDoc({ ...doc, terms: e.target.value })}
            rows={3}
          />
        </div>
        <div className="rounded-lg border bg-card p-4 space-y-2">
          <Row k={isAr ? "الإجمالي قبل الضريبة" : "Subtotal"} v={totals.subtotal} c={doc.currency} />
          <Row k={isAr ? "الخصم" : "Discount"} v={-totals.discountTotal} c={doc.currency} />
          <Row k={isAr ? "الضريبة" : "Tax"} v={totals.taxTotal} c={doc.currency} />
          <div className="border-t pt-2 mt-2">
            <Row k={isAr ? "الإجمالي" : "Total"} v={totals.total} c={doc.currency} bold />
          </div>
          {(doc.paidTotal || 0) > 0 && (
            <>
              <Row k={isAr ? "المدفوع" : "Paid"} v={doc.paidTotal} c={doc.currency} />
              <Row k={isAr ? "المتبقي" : "Balance"} v={Math.max(0, totals.total - doc.paidTotal)} c={doc.currency} bold />
              {doc.payments && doc.payments.length > 0 && (
                <div className="mt-2 p-2 rounded bg-success/10 border border-success/30 text-xs text-center text-success font-semibold">
                  ✓ {isAr ? "تم الدفع عبر:" : "Paid via:"}{" "}
                  {Array.from(new Set(doc.payments.map((p) => p.method).filter(Boolean))).join(" + ")}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* ===== Pickers ===== */}
      <WorkOrderPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onPick={applyWorkOrder}
        title={isAr ? "اختر أمر العمل لجلب بياناته" : "Pick a work order"}
        description={isAr ? "سيتم جلب العميل والمركبة والأجرة وقطع الغيار" : "Customer, vehicle, labor and parts will be loaded"}
      />
      <VehiclePickerDialog
        open={vehiclePickerOpen}
        onOpenChange={setVehiclePickerOpen}
        onPick={applyVehicle}
        ownerFilter={doc.customerName}
      />
      <Dialog open={numberCorrectionOpen} onOpenChange={(open) => { if (!correctingNumber) setNumberCorrectionOpen(open); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{isAr ? "تصحيح رقم فاتورة كاش صادرة" : "Correct issued cash invoice number"}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {/^\d+$/.test(doc.number)
              ? (isAr
                ? `الرقم الحالي ${doc.number}. الفاتورة التاريخية تحتفظ بنفس تسلسلها؛ غيّر صيغته فقط إلى INV-YY-NNNNNN. احفظ أي تعديلات أخرى أولًا. النسخ الموزعة سابقًا لا تتغير.`
                : `Current number: ${doc.number}. A historical invoice keeps its sequence; change only its format to INV-YY-NNNNNN. Save other edits first. Previously distributed copies will not change.`)
              : isAr
              ? `الرقم الحالي ${doc.number}. اختر رقمًا سابقًا غير مستخدم من سنة الفاتورة. سيُحفظ الرقم وحده؛ احفظ أي تعديلات أخرى قبل المتابعة. النسخ المطبوعة سابقًا لا تتغير.`
              : `Current number: ${doc.number}. Choose an unused earlier number from the invoice year. Only the number is saved; save other edits first. Previously distributed copies will not change.`}
          </p>
          <Label htmlFor="cash-issued-corrected-number">{isAr ? "الرقم الجديد" : "New number"}</Label>
          <Input id="cash-issued-corrected-number" dir="ltr" className="font-mono"
            value={numberCorrectionValue} onChange={(event) => setNumberCorrectionValue(event.target.value)}
            placeholder="INV-26-000073" />
          <Label htmlFor="cash-issued-correction-reason">{isAr ? "سبب التصحيح" : "Correction reason"}</Label>
          <Textarea id="cash-issued-correction-reason" maxLength={500}
            value={numberCorrectionReason} onChange={(event) => setNumberCorrectionReason(event.target.value)} />
          <DialogFooter>
            <Button type="button" variant="outline" disabled={correctingNumber} onClick={() => setNumberCorrectionOpen(false)}>
              {isAr ? "إلغاء" : "Cancel"}
            </Button>
            <Button type="button" disabled={correctingNumber || numberCorrectionReason.trim().length < 4 || !/^INV-\d{2}-\d{6,12}$/.test(numberCorrectionValue.trim().toUpperCase())}
              onClick={() => void correctNumber()}>
              {correctingNumber ? (isAr ? "جارٍ التصحيح..." : "Correcting...") : (isAr ? "تصحيح الرقم" : "Correct number")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Row({
  k, v, c, bold,
}: { k: string; v: number; c: string; bold?: boolean }) {
  return (
    <div className={`flex justify-between ${bold ? "text-base font-bold" : "text-sm"}`}>
      <span>{k}</span>
      <span className="font-mono">
        {v.toFixed(3)} {c === "OMR" ? "ر.ع" : c}
      </span>
    </div>
  );
}
