// نظام المبيعات الموحد — تخزين محلي لكل أنواع المستندات
// (الفواتير، عروض الأسعار، الإشعارات الدائنة، الفواتير المرتجعة، الفواتير الدورية، دفعات العملاء)
import { resolveSeriesByPrefix } from "@/lib/numberingSettings";
import { supabase } from "@/integrations/supabase/client";
import { createUuid, isUuid } from "@/lib/uuid";
import { getCurrentTenantId } from "@/lib/cloud/createCloudStore";
import { isGeneratedColumnWriteError, sanitizeInvoiceGeneratedWritePayload, stripUndefined } from "@/lib/supabasePayload";
import { roundMoney, subtractMoney } from "@/lib/money";
import { correctHistoricalCashInvoiceNumber, correctIssuedInvoiceNumber } from "@/lib/invoiceNumberCorrection";

export type SalesDocType =
  | "invoice"
  | "quote"
  | "credit_note"
  | "return_invoice"
  | "recurring_invoice"
  | "customer_payment";

export type SalesDocStatus =
  | "draft"
  | "sent"
  | "viewed"
  | "paid"
  | "partial"
  | "unpaid"
  | "overdue"
  | "cancelled"
  | "converted";

export interface SalesLineItem {
  id: string;
  itemName?: string;   // اسم/رقم الصنف (اختياري للتوافق مع البيانات السابقة)
  description: string;
  quantity: number;
  unitPrice: number;
  discount: number; // %
  tax: number;      // %
  inventoryId?: string;
}

export interface SalesPayment {
  id: string;
  date: string;
  amount: number;
  method: string;       // نقدي / بنك / شيك / محفظة
  reference?: string;
  note?: string;
}

export interface SalesAttachment {
  id: string;
  name: string;
  dataUrl: string;     // base64 لتخزين محلي
  size: number;
  uploadedAt: string;
}

export interface SalesNote {
  id: string;
  text: string;
  author?: string;
  createdAt: string;
}

export interface SalesAppointment {
  id: string;
  date: string;
  time?: string;
  title: string;
  note?: string;
}

export interface SalesDoc {
  id: string;                       // مفتاح فريد داخلي
  number: string;                   // رقم الفاتورة المعروض (00001 …)
  type: SalesDocType;
  status: SalesDocStatus;
  /** Official database issuance state. Drafts have no official invoice number. */
  invoiceStatus?: "draft" | "issued" | "cancelled" | "credited";
  issuedAt?: string;
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  customerAddress?: string;
  customerTaxNo?: string;
  date: string;                      // ISO
  dueDate?: string;
  currency: string;                  // OMR
  items: SalesLineItem[];
  notes?: string;                    // ملاحظة على المستند
  terms?: string;
  // محسوبات
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  paidTotal: number;
  balanceDue: number;
  // مراكز تكلفة
  costCenter?: string;
  // مرجع/تحويل
  fromDocId?: string;                // مثلا فاتورة محولة من عرض سعر
  fromDocType?: SalesDocType;
  /** مرجع المستند التجاري مثل رقم طلب الشراء أو العقد. */
  documentReference?: string;
  /** Optional unused earlier official number requested for a new cash invoice. */
  requestedInvoiceNumber?: string;
  // مرفقات/ملاحظات/مواعيد
  payments: SalesPayment[];
  attachments: SalesAttachment[];
  noteEntries: SalesNote[];
  appointments: SalesAppointment[];
  // التواريخ
  createdAt: string;
  updatedAt: string;
  // سجل النشاطات
  activity: { id: string; at: string; text: string; }[];
  // تكرار للفواتير الدورية
  recurrence?: { every: number; unit: "day" | "week" | "month" | "year"; nextRun?: string; };
  // معلومات السيارة (اختياري)
  vehicle?: {
    plate?: string;
    make?: string;
    model?: string;
    year?: string;
    vin?: string;
  };
  source?: string; // مصدر الطلب
  salesperson?: string;
  customField?: { label: string; value: string }[];
  /** شروط الدفع المختارة (نقد / تحويل بنكي شخصي / تحويل بنكي للشركة / آجل) */
  paymentTerms?: string;
  /** بنود/أسطر إضافية تظهر تحت الهيدر مباشرة قبل جدول الأصناف (اختياري) */
  headerLines?: string[];
  isDeleted?: boolean;
}

let cache: SalesDoc[] = [];
const subscribers = new Set<() => void>();
let cloudRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let cloudRefreshInFlight: Promise<void> | null = null;
let lastCloudRefreshFailureAt = 0;
let salesSessionGeneration = 0;
let salesSessionUserId: string | null = null;
let salesCacheWriteGeneration = 0;
const CLOUD_REFRESH_FAILURE_COOLDOWN_MS = 15_000;
const SALES_SYNC_PAGE_SIZE = 100;

function read(): SalesDoc[] {
  return cache;
}

function write(next: SalesDoc[]) {
  salesCacheWriteGeneration += 1;
  cache = next;
  subscribers.forEach((cb) => cb());
}

function notify() {
  subscribers.forEach((cb) => cb());
}

export function applyAuthoritativeSalesPayments(
  doc: SalesDoc,
  payments: SalesPayment[],
): SalesDoc {
  if (doc.type !== "invoice") return { ...doc, payments };

  const paidTotal = roundMoney(payments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0));
  const balanceDue = Math.max(0, subtractMoney(doc.total, paidTotal));
  let status = doc.status;

  if (status !== "cancelled") {
    if (Number(doc.total || 0) > 0 && paidTotal >= Number(doc.total || 0) - 0.001) {
      status = "paid";
    } else if (paidTotal > 0.001) {
      status = "partial";
    } else if (status === "paid" || status === "partial") {
      // A cached summary must never keep an invoice marked as paid after its
      // authoritative sales_payments rows have been removed.
      status = doc.invoiceStatus === "issued" ? "unpaid" : "draft";
    }
  }

  return { ...doc, payments, paidTotal, balanceDue, status };
}

function rowToSalesDoc(r: any): SalesDoc {
  const m = (r.metadata || {}) as Partial<SalesDoc>;
  const linkedWorkOrderId = r.work_order_id ? `WO-${r.work_order_id}` : undefined;
  return {
    id: r.id,
    number: r.doc_number,
    type: r.doc_type as SalesDocType,
    status: r.status as SalesDocStatus,
    invoiceStatus: (r.invoice_status || (r.issued_at ? "issued" : "draft")) as SalesDoc["invoiceStatus"],
    issuedAt: r.issued_at || undefined,
    customerId: r.customer_id || undefined,
    customerName: r.customer_name || "",
    customerPhone: r.customer_phone || undefined,
    customerAddress: m.customerAddress,
    customerTaxNo: m.customerTaxNo,
    date: r.date,
    dueDate: r.due_date || undefined,
    currency: m.currency || "OMR",
    items: Array.isArray(r.items) ? r.items : [],
    notes: r.notes || undefined,
    terms: m.terms,
    subtotal: Number(r.subtotal || 0),
    discountTotal: Number(r.discount_total || 0),
    taxTotal: Number(r.tax_total || 0),
    total: Number(r.total || 0),
    paidTotal: roundMoney(r.paid_amount || 0),
    balanceDue: roundMoney(r.balance_due || 0),
    costCenter: m.costCenter,
    // The relational column is authoritative after a cloud save. Metadata can
    // contain an older local work-order reference from pre-cloud invoices.
    fromDocId: linkedWorkOrderId || m.fromDocId || r.converted_invoice_id,
    fromDocType: m.fromDocType,
    documentReference: m.documentReference,
    requestedInvoiceNumber: m.requestedInvoiceNumber,
    // sales_payments is the sole source of truth. Older metadata snapshots are
    // intentionally ignored because they can survive after a real receipt was
    // removed and create an undeletable "ghost" payment in the invoice UI.
    payments: [],
    attachments: Array.isArray(m.attachments) ? m.attachments : [],
    noteEntries: Array.isArray(m.noteEntries) ? m.noteEntries : [],
    appointments: Array.isArray(m.appointments) ? m.appointments : [],
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    activity: Array.isArray(m.activity) ? m.activity : [],
    recurrence: m.recurrence,
    vehicle: {
      plate: r.vehicle_plate || undefined,
      make: r.vehicle_make || undefined,
      model: r.vehicle_model || undefined,
      year: m.vehicle?.year,
      vin: m.vehicle?.vin,
    },
    source: m.source,
    salesperson: m.salesperson,
    customField: m.customField,
    paymentTerms: m.paymentTerms,
    headerLines: m.headerLines,
    isDeleted: r.status === "cancelled" && !!m.isDeleted,
  };
}

async function refreshSalesFromCloud() {
  if (Date.now() - lastCloudRefreshFailureAt < CLOUD_REFRESH_FAILURE_COOLDOWN_MS) return;
  if (cloudRefreshInFlight) return cloudRefreshInFlight;

  const request = (async () => {
    const generation = salesSessionGeneration;
    const writeGeneration = salesCacheWriteGeneration;
    const tenantId = await getCurrentTenantId();
    if (!tenantId || generation !== salesSessionGeneration) return;
    const nextDocs: SalesDoc[] = [];
    try {
      for (let offset = 0; ; offset += SALES_SYNC_PAGE_SIZE) {
        const { data, error } = await (supabase.from("sales_documents") as any)
          .select("*").eq("tenant_id", tenantId)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(offset, offset + SALES_SYNC_PAGE_SIZE - 1);
        if (error) throw error;
        if (generation !== salesSessionGeneration) return;
        const rows: any[] = data || [];
        const ids = rows.map((row) => row.id).filter(Boolean);
        const paymentsByDocument = new Map<string, SalesPayment[]>();
        if (ids.length) {
          for (let paymentOffset = 0; ; paymentOffset += 500) {
            const { data: payments, error: paymentsError } = await (supabase.from("sales_payments") as any)
              .select("id,sales_document_id,date,amount,method,reference,notes")
              .eq("tenant_id", tenantId).in("sales_document_id", ids)
              .order("date", { ascending: false })
              .order("id", { ascending: false })
              .range(paymentOffset, paymentOffset + 499);
            // Do not replace authoritative payment state with an empty array
            // on a failed or truncated read; paid invoices must stay paid.
            if (paymentsError) throw paymentsError;
            if (generation !== salesSessionGeneration) return;
            for (const row of payments || []) {
              const current = paymentsByDocument.get(row.sales_document_id) || [];
              current.push({ id: row.id, date: row.date, amount: Number(row.amount || 0),
                method: row.method || "cash", reference: row.reference || undefined,
                note: row.notes || undefined });
              paymentsByDocument.set(row.sales_document_id, current);
            }
            if ((payments || []).length < 500) break;
          }
        }
        nextDocs.push(...rows.map((row) => {
          const doc = rowToSalesDoc(row);
          return applyAuthoritativeSalesPayments(doc, paymentsByDocument.get(doc.id) || []);
        }));
        if (rows.length < SALES_SYNC_PAGE_SIZE) break;
        // Let user input render between bounded network batches.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      if (generation !== salesSessionGeneration) return;
      if (writeGeneration !== salesCacheWriteGeneration) {
        // A save or targeted refresh completed during this bulk read. Never
        // overwrite it with an older snapshot; schedule a fresh reconciliation.
        scheduleSalesRefresh(500);
        return;
      }
      cache = nextDocs;
      lastCloudRefreshFailureAt = 0;
      notify();
    } catch (error) {
      if (generation === salesSessionGeneration) {
        lastCloudRefreshFailureAt = Date.now();
        console.warn("[salesStore] cloud fetch failed; previous cache retained", error);
      }
    }
  })().finally(() => {
    if (cloudRefreshInFlight === request) cloudRefreshInFlight = null;
  });
  cloudRefreshInFlight = request;
  return request;
}

async function refreshSalesDocumentFromCloud(id: string): Promise<SalesDoc | null> {
  const generation = salesSessionGeneration;
  const tenantId = await getCurrentTenantId();
  if (!tenantId || !isUuid(id) || generation !== salesSessionGeneration) return null;
  const { data: row, error } = await (supabase.from("sales_documents") as any)
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!row || generation !== salesSessionGeneration) return null;

  const { data: paymentRows, error: paymentsError } = await (supabase.from("sales_payments") as any)
    .select("id,date,amount,method,reference,notes")
    .eq("tenant_id", tenantId)
    .eq("sales_document_id", id)
    .order("date", { ascending: false });
  if (paymentsError) throw paymentsError;
  if (generation !== salesSessionGeneration) return null;

  const payments = (paymentRows || []).map((payment: any) => ({
    id: payment.id,
    date: payment.date,
    amount: Number(payment.amount || 0),
    method: payment.method || "cash",
    reference: payment.reference || undefined,
    note: payment.notes || undefined,
  }));
  const doc = applyAuthoritativeSalesPayments(rowToSalesDoc(row), payments);
  const next = read().filter((item) => item.id !== doc.id);
  write([doc, ...next]);
  return doc;
}

async function refreshSalesRangeFromCloud(from: string, to: string): Promise<void> {
  const generation = salesSessionGeneration;
  const tenantId = await getCurrentTenantId();
  if (!tenantId || generation !== salesSessionGeneration) throw new Error("تعذّر تحديد المؤسسة");
  const nextDocs: SalesDoc[] = [];
  for (let offset = 0; ; offset += SALES_SYNC_PAGE_SIZE) {
    const { data, error } = await supabase.from("sales_documents")
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("doc_type", "invoice")
      .gte("date", from)
      .lte("date", to)
      .order("created_at", { ascending: false })
      .range(offset, offset + SALES_SYNC_PAGE_SIZE - 1);
    if (error) throw error;
    if (generation !== salesSessionGeneration) return;
    const rows = data || [];
    const ids = rows.map((row) => row.id);
    const paymentsByDocument = new Map<string, SalesPayment[]>();
    if (ids.length) {
      for (let paymentOffset = 0; ; paymentOffset += 500) {
        const { data: payments, error: paymentError } = await supabase.from("sales_payments")
          .select("id,sales_document_id,date,amount,method,reference,notes")
          .eq("tenant_id", tenantId)
          .in("sales_document_id", ids)
          .order("date", { ascending: false })
          .range(paymentOffset, paymentOffset + 499);
        if (paymentError) throw paymentError;
        if (generation !== salesSessionGeneration) return;
        for (const payment of payments || []) {
          const current = paymentsByDocument.get(payment.sales_document_id) || [];
          current.push({ id: payment.id, date: payment.date, amount: Number(payment.amount || 0),
            method: payment.method || "cash", reference: payment.reference || undefined,
            note: payment.notes || undefined });
          paymentsByDocument.set(payment.sales_document_id, current);
        }
        if ((payments || []).length < 500) break;
      }
    }
    nextDocs.push(...rows.map((row) => {
      const doc = rowToSalesDoc(row);
      return applyAuthoritativeSalesPayments(doc, paymentsByDocument.get(doc.id) || []);
    }));
    if (rows.length < SALES_SYNC_PAGE_SIZE) break;
  }
  if (generation !== salesSessionGeneration) return;
  const fetchedIds = new Set(nextDocs.map((doc) => doc.id));
  write([...nextDocs, ...read().filter((doc) => !fetchedIds.has(doc.id))]);
}

function scheduleSalesRefresh(delay = 250) {
  if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
  if (Date.now() - lastCloudRefreshFailureAt < CLOUD_REFRESH_FAILURE_COOLDOWN_MS) return;
  if (cloudRefreshTimer) clearTimeout(cloudRefreshTimer);
  cloudRefreshTimer = setTimeout(() => {
    cloudRefreshTimer = null;
    void refreshSalesFromCloud();
  }, delay);
}

async function upsertSalesCloud(doc: SalesDoc, expectedTenantId?: string) {
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("تعذّر تحديد المؤسسة؛ لم تُحفظ الفاتورة في السحابة");
  if (expectedTenantId && tenantId !== expectedTenantId) throw new Error("SALES_DOCUMENT_TENANT_CHANGED");
  const fromDocId = doc.fromDocId || "";
  const workOrderCandidate = fromDocId.startsWith("WO-") ? fromDocId.slice(3) : "";
  const linkedWorkOrderId = isUuid(workOrderCandidate) ? workOrderCandidate : null;
  const convertedInvoiceId = fromDocId && isUuid(fromDocId) ? fromDocId : null;
  // Older/restricted webviews used to create compact local ids. Upgrade those
  // drafts before they reach PostgreSQL UUID columns.
  const cloudDocumentId = isUuid(doc.id) ? doc.id : createUuid();
  const isIssuedSalesInvoice = doc.type === "invoice" && doc.invoiceStatus === "issued";
  const payload = stripUndefined({
    id: cloudDocumentId,
    tenant_id: tenantId,
    doc_number: doc.number,
    doc_type: doc.type,
    // Collection status for an issued invoice is maintained from
    // sales_payments in PostgreSQL. Omitting it here prevents an ordinary
    // invoice edit from restoring an old paid/partial value.
    status: doc.isDeleted ? "cancelled" : (isIssuedSalesInvoice ? undefined : doc.status),
    invoice_status: doc.isDeleted ? "cancelled" : (doc.invoiceStatus || "draft"),
    issued_at: doc.issuedAt || null,
    customer_id: doc.customerId && isUuid(doc.customerId) ? doc.customerId : null,
    customer_name: doc.customerName || null,
    customer_phone: doc.customerPhone || null,
    date: doc.date,
    due_date: doc.dueDate || null,
    items: doc.items,
    notes: doc.notes || null,
    subtotal: doc.subtotal,
    discount_total: doc.discountTotal,
    tax_total: doc.taxTotal,
    total: doc.total,
    paid_amount: doc.type === "invoice" ? undefined : doc.paidTotal,
    balance_due: doc.type === "invoice" ? undefined : doc.balanceDue,
    converted_invoice_id: convertedInvoiceId,
    work_order_id: linkedWorkOrderId,
    vehicle_plate: doc.vehicle?.plate || null,
    vehicle_make: doc.vehicle?.make || null,
    vehicle_model: doc.vehicle?.model || null,
    metadata: {
      customerAddress: doc.customerAddress,
      customerTaxNo: doc.customerTaxNo,
      currency: doc.currency,
      terms: doc.terms,
      costCenter: doc.costCenter,
      fromDocId: doc.fromDocId,
      fromDocType: doc.fromDocType,
      documentReference: doc.documentReference,
      requestedInvoiceNumber: doc.requestedInvoiceNumber,
      attachments: doc.attachments,
      noteEntries: doc.noteEntries,
      appointments: doc.appointments,
      activity: doc.activity,
      recurrence: doc.recurrence,
      vehicle: doc.vehicle,
      source: doc.source,
      salesperson: doc.salesperson,
      customField: doc.customField,
      paymentTerms: doc.paymentTerms,
      headerLines: doc.headerLines,
      isDeleted: doc.isDeleted,
    },
    deleted_at: doc.isDeleted ? (doc.updatedAt || new Date().toISOString()) : null,
  });
  let { data, error } = await (supabase.from("sales_documents") as any)
    .upsert(payload)
    .select("*")
    .single();
  if (error && isGeneratedColumnWriteError(error)) {
    ({ data, error } = await (supabase.from("sales_documents") as any)
      .upsert(sanitizeInvoiceGeneratedWritePayload(payload))
      .select("*")
      .single());
  }
  if (error) {
    console.warn("[salesStore] cloud upsert failed", error);
    throw error;
  }
  if (!data) throw new Error("لم تؤكد قاعدة البيانات حفظ الفاتورة");
  if (isIssuedSalesInvoice) {
    const refreshed = await refreshSalesDocumentFromCloud(data.id);
    if (!refreshed) throw new Error("تعذّر تأكيد الفاتورة بعد حفظها؛ افحص القائمة قبل إعادة المحاولة");
    return refreshed;
  }
  return rowToSalesDoc(data);
}

function normalizePaymentMethodForCloud(method: string) {
  const m = String(method || "").toLowerCase();
  if (m.includes("cash") || m.includes("نقد")) return "cash";
  if (m.includes("cheque") || m.includes("check") || m.includes("شيك")) return "cheque";
  if (m.includes("card") || m.includes("بطاقة")) return "card";
  if (m.includes("offset") || m.includes("مقاصة")) return "offset";
  return "bank_transfer";
}

async function insertSalesPaymentCloud(doc: SalesDoc, payment: Omit<SalesPayment, "id">): Promise<SalesPayment> {
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("تعذّر تحديد المؤسسة");
  if (!isUuid(doc.id)) throw new Error("لا يمكن تسجيل دفعة لفاتورة غير محفوظة في السحابة");

  const paymentId = createUuid();
  const { data, error } = await (supabase.rpc as any)("create_sales_payment_atomic", {
    p_payment_id: paymentId,
    p_document_id: doc.id,
    p_amount: roundMoney(payment.amount),
    p_date: payment.date || new Date().toISOString().slice(0, 10),
    p_method: normalizePaymentMethodForCloud(payment.method),
    p_reference: payment.reference || null,
    p_notes: payment.note || null,
  });
  if (error) {
    const message = String(error.message || "");
    if (message.includes("INVOICE_ALREADY_FULLY_PAID")) {
      throw new Error("الفاتورة مدفوعة بالكامل ولا يمكن تسجيل دفعة إضافية");
    }
    if (message.includes("PAYMENT_EXCEEDS_REMAINING")) {
      throw new Error("المبلغ يتجاوز الرصيد المتبقي للفاتورة");
    }
    throw error;
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.id) throw new Error("لم تؤكد قاعدة البيانات تسجيل الدفعة");
  return {
    id: row.id,
    date: row.date,
    amount: roundMoney(row.amount || 0),
    method: row.method || payment.method,
    reference: row.reference || undefined,
    note: row.notes || undefined,
  };
}

async function deleteSalesPaymentCloud(docId: string, paymentId: string): Promise<SalesDoc> {
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("تعذّر تحديد المؤسسة");
  if (!isUuid(docId)) {
    throw new Error("لا يمكن حذف دفعة غير محفوظة في السحابة");
  }

  // Atomic database path: deletes a real payment, or reconciles an old
  // metadata-only payment that has no receipt row. The RPC also reverses any
  // posted payment journal and recalculates the invoice from sales_payments.
  const { error: rpcError } = await (supabase.rpc as any)("delete_sales_payment_or_reconcile", {
    p_document_id: docId,
    p_payment_reference: paymentId,
  });
  if (!rpcError) {
    const refreshed = await refreshSalesDocumentFromCloud(docId);
    if (!refreshed) throw new Error("تم حذف الدفعة ولكن تعذّر تحديث الفاتورة");
    return refreshed;
  }

  // Compatibility while the database migration is rolling out. This path is
  // valid only for a real UUID payment row; metadata-only payments require the
  // atomic RPC so they cannot be reported as successfully deleted by mistake.
  const rpcMissing = rpcError.code === "PGRST202" || rpcError.code === "42883"
    || String(rpcError.message || "").includes("delete_sales_payment_or_reconcile");
  if (!rpcMissing) throw rpcError;
  if (!isUuid(paymentId)) {
    throw new Error("هذه دفعة قديمة غير مرتبطة بسند قبض فعلي وتحتاج مزامنة قاعدة البيانات");
  }

  const { data, error } = await (supabase.from("sales_payments") as any)
    .delete()
    .eq("tenant_id", tenantId)
    .eq("sales_document_id", docId)
    .eq("id", paymentId)
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (!data?.id) {
    throw new Error("هذه الدفعة غير موجودة في سندات القبض وتحتاج مزامنة قاعدة البيانات");
  }

  // The database trigger recalculates paid_amount, balance_due and invoice status.
  // Reload the authoritative document only after the cloud deletion succeeds.
  const refreshed = await refreshSalesDocumentFromCloud(docId);
  if (!refreshed) throw new Error("تم حذف الدفعة ولكن تعذّر تحديث الفاتورة");
  return refreshed;
}

async function updateSalesDocumentReferenceCloud(doc: SalesDoc, reference: string): Promise<SalesDoc> {
  const tenantId = await getCurrentTenantId();
  if (!tenantId) throw new Error("تعذّر تحديد المؤسسة");
  if (!isUuid(doc.id)) throw new Error("لا يمكن تعديل مرجع فاتورة غير محفوظة في السحابة");

  const { data: current, error: readError } = await (supabase.from("sales_documents") as any)
    .select("metadata")
    .eq("tenant_id", tenantId)
    .eq("id", doc.id)
    .maybeSingle();
  if (readError) throw readError;
  if (!current) throw new Error("الفاتورة غير موجودة في Supabase");

  const currentMetadata = (current.metadata || {}) as Record<string, any>;
  const currentActivity = Array.isArray(currentMetadata.activity) ? currentMetadata.activity : doc.activity;
  const cleanReference = reference.trim();
  const nextActivity = [
    ...currentActivity,
    {
      id: cryptoRandom(),
      at: new Date().toISOString(),
      text: cleanReference ? `تحديث مرجع الفاتورة: ${cleanReference}` : "حذف مرجع الفاتورة",
    },
  ];
  const nextMetadata = {
    ...currentMetadata,
    documentReference: cleanReference || null,
    activity: nextActivity,
  };

  const { data: updated, error: updateError } = await (supabase.from("sales_documents") as any)
    .update({ metadata: nextMetadata })
    .eq("tenant_id", tenantId)
    .eq("id", doc.id)
    .select("id,metadata,updated_at")
    .maybeSingle();
  if (updateError) throw updateError;
  if (!updated?.id) throw new Error("لم يتم تأكيد حفظ مرجع الفاتورة");

  const nextDoc: SalesDoc = {
    ...doc,
    documentReference: cleanReference || undefined,
    activity: nextActivity,
    updatedAt: updated.updated_at || new Date().toISOString(),
  };
  write(read().map((item) => item.id === doc.id ? nextDoc : item));
  return nextDoc;
}

export const salesStore = {
  subscribe(cb: () => void) {
    subscribers.add(cb);
    return () => subscribers.delete(cb);
  },
  async refresh() {
    await refreshSalesFromCloud();
    if (Date.now() - lastCloudRefreshFailureAt < CLOUD_REFRESH_FAILURE_COOLDOWN_MS) {
      throw new Error("تعذر تحميل سجل المبيعات من قاعدة البيانات");
    }
  },
  async refreshRange(from: string, to: string) {
    await refreshSalesRangeFromCloud(from, to);
  },
  async refreshOne(id: string) {
    return refreshSalesDocumentFromCloud(id);
  },
  async refreshCustomerInvoices(customerName: string): Promise<void> {
    const name = customerName.trim();
    if (!name) return;
    const generation = salesSessionGeneration;
    const tenantId = await getCurrentTenantId();
    if (!tenantId || generation !== salesSessionGeneration) return;
    for (let offset = 0; ; offset += 100) {
      const { data, error } = await supabase.from("sales_documents")
        .select("id")
        .eq("tenant_id", tenantId)
        .eq("doc_type", "invoice")
        .eq("customer_name", name)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .range(offset, offset + 99);
      if (error) throw error;
      if (generation !== salesSessionGeneration) return;
      const rows = data || [];
      for (let index = 0; index < rows.length; index += 5) {
        await Promise.all(rows.slice(index, index + 5).map((row) => refreshSalesDocumentFromCloud(row.id)));
        if (generation !== salesSessionGeneration) return;
      }
      if (rows.length < 100) return;
    }
  },
  async setDocumentReference(id: string, reference: string) {
    const doc = salesStore.get(id);
    if (!doc) throw new Error("الفاتورة غير موجودة");
    return updateSalesDocumentReferenceCloud(doc, reference);
  },
  async saveDraft(doc: SalesDoc, options?: { allocateQuoteNumber?: boolean }): Promise<SalesDoc> {
    const allocateQuoteNumber = doc.type === "quote" && options?.allocateQuoteNumber;
    const quoteTenantId = allocateQuoteNumber ? await getCurrentTenantId() : undefined;
    if (allocateQuoteNumber) {
      if (!quoteTenantId) throw new Error("SALES_QUOTE_TENANT_REQUIRED");
      // The blank number is the allocator's input. Verify that it is available
      // before writing, including when a frontend and database are out of sync.
      const { data, error } = await supabase.rpc("peek_next_sales_quote_number" as any);
      if (error) throw error;
      if (typeof data !== "string" || !data.trim()) throw new Error("QUOTE_NUMBER_NOT_CONFIRMED");
    }
    if (doc.type === "invoice" && isUuid(doc.id)) {
      const tenantId = await getCurrentTenantId();
      if (!tenantId) throw new Error("تعذّر تحديد المؤسسة");
      const { data: existing, error } = await (supabase.from("sales_documents") as any)
        .select("invoice_status,issued_at,doc_number")
        .eq("tenant_id", tenantId)
        .eq("id", doc.id)
        .maybeSingle();
      if (error) throw error;
      if (existing && (existing.invoice_status === "issued" || existing.invoice_status === "credited"
        || existing.issued_at || /^INV-(?:\d{2}|\d{4})-\d{6,}$/.test(String(existing.doc_number || "")))) {
        throw new Error("الفاتورة الصادرة لا يمكن تعديلها كمسودة؛ استخدم مسار التصحيح الرسمي");
      }
    }
    const invoiceDraft: SalesDoc = doc.type === "invoice" && doc.invoiceStatus !== "issued"
      ? { ...doc, number: "", status: "draft", invoiceStatus: "draft", issuedAt: undefined }
      : doc;
    const draft = allocateQuoteNumber ? { ...doc, number: "" } : invoiceDraft;
    const saved = await upsertSalesCloud(draft, quoteTenantId || undefined);
    if (doc.type === "quote" && !saved.number?.trim()) throw new Error("QUOTE_NUMBER_NOT_CONFIRMED");
    write([saved, ...read().filter((item) => item.id !== saved.id && item.id !== draft.id)]);
    return saved;
  },
  async correctIssuedInvoiceNumber(id: string, expectedOldNumber: string, newNumber: string, reason: string): Promise<string> {
    const historical = /^\d{1,12}$/.test(expectedOldNumber);
    if (!isUuid(id) || (!historical && !/^INV-\d{2}-\d{6,}$/.test(expectedOldNumber))) {
      throw new Error("INVOICE_NUMBER_CORRECTION_INPUT_REQUIRED");
    }
    const number = historical
      ? await correctHistoricalCashInvoiceNumber({ id, expectedOldNumber, newNumber, reason })
      : (await correctIssuedInvoiceNumber({
          sourceTable: "sales_documents", id, expectedOldNumber, newNumber, reason,
        })).invoice_number;
    try {
      const refreshed = await refreshSalesDocumentFromCloud(id);
      if (refreshed && refreshed.number === number) {
        write([refreshed, ...read().filter((item) => item.id !== id)]);
        return number;
      }
    } catch (refreshError) {
      // The RPC already committed atomically; a failed follow-up read is not
      // evidence that the correction failed. The next page load will retry.
      console.warn("[salesStore] corrected invoice refresh delayed", refreshError);
    }
    const cached = salesStore.get(id);
    if (cached) {
      const corrected = { ...cached, number };
      write([corrected, ...read().filter((item) => item.id !== id)]);
      return number;
    }
    return number;
  },
  async reviseIssuedInvoice(doc: SalesDoc, reason: string): Promise<SalesDoc> {
    if (doc.type !== "invoice" || doc.invoiceStatus !== "issued" || !isUuid(doc.id) || !doc.updatedAt) {
      throw new Error("INVOICE_REVISION_NOT_ISSUED_CASH");
    }
    if (reason.trim().length < 4) throw new Error("INVOICE_REVISION_INPUT_REQUIRED");

    // The database recalculates totals, checks receipts and accounting links,
    // preserves the official number, and writes the revision in one transaction.
    const { data, error } = await (supabase.rpc as any)("revise_issued_cash_invoice", {
      p_source_id: doc.id,
      p_expected_updated_at: doc.updatedAt,
      p_reason: reason.trim(),
      p_changes: {
        customer_id: doc.customerId && isUuid(doc.customerId) ? doc.customerId : null,
        customer_name: doc.customerName.trim(),
        customer_phone: doc.customerPhone || null,
        date: doc.date,
        due_date: doc.dueDate || null,
        items: doc.items,
        notes: doc.notes || null,
        vehicle_plate: doc.vehicle?.plate || null,
        vehicle_make: doc.vehicle?.make || null,
        vehicle_model: doc.vehicle?.model || null,
        metadata: {
          customerAddress: doc.customerAddress || null,
          customerTaxNo: doc.customerTaxNo || null,
          currency: doc.currency,
          terms: doc.terms || null,
          documentReference: doc.documentReference || null,
          vehicle: doc.vehicle || null,
          customField: doc.customField || [],
          paymentTerms: doc.paymentTerms || null,
          headerLines: doc.headerLines || [],
        },
      },
    });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || row.id !== doc.id || row.doc_number !== doc.number || row.invoice_status !== "issued") {
      throw new Error("INVOICE_REVISION_CONFIRMATION_FAILED");
    }

    // The RPC response is authoritative even if the follow-up read briefly
    // fails; never claim the write failed after the transaction committed.
    const rpcDoc = rowToSalesDoc(row);
    const knownPayments = roundMoney(doc.payments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0));
    let revised = Math.abs(knownPayments - rpcDoc.paidTotal) < 0.001
      ? { ...rpcDoc, payments: doc.payments }
      : rpcDoc;
    try {
      revised = (await refreshSalesDocumentFromCloud(doc.id)) || revised;
    } catch (refreshError) {
      console.warn("[salesStore] revised invoice refresh delayed", refreshError);
    }
    write([revised, ...read().filter((item) => item.id !== doc.id)]);
    try {
      const { postSalesInvoice } = await import("./salesAccounting");
      postSalesInvoice({
        invoiceId: revised.id,
        invoiceNumber: revised.number,
        date: revised.date,
        customerName: revised.customerName,
        subtotal: Number(revised.subtotal || 0),
        vat: Number(revised.taxTotal || 0),
        total: Number(revised.total || 0),
        source: "sales_invoice",
      });
    } catch (journalError) {
      // The cloud correction already committed. A legacy local journal refresh
      // must never turn that success into a misleading save failure.
      console.warn("[salesStore] local invoice journal refresh delayed", journalError);
    }
    return revised;
  },
  async issueInvoice(doc: SalesDoc): Promise<SalesDoc> {
    if (doc.type !== "invoice") throw new Error("Only sales invoices can be issued");
    if (doc.invoiceStatus === "issued" && doc.number) return doc;

    const requestedNumber = doc.requestedInvoiceNumber?.trim().toUpperCase() || "";

    const draft: SalesDoc = {
      ...doc,
      number: "",
      status: "draft",
      invoiceStatus: "draft",
      issuedAt: undefined,
    };
    const cloudDraft = await upsertSalesCloud(draft);
    if (!cloudDraft?.id || !isUuid(cloudDraft.id)) {
      throw new Error("تعذر حفظ مسودة الفاتورة في Supabase قبل الإصدار");
    }

    const { data, error } = await (supabase.rpc as any)(
      requestedNumber ? "issue_sales_document_invoice_with_number" : "issue_sales_document_invoice",
      {
        p_source_id: cloudDraft.id,
        p_issue_date: doc.date,
        ...(requestedNumber ? { p_requested_number: requestedNumber } : {}),
      },
    );
    if (error) throw error;
    const issueResult = Array.isArray(data) ? data[0] : data;
    const issuedNumber = issueResult?.invoice_number;
    if (issuedNumber && issueResult?.invoice_status !== "issued") {
      // Pre-cutover numbered rows are historical locks. The database returns
      // the original row without changing status or consuming a sequence.
      const historical = await refreshSalesDocumentFromCloud(cloudDraft.id);
      if (!historical || historical.number !== issuedNumber) {
        throw new Error("تعذر تأكيد رقم الفاتورة التاريخية");
      }
      return historical;
    }
    if (!/^INV-(?:\d{2}|\d{4})-\d{6,}$/.test(String(issuedNumber || ""))) {
      throw new Error("لم يتم تخصيص رقم الفاتورة المركزي؛ تحقق من تفعيل Cutover للمؤسسة");
    }

    const issued = await refreshSalesDocumentFromCloud(cloudDraft.id);
    if (!issued || issued.number !== issuedNumber) {
      throw new Error("تعذر تأكيد رقم الفاتورة بعد الإصدار");
    }
    const { postSalesInvoice } = await import("./salesAccounting");
    postSalesInvoice({
      invoiceId: issued.id,
      invoiceNumber: issued.number,
      date: issued.date,
      customerName: issued.customerName || "غير محدد",
      subtotal: Number(issued.subtotal || 0),
      vat: Number(issued.taxTotal || 0),
      total: Number(issued.total || 0),
      source: "sales_invoice",
    });
    return issued;
  },
  list(filter?: { type?: SalesDocType; includeDeleted?: boolean }): SalesDoc[] {
    const all = read();
    return all
      .filter((d) => (filter?.includeDeleted ? true : !d.isDeleted))
      .filter((d) => (filter?.type ? d.type === filter.type : true))
      .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  },
  get(id: string): SalesDoc | undefined {
    return read().find((d) => d.id === id);
  },
  nextNumber(type: SalesDocType): string {
    // Official invoice numbers are allocated atomically by PostgreSQL only
    // when a draft is issued. Other document types keep their own numbering.
    if (type === "invoice" || type === "quote") return "";
    const prefix = numberPrefix(type);
    const year = new Date().getFullYear();
    const yearStr = String(year);
    const all = read().filter((d) => d.type === type);
    const max = all.reduce((m, d) => {
      const num = String(d.number || "");
      const yearMatch = num.match(new RegExp(`^${prefix}-(\\d{4})-(\\d+)$`));
      if (yearMatch && yearMatch[1] === yearStr) {
        const n = parseInt(yearMatch[2], 10);
        return Number.isFinite(n) && n > m ? n : m;
      }
      return m;
    }, 0);
    // Honour the operator-configured start number from /settings/numbering.
    const cfg = resolveSeriesByPrefix(prefix);
    const startFrom = cfg?.startFrom ?? 1;
    const padding = cfg?.padding ?? 5;
    const next = Math.max(max + 1, startFrom);
    return `${prefix}-${yearStr}-${String(next).padStart(padding, "0")}`;
  },
  upsert(doc: SalesDoc): SalesDoc {
    const cloudSafeDoc = isUuid(doc.id) ? doc : { ...doc, id: createUuid() };
    const all = read();
    const idx = all.findIndex((d) => d.id === doc.id);
    const finalDoc = { ...cloudSafeDoc, updatedAt: new Date().toISOString() };
    if (idx >= 0) {
      all[idx] = finalDoc;
    } else {
      all.unshift(finalDoc);
    }
    write([...all]);
    void upsertSalesCloud(finalDoc).catch((error) => {
      console.warn("[salesStore] cloud persistence failed", error);
    });
    // ─── ترحيل محاسبي تلقائي لفواتير المبيعات ───
    try {
      if (
        finalDoc.type === "invoice"
        && finalDoc.invoiceStatus === "issued"
        && /^INV-(?:\d{2}|\d{4})-\d{6,}$/.test(finalDoc.number)
        && !finalDoc.isDeleted
      ) {
        // dynamic import لتجنب الدورات
        void import("./salesAccounting").then(({ postSalesInvoice }) => {
          postSalesInvoice({
            invoiceId: finalDoc.id,
            invoiceNumber: String(finalDoc.number),
            date: finalDoc.date || finalDoc.createdAt || new Date().toISOString(),
            customerName: finalDoc.customerName || "غير محدد",
            subtotal: Number(finalDoc.subtotal || 0),
            vat: Number(finalDoc.taxTotal || 0),
            total: Number(finalDoc.total || 0),
            source: "sales_invoice",
          });
        }).catch((error) => console.warn("[salesStore] invoice journal mirror failed", error));
      }
    } catch (error) {
      console.warn("[salesStore] invoice journal mirror failed", error);
    }
    return finalDoc;
  },
  async remove(id: string) {
    const current = read().find((d) => d.id === id);
    if (!current) throw new Error("الفاتورة غير موجودة");
    const removed: SalesDoc = {
      ...current,
      isDeleted: true,
      status: "cancelled",
      invoiceStatus: "cancelled",
      payments: [],
      paidTotal: 0,
      balanceDue: Number(current.total || 0),
      updatedAt: new Date().toISOString(),
    };

    // Supabase is authoritative. The database trigger reverses posted entries and
    // removes linked receipts/payments atomically before the UI is updated.
    await upsertSalesCloud(removed);
    write(read().map((d) => (d.id === id ? removed : d)));

    const { removeSalesInvoiceJournal, removeCustomerPaymentJournal } = await import("./salesAccounting");
    removeSalesInvoiceJournal(id, "sales_invoice");
    removeSalesInvoiceJournal(id, "work_order_invoice");
    current.payments.forEach((payment) => removeCustomerPaymentJournal(`${id}::${payment.id}`));
  },
  async hardRemove(id: string) {
    const current = read().find((d) => d.id === id);
    const tenantId = await getCurrentTenantId();
    if (!tenantId) throw new Error("تعذّر تحديد المؤسسة");
    const { error } = await supabase.from("sales_documents").delete().eq("tenant_id", tenantId).eq("id", id);
    if (error) throw error;
    write(read().filter((d) => d.id !== id));
    const { removeSalesInvoiceJournal, removeCustomerPaymentJournal } = await import("./salesAccounting");
    removeSalesInvoiceJournal(id, "sales_invoice");
    removeSalesInvoiceJournal(id, "work_order_invoice");
    current?.payments.forEach((payment) => removeCustomerPaymentJournal(`${id}::${payment.id}`));
  },
  restore(id: string) {
    const next = read().map((d) => (d.id === id ? { ...d, isDeleted: false } : d));
    write(next);
    const restored = next.find((d) => d.id === id);
    if (restored) void upsertSalesCloud(restored);
  },
  async duplicate(id: string, copyId = cryptoRandom()): Promise<SalesDoc | null> {
    const src = salesStore.get(id);
    if (!src) return null;
    const copy: SalesDoc = {
      ...src,
      id: copyId,
      number: src.type === "invoice" ? "" : salesStore.nextNumber(src.type),
      requestedInvoiceNumber: undefined,
      status: "draft",
      invoiceStatus: src.type === "invoice" ? "draft" : src.invoiceStatus,
      issuedAt: src.type === "invoice" ? undefined : src.issuedAt,
      paidTotal: 0,
      balanceDue: src.total,
      payments: [],
      attachments: [],
      noteEntries: [],
      appointments: [],
      activity: [{ id: cryptoRandom(), at: new Date().toISOString(), text: "نسخ من المستند " + src.number }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (copy.type === "quote") return salesStore.saveDraft(copy, { allocateQuoteNumber: true });
    return salesStore.upsert(copy);
  },
  async addPayment(id: string, payment: Omit<SalesPayment, "id">) {
    const doc = salesStore.get(id);
    if (!doc) throw new Error("الفاتورة غير موجودة");
    const normalizedAmount = roundMoney(payment.amount);
    if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0) {
      throw new Error("أدخل مبلغاً صحيحاً");
    }
    const remaining = Math.max(0, subtractMoney(doc.total, doc.paidTotal));
    if (remaining <= 0) {
      throw new Error("الفاتورة مدفوعة بالكامل ولا يمكن تسجيل دفعة إضافية");
    }
    if (normalizedAmount > remaining) {
      throw new Error(`المبلغ يتجاوز المتبقي (${remaining.toFixed(3)} ر.ع)`);
    }
    const p = await insertSalesPaymentCloud(doc, { ...payment, amount: normalizedAmount });
    // PostgreSQL is authoritative after the locked insert. Reload rather than
    // writing a stale browser-side balance over a concurrent payment result.
    const refreshed = await refreshSalesDocumentFromCloud(id);
    if (!refreshed) throw new Error("تم تسجيل الدفعة ولكن تعذّر تحديث الفاتورة");
    // ─── ترحيل دفعة العميل في دفتر اليومية ───
    try {
      void import("./salesAccounting").then(({ postCustomerPayment }) => {
        const m = (p.method || "cash").toLowerCase();
        const method =
          m.includes("cash") || m.includes("نقد") ? "cash" :
          m.includes("cheque") || m.includes("شيك") ? "cheque" :
          m.includes("card") || m.includes("بطاقة") ? "card" :
          "bank_transfer";
        postCustomerPayment({
          paymentId: `${id}::${p.id}`,
          paymentNumber: `CP-${p.id.slice(0, 6).toUpperCase()}`,
          date: p.date || new Date().toISOString(),
          amount: p.amount,
          customerName: doc.customerName || "غير محدد",
          method: method as "cash" | "bank_transfer" | "cheque" | "card",
          reference: p.reference,
        });
      }).catch((error) => console.warn("[salesStore] payment journal mirror failed", error));
    } catch (error) {
      console.warn("[salesStore] payment journal mirror failed", error);
    }
    return refreshed;
  },
  async removePayment(docId: string, paymentId: string) {
    const doc = salesStore.get(docId);
    if (!doc) throw new Error("الفاتورة غير موجودة");
    const removed = doc.payments.find((x) => x.id === paymentId);
    if (!removed) throw new Error("الدفعة غير موجودة");

    // Supabase is the source of truth. Never hide the payment locally before
    // the database confirms deletion, otherwise the next refresh restores it.
    await deleteSalesPaymentCloud(docId, paymentId);
    // إزالة قيد الدفعة من اليومية
    const { removeCustomerPaymentJournal } = await import("./salesAccounting");
    removeCustomerPaymentJournal(`${docId}::${paymentId}`);
  },
  addNote(id: string, text: string, author?: string) {
    const doc = salesStore.get(id);
    if (!doc) return;
    const note: SalesNote = { id: cryptoRandom(), text, author, createdAt: new Date().toISOString() };
    salesStore.upsert({
      ...doc,
      noteEntries: [...doc.noteEntries, note],
      activity: [...doc.activity, { id: cryptoRandom(), at: new Date().toISOString(), text: "إضافة ملاحظة" }],
    });
  },
  addAttachment(id: string, file: Omit<SalesAttachment, "id" | "uploadedAt">) {
    const doc = salesStore.get(id);
    if (!doc) return;
    const att: SalesAttachment = { ...file, id: cryptoRandom(), uploadedAt: new Date().toISOString() };
    salesStore.upsert({
      ...doc,
      attachments: [...doc.attachments, att],
      activity: [...doc.activity, { id: cryptoRandom(), at: new Date().toISOString(), text: `إرفاق: ${att.name}` }],
    });
  },
  addAppointment(id: string, appt: Omit<SalesAppointment, "id">) {
    const doc = salesStore.get(id);
    if (!doc) return;
    const a: SalesAppointment = { ...appt, id: cryptoRandom() };
    salesStore.upsert({
      ...doc,
      appointments: [...doc.appointments, a],
      activity: [...doc.activity, { id: cryptoRandom(), at: new Date().toISOString(), text: `ترتيب موعد: ${a.title}` }],
    });
  },
  setStatus(id: string, status: SalesDocStatus) {
    const doc = salesStore.get(id);
    if (!doc) return;
    if (doc.type === "invoice" && (doc.invoiceStatus === "issued" || doc.invoiceStatus === "credited" || !!doc.issuedAt)) {
      throw new Error("حالة الفاتورة الصادرة تُحتسب من الدفعات ولا يمكن تغييرها يدويًا");
    }
    salesStore.upsert({
      ...doc,
      status,
      activity: [...doc.activity, { id: cryptoRandom(), at: new Date().toISOString(), text: `تغيير الحالة إلى: ${status}` }],
    });
  },
  async setStatusConfirmed(id: string, status: SalesDocStatus): Promise<void> {
    const doc = salesStore.get(id);
    if (!doc) throw new Error("المستند غير موجود");
    if (doc.type === "invoice" && (doc.invoiceStatus === "issued" || doc.invoiceStatus === "credited" || !!doc.issuedAt)) {
      throw new Error("حالة الفاتورة الصادرة تُحتسب من الدفعات ولا يمكن تغييرها يدويًا");
    }
    const next = {
      ...doc,
      status,
      activity: [...doc.activity, { id: cryptoRandom(), at: new Date().toISOString(), text: `تغيير الحالة إلى: ${status}` }],
    };
    const saved = await upsertSalesCloud(next);
    write([saved, ...read().filter((item) => item.id !== id)]);
  },
  /** يضيف دفعة واحدة بالمبلغ المتبقي ويحوّل الحالة إلى "مدفوعة" */
  markPaidInFull(id: string, method: string = "نقداً", reference?: string) {
    const doc = salesStore.get(id);
    if (!doc) return;
    const remaining = Math.max(0, (doc.total || 0) - (doc.paidTotal || 0));
    if (remaining > 0.001) {
      void salesStore.addPayment(id, {
        amount: remaining,
        method,
        date: new Date().toISOString().split("T")[0],
        reference,
      }).catch((error) => console.warn("[salesStore] mark paid cloud payment failed", error));
    } else {
      // حالة استثنائية: لا متبقي لكن الحالة ليست paid
      salesStore.upsert({
        ...doc,
        status: "paid",
        balanceDue: 0,
        activity: [...doc.activity, { id: cryptoRandom(), at: new Date().toISOString(), text: "تأكيد الدفع الكامل" }],
      });
    }
  },
  setCostCenter(id: string, costCenter: string) {
    const doc = salesStore.get(id);
    if (!doc) return;
    salesStore.upsert({
      ...doc,
      costCenter,
      activity: [...doc.activity, { id: cryptoRandom(), at: new Date().toISOString(), text: `تعيين مركز تكلفة: ${costCenter}` }],
    });
  },
  convertToInvoice(quoteId: string): SalesDoc | null {
    const q = salesStore.get(quoteId);
    if (!q || q.type !== "quote") return null;
    const inv: SalesDoc = {
      ...q,
      id: cryptoRandom(),
      number: "",
      type: "invoice",
      status: "draft",
      invoiceStatus: "draft",
      issuedAt: undefined,
      fromDocId: q.id,
      fromDocType: "quote",
      paidTotal: 0,
      balanceDue: q.total,
      payments: [],
      attachments: [],
      noteEntries: [],
      appointments: [],
      activity: [{ id: cryptoRandom(), at: new Date().toISOString(), text: `تحويل من عرض السعر ${q.number}` }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    salesStore.upsert(inv);
    salesStore.upsert({ ...q, status: "converted", activity: [...q.activity, { id: cryptoRandom(), at: new Date().toISOString(), text: `تم التحويل إلى فاتورة ${inv.number}` }] });
    return inv;
  },
};

if (typeof window !== "undefined") {
  supabase.auth.onAuthStateChange((event, session) => {
    const nextUserId = session?.user?.id ?? null;
    if (nextUserId !== salesSessionUserId) {
      salesSessionUserId = nextUserId;
      salesSessionGeneration += 1;
      cloudRefreshInFlight = null;
      lastCloudRefreshFailureAt = 0;
      if (cloudRefreshTimer) clearTimeout(cloudRefreshTimer);
      cloudRefreshTimer = null;
      cache = [];
      notify();
    }
    if (event === "SIGNED_OUT") {
      salesSessionGeneration += 1;
      cloudRefreshInFlight = null;
      if (cloudRefreshTimer) clearTimeout(cloudRefreshTimer);
      cloudRefreshTimer = null;
      cache = [];
      notify();
      return;
    }
    // Never hydrate the entire sales history on auth. Lists use paged reads,
    // summaries use database aggregates, and details read by document id.
  });
  // Realtime invalidation is centralized in useRealtimeSync. Avoid duplicate
  // store-level subscriptions that refetch all sales documents repeatedly.
}

export function numberPrefix(type: SalesDocType): string {
  switch (type) {
    case "invoice": return "INV";
    case "quote": return "QT";
    case "credit_note": return "CN";
    case "return_invoice": return "RET";
    case "recurring_invoice": return "REC";
    case "customer_payment": return "PAY";
  }
}

export function calculateTotals(items: SalesLineItem[]) {
  let subtotal = 0;
  let discountTotal = 0;
  let taxTotal = 0;
  for (const it of items) {
    const line = it.quantity * it.unitPrice;
    const disc = (line * (it.discount || 0)) / 100;
    const taxable = line - disc;
    const tax = (taxable * (it.tax || 0)) / 100;
    subtotal += line;
    discountTotal += disc;
    taxTotal += tax;
  }
  const total = subtotal - discountTotal + taxTotal;
  return { subtotal, discountTotal, taxTotal, total };
}

export function makeEmptyDoc(type: SalesDocType): SalesDoc {
  const now = new Date().toISOString();
  return {
    id: cryptoRandom(),
    number: type === "invoice" ? "" : salesStore.nextNumber(type),
    type,
    status: type === "invoice" || type === "quote" ? "draft" : "unpaid",
    invoiceStatus: type === "invoice" ? "draft" : undefined,
    customerName: "",
    date: now.slice(0, 10),
    dueDate: type === "invoice" ? new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10) : undefined,
    currency: "OMR",
    items: [],
    subtotal: 0,
    discountTotal: 0,
    taxTotal: 0,
    total: 0,
    paidTotal: 0,
    balanceDue: 0,
    payments: [],
    attachments: [],
    noteEntries: [],
    appointments: [],
    activity: [{ id: cryptoRandom(), at: now, text: "إنشاء المستند" }],
    createdAt: now,
    updatedAt: now,
  };
}

export function cryptoRandom() {
  return createUuid();
}

export function statusLabel(status: SalesDocStatus | string): { ar: string; en: string; cls: string } {
  const map: Record<SalesDocStatus, { ar: string; en: string; cls: string }> = {
    draft:     { ar: "مسودة", en: "Draft", cls: "bg-muted text-muted-foreground" },
    sent:      { ar: "مرسلة", en: "Sent", cls: "bg-info/15 text-info" },
    viewed:    { ar: "تمت مشاهدتها", en: "Viewed", cls: "bg-info/15 text-info" },
    paid:      { ar: "مدفوعة", en: "Paid", cls: "bg-success/15 text-success" },
    partial:   { ar: "مدفوعة جزئيًا", en: "Partially paid", cls: "bg-warning/15 text-warning" },
    unpaid:    { ar: "غير مدفوعة", en: "Unpaid", cls: "bg-destructive/15 text-destructive" },
    overdue:   { ar: "متأخرة", en: "Overdue", cls: "bg-destructive/20 text-destructive font-semibold" },
    cancelled: { ar: "ملغاة", en: "Cancelled", cls: "bg-muted text-muted-foreground line-through" },
    converted: { ar: "محولة لفاتورة", en: "Converted", cls: "bg-success/15 text-success" },
  };
  // Display compatibility is not a collection-state rewrite. Older/imported
  // rows can expose issuance states; never infer paid/unpaid or mutate them.
  if (Object.prototype.hasOwnProperty.call(map, status)) return map[status as SalesDocStatus];
  if (status === "issued") return { ar: "صادرة", en: "Issued", cls: "bg-info/15 text-info" };
  if (status === "credited") return { ar: "صدر إشعار دائن", en: "Credited", cls: "bg-muted text-muted-foreground" };
  const raw = typeof status === "string" && status ? status : "—";
  return { ar: `حالة غير معروفة: ${raw}`, en: `Unknown status: ${raw}`, cls: "bg-warning/15 text-warning" };
}
