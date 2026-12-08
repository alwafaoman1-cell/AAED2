import { supabase } from "@/integrations/supabase/client";
import { getCurrentTenantId } from "@/lib/cloud/createCloudStore";
import { readCloudSettingFresh } from "@/lib/cloudSettings";
import { DEFAULT_PERM_ROWS, STORAGE_KEY, rowKey, type Cell, type RbacRole } from "@/lib/rbac";
import { getVehicleEntry, type VehicleEntryUploadProgress } from "@/lib/vehicleEntryService";
import { getReviewVisitContext, isVehicleReviewVisit } from "@/lib/vehicleReviewVisit";
import { hasConfirmedVehicleEntryWorkOrderLink } from "@/lib/vehicleEntryWorkOrderLink";
import { addNeededPartToOrder, fetchWorkOrderFromCloudByIdentifier, type NeededPart, type WorkOrder } from "@/lib/workOrdersStore";
import { expensesStore, fetchExpensesForWorkOrder, type ExpenseRecord } from "@/lib/expensesStore";
import { listExpenseCategories, type ExpenseCategoryRow } from "@/lib/expenses/expenseClassificationService";
import { nextExpenseVoucherNumber } from "@/lib/expenseVoucherNumbering";
import type { EmployeeCashbox, PaymentMethod, VoucherSettings } from "@/lib/financeSettingsStore";
import { appendVehicleVisitNote, listVehicleVisitNotes, type VehicleVisitNote } from "@/lib/vehicleVisitNotes";
import { isUuid } from "@/lib/uuid";
import { registerDocumentFile, linkDocumentFile } from "@/lib/documentExtraction/persistence";
import { sha256File, validateDocumentFile } from "@/lib/documentExtraction/fileSafety";

export type VehicleVisitQuickAddKind = "photos" | "part" | "expense" | "note";
type Row = Record<string, any>;
type Overrides = Record<string, Partial<Record<RbacRole, Cell>>>;
export type VehicleVisitQuickAddErrorCode = "FORBIDDEN" | "STALE" | "CONFLICT" | "ORDER_REQUIRED" | "INVALID" | "UNCONFIRMED" | "BUSY";
export class VehicleVisitQuickAddError extends Error {
  constructor(public readonly code: VehicleVisitQuickAddErrorCode) { super(`VEHICLE_VISIT_QUICK_ADD_${code}`); }
}
function fail(code: VehicleVisitQuickAddErrorCode): never { throw new VehicleVisitQuickAddError(code); }

export interface VehicleVisitQuickAddContext {
  entryId: string;
  tenantId: string;
  actorId: string;
  role: RbacRole;
  vehicleId: string;
  customerId: string;
  claimId: string | null;
  orderId: string | null;
  order: WorkOrder | null;
  persistedParts: NeededPart[];
  permissions: Record<VehicleVisitQuickAddKind, boolean>;
}
export interface VehicleVisitQuickAddRecords {
  context: VehicleVisitQuickAddContext;
  parts: NeededPart[];
  expenses: ExpenseRecord[];
  photos: Array<{ id: string; file_name: string; uploaded_at: string }>;
  notes: VehicleVisitNote[];
  categories: ExpenseCategoryRow[];
  cashboxes: EmployeeCashbox[];
  requireExpensePhoto: boolean;
}

async function authority() {
  const auth = await supabase.auth.getUser();
  if (auth.error || !auth.data.user) fail("FORBIDDEN");
  const { data, error } = await supabase.from("profiles").select("user_id,tenant_id,role,account_status,disabled_at")
    .eq("user_id", auth.data.user.id).maybeSingle();
  if (error) throw error;
  if (!data || data.user_id !== auth.data.user.id || data.account_status !== "active" || data.disabled_at != null
    || !["admin", "manager", "supervisor", "technician", "insurance", "accountant"].includes(data.role)
    || !isUuid(data.tenant_id)) fail("FORBIDDEN");
  if (await getCurrentTenantId() !== data.tenant_id) fail("STALE");
  return { tenantId: data.tenant_id, actorId: data.user_id, role: data.role as RbacRole };
}
async function confirmAuthority(context: Pick<VehicleVisitQuickAddContext, "actorId" | "tenantId" | "role">) {
  const current = await authority();
  if (current.actorId !== context.actorId || current.tenantId !== context.tenantId || current.role !== context.role) fail("STALE");
}
async function readOne(table: string, tenant: string, id: string): Promise<Row | null> {
  if (!isUuid(id)) fail("CONFLICT");
  const result = await supabase.from(table as any).select("*").eq("tenant_id", tenant).eq("id", id).is("deleted_at", null).maybeSingle();
  if (result.error) throw result.error;
  const row = result.data as Row | null;
  if (row && (row.id !== id || row.tenant_id !== tenant)) fail("CONFLICT");
  return row;
}
function allowed(role: RbacRole, overrides: Overrides, module: string, action: string) {
  if (role === "admin") return true;
  const value = overrides[rowKey(module, action)]?.[role]
    ?? DEFAULT_PERM_ROWS.find(row => row.moduleEn === module && row.actionEn === action)?.perms[role];
  // Partial grants require a specialized workflow, rather than silently becoming full access here.
  return value === "Y";
}

/** Fresh SELECT-only authority and relationships. A claim candidate is never promoted to an order. */
export async function loadVehicleVisitQuickAddContext(entryId: string): Promise<VehicleVisitQuickAddContext> {
  if (!isUuid(entryId)) fail("INVALID");
  const actor = await authority();
  const [entry, overrides] = await Promise.all([
    getVehicleEntry(entryId, { includeAttachments: false }),
    readCloudSettingFresh<Overrides>(STORAGE_KEY, {}, { requireConfirmed: true }),
  ]);
  if (!entry || entry.id !== entryId || entry.tenant_id !== actor.tenantId || !isUuid(entry.vehicle_id) || !isUuid(entry.customer_id)
    || entry.insurance_claim_id && entry.converted_claim_id && entry.insurance_claim_id !== entry.converted_claim_id
    || entry.work_order_id && entry.converted_work_order_id && entry.work_order_id !== entry.converted_work_order_id) fail("CONFLICT");
  const review = isVehicleReviewVisit(entry) ? await getReviewVisitContext(entryId) : null;
  if (isVehicleReviewVisit(entry) && (!review || review.source_entry_id !== entry.vehicle_condition.review_return.source_entry_id
    || review.source_handover_id !== entry.vehicle_condition.review_return.source_handover_id)) fail("CONFLICT");
  const claimId = entry.insurance_claim_id || entry.converted_claim_id || review?.source_claim_id || null;
  const orderId = entry.work_order_id || entry.converted_work_order_id || review?.source_work_order_id || null;
  if (review && (claimId !== review.source_claim_id || orderId !== review.source_work_order_id)) fail("CONFLICT");
  const [claim, rawOrder] = await Promise.all([
    claimId ? readOne("insurance_claims", actor.tenantId, claimId) : null,
    orderId ? readOne("job_orders", actor.tenantId, orderId) : null,
  ]);
  if (claimId && (!claim || claim.vehicle_id !== entry.vehicle_id || claim.customer_id !== entry.customer_id)) fail("CONFLICT");
  if (orderId && (!rawOrder || rawOrder.customer_id !== entry.customer_id || rawOrder.vehicle_id !== entry.vehicle_id)) fail("CONFLICT");
  if (rawOrder && !hasConfirmedVehicleEntryWorkOrderLink(entry, rawOrder as Parameters<typeof hasConfirmedVehicleEntryWorkOrderLink>[1])) {
    if (!review || rawOrder.vehicle_entry_id && rawOrder.vehicle_entry_id !== review.source_entry_id
      || rawOrder.claim_id !== claimId || (claimId ? rawOrder.work_order_type !== "insurance" : rawOrder.work_order_type === "insurance")
      || rawOrder.parent_work_order_id || review.source_work_order_id !== orderId) fail("CONFLICT");
  }
  const order = orderId ? await fetchWorkOrderFromCloudByIdentifier(orderId) : null;
  if (orderId && (!order || order.cloudId !== orderId || order.vehicleId !== entry.vehicle_id
    || (order.claimId || null) !== claimId || order.deletedAt)) fail("CONFLICT");
  const again = await authority();
  if (again.actorId !== actor.actorId || again.tenantId !== actor.tenantId || again.role !== actor.role) fail("STALE");
  const editVehicle = allowed(actor.role, overrides, "Vehicles", "Create/Edit");
  return { ...actor, entryId, vehicleId: entry.vehicle_id, customerId: entry.customer_id, claimId, orderId, order,
    persistedParts: Array.isArray(rawOrder?.parts_needed) ? rawOrder.parts_needed : [],
    permissions: {
      photos: ["admin", "manager", "insurance", "supervisor"].includes(actor.role)
        && (editVehicle || allowed(actor.role, overrides, "Insurance Inspection", "Create/Edit")),
      note: editVehicle || allowed(actor.role, overrides, "Insurance Inspection", "Create/Edit"),
      part: Boolean(order) && allowed(actor.role, overrides, "Work Orders", "Create/Edit"),
      expense: Boolean(order) && allowed(actor.role, overrides, "Expenses", "Add/Edit/Delete"),
    },
  };
}

/** A failed list is an error, never an empty state. Only the active form loads its records. */
export async function loadVehicleVisitQuickAddRecords(entryId: string, kind: VehicleVisitQuickAddKind | "finance"): Promise<VehicleVisitQuickAddRecords> {
  const context = await loadVehicleVisitQuickAddContext(entryId);
  const records: VehicleVisitQuickAddRecords = { context, parts: [], expenses: [], photos: [], notes: [], categories: [], cashboxes: [], requireExpensePhoto: false };
  if (kind === "photos" && context.permissions.photos) {
    const [links, intakePhotos] = await Promise.all([
      supabase.from("document_links").select("file_id").eq("tenant_id", context.tenantId)
        .eq("entity_type", "vehicle_entry").eq("entity_id", entryId).is("removed_at", null).order("linked_at", { ascending: false }).limit(30),
      supabase.from("vehicle_media").select("id,file_name,uploaded_at").eq("tenant_id", context.tenantId)
        .eq("vehicle_entry_id", entryId).eq("media_type", "image").is("deleted_at", null).order("uploaded_at", { ascending: false }).limit(30),
    ]);
    if (links.error) throw links.error;
    if (intakePhotos.error) throw intakePhotos.error;
    records.photos = intakePhotos.data || [];
    const ids = [...new Set((links.data || []).map(row => row.file_id))];
    if (ids.length) {
      const files = await supabase.from("document_files").select("id,original_file_name,created_at,mime_type").eq("tenant_id", context.tenantId)
        .eq("access_scope", "operational").in("id", ids).in("mime_type", ["image/jpeg", "image/png", "image/webp"]).order("created_at", { ascending: false }).limit(30);
      if (files.error) throw files.error;
      records.photos.push(...(files.data || []).map(row => ({ id: row.id, file_name: row.original_file_name, uploaded_at: row.created_at })));
    }
    records.photos.sort((left, right) => right.uploaded_at.localeCompare(left.uploaded_at));
    records.photos = records.photos.slice(0, 30);
  }
  if (kind === "note") records.notes = await listVehicleVisitNotes(entryId);
  if ((kind === "part" || kind === "finance") && context.order) records.parts = context.persistedParts;
  if ((kind === "expense" || kind === "finance") && context.order && context.permissions.expense) {
    records.expenses = await fetchExpensesForWorkOrder(context.order);
  }
  if (kind === "expense" && context.permissions.expense) {
    const [categories, cashboxes, settings] = await Promise.all([
      listExpenseCategories(context.tenantId, false),
      readCloudSettingFresh<EmployeeCashbox[]>("alwafa_employee_cashboxes_v1", [], { requireConfirmed: true }),
      readCloudSettingFresh<Partial<VoucherSettings>>("alwafa_voucher_settings_v1", {}, { requireConfirmed: true }),
    ]);
    records.categories = categories.filter(row => ["work_order", "both"].includes(row.expense_scope));
    records.cashboxes = cashboxes.filter(row => row.active);
    records.requireExpensePhoto = settings.paymentVoucherRequirePhoto === true;
  }
  const current = await authority();
  if (current.actorId !== context.actorId || current.tenantId !== context.tenantId || current.role !== context.role) fail("STALE");
  return records;
}

const pending = new Set<string>();
async function exclusive<T>(requestId: string, work: () => Promise<T>): Promise<T> {
  if (!isUuid(requestId)) fail("INVALID");
  if (pending.has(requestId)) fail("BUSY");
  pending.add(requestId);
  try { return await work(); } finally { pending.delete(requestId); }
}
function requireAction(context: VehicleVisitQuickAddContext, kind: VehicleVisitQuickAddKind) {
  if ((kind === "part" || kind === "expense") && !context.orderId) fail("ORDER_REQUIRED");
  if (!context.permissions[kind]) fail("FORBIDDEN");
}
async function assertSameFullContext(expected: VehicleVisitQuickAddContext, kind: VehicleVisitQuickAddKind) {
  const current = await loadVehicleVisitQuickAddContext(expected.entryId);
  requireAction(current, kind);
  if (current.actorId !== expected.actorId || current.tenantId !== expected.tenantId || current.role !== expected.role
    || current.vehicleId !== expected.vehicleId || current.customerId !== expected.customerId
    || current.claimId !== expected.claimId || current.orderId !== expected.orderId) fail("STALE");
}

export async function saveVisitQuickAddPhotos(input: { entryId: string; requestId: string; files: File[]; notes?: string; onProgress?: (progress: VehicleEntryUploadProgress) => void }) {
  return exclusive(input.requestId, async () => {
    const context = await loadVehicleVisitQuickAddContext(input.entryId);
    requireAction(context, "photos");
    if (!input.files.length || input.files.some(file => !file.type.startsWith("image/")) || (input.notes?.trim().length || 0) > 4000) fail("INVALID");
    // Validate every input before the first write. Operational photos live in
    // the existing document engine; adding intake media would revise a signed
    // intake and invalidate its receipt via custody_photo_insert.
    const prepared = [];
    for (const file of input.files) {
      const mimeType = await validateDocumentFile(file);
      if (mimeType === "application/pdf") fail("INVALID");
      prepared.push({ file, mimeType, sha256: await sha256File(file) });
    }
    const targets = [{ type: "vehicle_entry", id: input.entryId },
      ...(context.claimId ? [{ type: "claim", id: context.claimId }] : []),
      ...(context.orderId ? [{ type: "work_order", id: context.orderId }] : [])];
    const saved: Array<{ id: string; storagePath: string }> = [];
    for (const [fileIndex, preparedFile] of prepared.entries()) {
      const { file, mimeType, sha256 } = preparedFile;
      const progress = (phase: VehicleEntryUploadProgress["phase"]) => input.onProgress?.({ fileIndex, fileName: file.name,
        totalFiles: input.files.length, completedFiles: phase === "confirmed" ? fileIndex + 1 : fileIndex, phase });
      try {
        progress("preparing");
        await assertSameFullContext(context, "photos");
        progress("uploading");
        const registered = await registerDocumentFile({ tenantId: context.tenantId, file, sha256, mimeType, scope: "operational" });
        if (!isUuid(registered.id)) fail("UNCONFIRMED");
        progress("verifying");
        const fileResult = await supabase.from("document_files").select("id,tenant_id,sha256,mime_type,byte_size,access_scope,storage_bucket,storage_path")
          .eq("tenant_id", context.tenantId).eq("id", registered.id).maybeSingle();
        if (fileResult.error) throw fileResult.error;
        const row = fileResult.data;
        if (!row || row.id !== registered.id || row.tenant_id !== context.tenantId || row.sha256 !== sha256 || row.mime_type !== mimeType
          || Number(row.byte_size) !== file.size || row.access_scope !== "operational" || row.storage_bucket !== "temo-documents"
          || row.storage_path !== registered.storagePath || !row.storage_path.startsWith(`${context.tenantId}/operational/${sha256}.`)) fail("UNCONFIRMED");
        const stored = await supabase.storage.from(row.storage_bucket).download(row.storage_path);
        if (stored.error) throw stored.error;
        if (!stored.data || await sha256File(new File([stored.data], file.name, { type: mimeType })) !== sha256) fail("UNCONFIRMED");
        for (const target of targets) {
          await assertSameFullContext(context, "photos");
          await linkDocumentFile({ tenantId: context.tenantId, fileId: registered.id, entityType: target.type, entityId: target.id });
          const linked = await supabase.from("document_links").select("file_id,tenant_id,entity_type,entity_id,removed_at")
            .eq("tenant_id", context.tenantId).eq("file_id", registered.id).eq("entity_type", target.type).eq("entity_id", target.id).maybeSingle();
          if (linked.error) throw linked.error;
          if (!linked.data || linked.data.file_id !== registered.id || linked.data.tenant_id !== context.tenantId
            || linked.data.entity_type !== target.type || linked.data.entity_id !== target.id || linked.data.removed_at) fail("UNCONFIRMED");
        }
        await assertSameFullContext(context, "photos");
        if (!saved.some(item => item.id === registered.id)) saved.push(registered);
        progress("confirmed");
      } catch (error) { progress("error"); throw error; }
    }
    // Captions are append-only staff notes, rather than changes to signed intake fields.
    if (input.notes?.trim()) await appendVehicleVisitNote({ entryId: input.entryId, requestId: input.requestId, body: input.notes.trim() });
    await assertSameFullContext(context, "photos");
    return saved;
  });
}

export async function saveVisitQuickAddPart(input: { entryId: string; requestId: string; name: string; quantity: number; notes?: string }) {
  return exclusive(input.requestId, async () => {
    const context = await loadVehicleVisitQuickAddContext(input.entryId);
    requireAction(context, "part");
    if (!input.name.trim() || input.name.trim().length > 200 || !Number.isSafeInteger(input.quantity) || input.quantity < 1) fail("INVALID");
    const expected = { id: input.requestId, name: input.name.trim(), quantity: input.quantity, notes: input.notes?.trim() || "", status: "pending" as const };
    const matches = (part: NeededPart) => part.name === expected.name && part.quantity === expected.quantity && (part.notes || "") === expected.notes;
    const existing = context.persistedParts.find(part => part.id === input.requestId);
    if (existing && !matches(existing)) fail("CONFLICT");
    if (!existing) await addNeededPartToOrder(context.order!.id, expected);
    const confirmed = await fetchWorkOrderFromCloudByIdentifier(context.orderId!);
    const saved = confirmed?.partsNeeded?.find(part => part.id === input.requestId);
    const persisted = await readOne("job_orders", context.tenantId, context.orderId!);
    const storedPart = (persisted?.parts_needed as NeededPart[] | undefined)?.find(part => part.id === input.requestId);
    if (!confirmed || confirmed.cloudId !== context.orderId || confirmed.vehicleId !== context.vehicleId
      || (confirmed.claimId || null) !== context.claimId || !saved || !matches(saved) || !storedPart || !matches(storedPart)) fail("UNCONFIRMED");
    await confirmAuthority(context);
    return saved;
  });
}

export interface VehicleVisitExpenseInput {
  entryId: string; requestId: string; date: string; amount: number; departmentId: string; categoryId: string;
  subcategoryId?: string; cashboxId: string; paymentMethod: PaymentMethod; description: string; photo?: string | null;
}
export async function saveVisitQuickAddExpense(input: VehicleVisitExpenseInput) {
  return exclusive(input.requestId, async () => {
    const records = await loadVehicleVisitQuickAddRecords(input.entryId, "expense");
    const { context } = records;
    requireAction(context, "expense");
    const department = records.categories.find(row => row.id === input.departmentId && row.level === 1);
    const category = records.categories.find(row => row.id === input.categoryId && row.parent_id === department?.id && row.level === 2);
    const subcategory = input.subcategoryId ? records.categories.find(row => row.id === input.subcategoryId && row.parent_id === category?.id && row.level === 3) : null;
    const cashbox = records.cashboxes.find(row => row.id === input.cashboxId);
    if (!department || !category || input.subcategoryId && !subcategory || !cashbox
      || !Number.isFinite(input.amount) || input.amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(input.date)
      || !Number.isFinite(Date.parse(input.date)) || new Date(input.date).toISOString().slice(0, 10) !== input.date
      || !["cash", "bank_transfer", "cheque", "card"].includes(input.paymentMethod) || !input.description.trim()
      || records.requireExpensePhoto && !input.photo) fail("INVALID");
    const verify = (row: Row) => !row.archived_at && row.id === input.requestId && row.tenant_id === context.tenantId && row.work_order_id === context.orderId
      && Number(row.amount) === input.amount && row.date === input.date && row.department_id === input.departmentId
      && row.expense_category_id === input.categoryId && (row.subcategory_id || "") === (input.subcategoryId || "")
      && row.cashbox_id === input.cashboxId && row.payment_method === input.paymentMethod && row.description === input.description.trim()
      && row.vehicle_id === context.vehicleId && row.customer_id === context.customerId && (row.claim_id || null) === context.claimId
      && (!input.photo || Array.isArray(row.attachments) && row.attachments.some((attachment: { url?: string }) => attachment.url === input.photo));
    // Recover a successful write whose response was lost before invoking duplicate checks again.
    const prior = await readOne("expenses", context.tenantId, input.requestId);
    if (prior) { if (!verify(prior)) fail("CONFLICT"); await confirmAuthority(context); return prior; }
    const categoryName = (subcategory || category).name_en || (subcategory || category).code;
    const order = context.order!;
    await expensesStore.add({
      id: input.requestId, voucherNumber: await nextExpenseVoucherNumber(), date: input.date, amount: input.amount,
      categoryId: input.subcategoryId || input.categoryId, categoryName, departmentId: input.departmentId,
      expenseCategoryId: input.categoryId, subcategoryId: input.subcategoryId || undefined,
      cashboxId: cashbox.id, cashboxName: cashbox.cashboxName, paymentMethod: input.paymentMethod,
      description: input.description.trim(), photo: input.photo || null,
      canonicalWorkOrderId: context.orderId!, linkedWorkOrderId: context.orderId!, sourceWorkOrderId: context.orderId!,
      customerId: context.customerId, vehicleId: context.vehicleId, claimId: context.claimId || undefined, sourceClaimId: context.claimId || undefined,
      linkedVehiclePlate: order.plate, linkedVehicleName: [order.vehicleType, order.model, order.plate].filter(Boolean).join(" "),
      createdAt: new Date().toISOString(),
    });
    const saved = await readOne("expenses", context.tenantId, input.requestId);
    if (!saved || !verify(saved)) fail("UNCONFIRMED");
    await confirmAuthority(context);
    return saved;
  });
}

export async function saveVisitQuickAddNote(input: { entryId: string; requestId: string; body: string }) {
  return exclusive(input.requestId, async () => {
    const context = await loadVehicleVisitQuickAddContext(input.entryId);
    requireAction(context, "note");
    return appendVehicleVisitNote(input);
  });
}
