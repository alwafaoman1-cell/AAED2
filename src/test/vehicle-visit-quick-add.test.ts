import { beforeEach, describe, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ from: vi.fn(), auth: vi.fn(), tenant: vi.fn(), entry: vi.fn(), settings: vi.fn(), review: vi.fn(),
  order: vi.fn(), part: vi.fn(), expense: vi.fn(), expenses: vi.fn(), categories: vi.fn(), voucher: vi.fn(), photos: vi.fn(), note: vi.fn(), notes: vi.fn(), register: vi.fn(), link: vi.fn(), download: vi.fn(), queries: [] as Array<{ table: string; calls: Array<[string, ...unknown[]]> }> }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: api.from, auth: { getUser: api.auth }, storage: { from: () => ({ download: api.download }) } } }));
vi.mock("@/lib/cloud/createCloudStore", () => ({ getCurrentTenantId: api.tenant }));
vi.mock("@/lib/cloudSettings", () => ({ readCloudSettingFresh: api.settings }));
vi.mock("@/lib/vehicleEntryService", () => ({ getVehicleEntry: api.entry, uploadVehicleEntryFiles: api.photos }));
vi.mock("@/lib/vehicleReviewVisit", () => ({ getReviewVisitContext: api.review, isVehicleReviewVisit: (entry: any) => Boolean(entry.vehicle_condition?.review_return) }));
vi.mock("@/lib/workOrdersStore", () => ({ fetchWorkOrderFromCloudByIdentifier: api.order, addNeededPartToOrder: api.part }));
vi.mock("@/lib/expensesStore", () => ({ expensesStore: { add: api.expense }, fetchExpensesForWorkOrder: api.expenses }));
vi.mock("@/lib/expenses/expenseClassificationService", () => ({ listExpenseCategories: api.categories }));
vi.mock("@/lib/expenseVoucherNumbering", () => ({ nextExpenseVoucherNumber: api.voucher }));
vi.mock("@/lib/vehicleVisitNotes", () => ({ appendVehicleVisitNote: api.note, listVehicleVisitNotes: api.notes }));
vi.mock("@/lib/documentExtraction/persistence", () => ({ registerDocumentFile: api.register, linkDocumentFile: api.link }));
import { loadVehicleVisitQuickAddContext, loadVehicleVisitQuickAddRecords, saveVisitQuickAddExpense, saveVisitQuickAddNote,
  saveVisitQuickAddPart, saveVisitQuickAddPhotos } from "@/lib/vehicleVisitQuickAdd";
const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const tenant = id(1), entryId = id(2), customer = id(3), vehicle = id(4), claimId = id(5), orderId = id(6), actor = id(7), requestId = id(8);
const clone = <T,>(value: T): T => structuredClone(value);
let profile: any, entry: any, claim: any, rawOrder: any, order: any, overrides: any, expenses: Map<string, any>;
let documents: Map<string, any>, links: Map<string, any>, objects: Map<string, Blob>, hideFile: boolean, hideLink: boolean;
const image = (name = "car.jpg", extraByte = 0) => new File([new Uint8Array([0xff, 0xd8, 0xff, extraByte])], name, { type: "image/jpeg" });
const categories = [
  { id: id(10), level: 1, name_ar: "قسم", name_en: "Department", code: "D", expense_scope: "work_order", is_active: true },
  { id: id(11), level: 2, parent_id: id(10), name_ar: "تصنيف", name_en: "Category", code: "C", expense_scope: "work_order", is_active: true },
];
const expenseInput = () => ({ entryId, requestId, date: "2026-11-26", amount: 12.5, departmentId: id(10), categoryId: id(11), cashboxId: id(12), paymentMethod: "cash" as const, description: "Alignment" });
function query(table: string) {
  const calls: Array<[string, ...unknown[]]> = []; api.queries.push({ table, calls });
  const q: any = { then: (resolve: (value: unknown) => unknown) => {
    const eq = (column: string) => calls.find(call => call[0] === "eq" && call[1] === column)?.[2];
    const data = table === "profiles" ? profile : table === "insurance_claims" ? claim : table === "job_orders" ? rawOrder
      : table === "expenses" ? expenses.get(String(eq("id"))) || null : table === "vehicle_media" ? []
        : table === "document_files" ? hideFile ? null : documents.get(String(eq("id"))) || null
          : table === "document_links" ? eq("file_id") ? hideLink ? null : links.get(`${eq("file_id")}:${eq("entity_type")}:${eq("entity_id")}`) || null : [] : null;
    return Promise.resolve(resolve({ data: clone(data), error: null }));
  } };
  for (const method of ["select", "eq", "is", "in", "maybeSingle", "order", "limit"]) q[method] = (...args: unknown[]) => { calls.push([method, ...args]); return q; };
  for (const method of ["insert", "update", "upsert", "delete"]) q[method] = () => { throw new Error(`Unexpected direct ${table} mutation`); };
  return q;
}
beforeEach(() => {
  vi.clearAllMocks(); api.queries = []; expenses = new Map(); documents = new Map(); links = new Map(); objects = new Map(); hideFile = false; hideLink = false; overrides = {};
  profile = { user_id: actor, tenant_id: tenant, role: "manager", account_status: "active", disabled_at: null };
  entry = { id: entryId, tenant_id: tenant, customer_id: customer, vehicle_id: vehicle, insurance_claim_id: claimId, work_order_id: orderId };
  claim = { id: claimId, tenant_id: tenant, customer_id: customer, vehicle_id: vehicle };
  rawOrder = { id: orderId, tenant_id: tenant, customer_id: customer, vehicle_id: vehicle, vehicle_entry_id: entryId, claim_id: claimId, work_order_type: "insurance", parts_needed: [] };
  order = { id: "WO-100", displayNumber: "WO-100", cloudId: orderId, vehicleId: vehicle, customerId: customer, claimId, partsNeeded: [], plate: "123 A", vehicleType: "Honda", model: "Accord" };
  api.from.mockImplementation(query); api.auth.mockImplementation(async () => ({ data: { user: { id: actor } }, error: null })); api.tenant.mockResolvedValue(tenant);
  api.entry.mockImplementation(async () => clone(entry)); api.order.mockImplementation(async () => clone(order));
  api.settings.mockImplementation(async (key: string) => key === "alwafa_roles_perms_v1" ? overrides : key === "alwafa_employee_cashboxes_v1" ? [{ id: id(12), active: true, cashboxName: "Main" }] : {});
  api.categories.mockResolvedValue(categories); api.expenses.mockResolvedValue([]); api.notes.mockResolvedValue([]); api.review.mockResolvedValue(null); api.voucher.mockResolvedValue("PAY-2026-1");
  api.part.mockImplementation(async (_orderId, part) => { rawOrder.parts_needed.push(clone(part)); order.partsNeeded.push(clone(part)); return part; });
  api.expense.mockImplementation(async item => {
    const row = { id: item.id, tenant_id: tenant, voucher_number: item.voucherNumber, work_order_id: item.canonicalWorkOrderId, amount: item.amount, date: item.date,
      department_id: item.departmentId, expense_category_id: item.expenseCategoryId, subcategory_id: item.subcategoryId || null, cashbox_id: item.cashboxId, payment_method: item.paymentMethod,
      description: item.description, vehicle_id: item.vehicleId, customer_id: item.customerId, claim_id: item.claimId || null, attachments: item.photo ? [{ url: item.photo }] : [] };
    expenses.set(item.id, row); return item;
  });
  api.photos.mockResolvedValue([{ id: id(15) }]); api.note.mockResolvedValue({ id: requestId, body: "Operational note" });
  api.register.mockImplementation(async input => {
    const prior = [...documents.values()].find(row => row.sha256 === input.sha256);
    if (prior) return { id: prior.id, storagePath: prior.storage_path };
    const fileId = id(100 + documents.size); const path = `${input.tenantId}/operational/${input.sha256}.jpg`;
    documents.set(fileId, { id: fileId, tenant_id: input.tenantId, sha256: input.sha256, mime_type: input.mimeType, byte_size: input.file.size, access_scope: input.scope,
      storage_bucket: "temo-documents", storage_path: path });
    objects.set(path, new Blob([await input.file.arrayBuffer()], { type: input.mimeType }));
    return { id: fileId, storagePath: path };
  });
  api.link.mockImplementation(async input => { links.set(`${input.fileId}:${input.entityType}:${input.entityId}`, { tenant_id: input.tenantId, file_id: input.fileId, entity_type: input.entityType, entity_id: input.entityId, removed_at: null }); });
  api.download.mockImplementation(async path => ({ data: objects.get(path), error: null }));
});
describe("visit quick-add fresh authority and confirmed links", () => {
  it("uses real order identity and never writes while opening context", async () => {
    const context = await loadVehicleVisitQuickAddContext(entryId);
    expect(context.orderId).toBe(orderId); expect(context.permissions.expense).toBe(true); expect(api.order).toHaveBeenCalledWith(orderId);
    expect(api.expense).not.toHaveBeenCalled(); expect(api.part).not.toHaveBeenCalled(); expect(api.settings).toHaveBeenCalledWith("alwafa_roles_perms_v1", {}, { requireConfirmed: true });
  });
  it("keeps claim-only visits usable for notes/photos without creating an order", async () => {
    entry.work_order_id = null; entry.work_order = rawOrder;
    const context = await loadVehicleVisitQuickAddContext(entryId);
    expect(context.orderId).toBeNull(); expect(context.permissions).toEqual({ photos: true, note: true, part: false, expense: false });
    await expect(saveVisitQuickAddPart({ entryId, requestId, name: "Filter", quantity: 1 })).rejects.toMatchObject({ code: "ORDER_REQUIRED" });
    await expect(saveVisitQuickAddExpense(expenseInput())).rejects.toMatchObject({ code: "ORDER_REQUIRED" });
    await saveVisitQuickAddNote({ entryId, requestId, body: "Operational note" });
    expect(api.note).toHaveBeenCalledOnce(); expect(api.order).not.toHaveBeenCalled(); expect(api.expense).not.toHaveBeenCalled();
  });
  it.each(["tenant", "vehicle", "customer", "claim", "channel", "backlink"])("refuses conflicting %s relationships", async field => {
    if (field === "tenant") rawOrder.tenant_id = id(99);
    if (field === "vehicle") rawOrder.vehicle_id = id(99);
    if (field === "customer") rawOrder.customer_id = id(99);
    if (field === "claim") rawOrder.claim_id = id(99);
    if (field === "channel") rawOrder.work_order_type = "cash";
    if (field === "backlink") rawOrder.vehicle_entry_id = id(99);
    await expect(saveVisitQuickAddPart({ entryId, requestId, name: "Filter", quantity: 1 })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(api.part).not.toHaveBeenCalled();
  });
  it("uses canonical review context for the original order without rewriting its backlink", async () => {
    entry.work_order_id = null; entry.insurance_claim_id = null; entry.vehicle_condition = { review_return: { source_entry_id: id(20), source_handover_id: id(21) } };
    rawOrder.vehicle_entry_id = id(20);
    api.review.mockResolvedValue({ source_entry_id: id(20), source_handover_id: id(21), source_claim_id: claimId, source_work_order_id: orderId });
    const context = await loadVehicleVisitQuickAddContext(entryId);
    expect(context.orderId).toBe(orderId); expect(rawOrder.vehicle_entry_id).toBe(id(20));
  });
  it("blocks inactive, switched tenant and newly removed grants", async () => {
    profile.account_status = "disabled"; await expect(loadVehicleVisitQuickAddContext(entryId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    profile.account_status = "active"; api.tenant.mockResolvedValue(id(99)); await expect(loadVehicleVisitQuickAddContext(entryId)).rejects.toMatchObject({ code: "STALE" });
    api.tenant.mockResolvedValue(tenant); overrides = { "Expenses::Add/Edit/Delete": { manager: "N" } };
    await expect(saveVisitQuickAddExpense(expenseInput())).rejects.toMatchObject({ code: "FORBIDDEN" }); expect(api.expense).not.toHaveBeenCalled();
  });
  it("does not load finance records for a technician", async () => {
    profile.role = "technician"; const records = await loadVehicleVisitQuickAddRecords(entryId, "finance");
    expect(records.context.permissions.expense).toBe(false); expect(api.expenses).not.toHaveBeenCalled();
  });
  it("uses only persisted parts in cloud-labelled lists, omitting a local optimistic overlay", async () => {
    order.partsNeeded = [{ id: "local", name: "Unsaved overlay", quantity: 2 }];
    const records = await loadVehicleVisitQuickAddRecords(entryId, "part"); expect(records.parts).toEqual([]);
  });
});
describe("canonical persistence, retry IDs and separate readback", () => {
  it("confirms a required part in both the primary row and canonical reader; retries return same part", async () => {
    const input = { entryId, requestId, name: " Filter ", quantity: 2, notes: " OEM " };
    const saved = await saveVisitQuickAddPart(input); expect(saved).toMatchObject({ id: requestId, name: "Filter", quantity: 2, notes: "OEM" });
    await saveVisitQuickAddPart(input); expect(api.part).toHaveBeenCalledOnce(); expect(rawOrder.parts_needed).toHaveLength(1);
  });
  it("does not treat a cache-only part as saved", async () => {
    api.part.mockImplementation(async (_orderId, part) => { order.partsNeeded.push(part); return part; });
    await expect(saveVisitQuickAddPart({ entryId, requestId, name: "Filter", quantity: 1 })).rejects.toMatchObject({ code: "UNCONFIRMED" });
  });
  it("recovers a persisted part with failed mirror read without appending twice", async () => {
    api.part.mockImplementation(async (_orderId, part) => { rawOrder.parts_needed.push(clone(part)); return part; });
    const input = { entryId, requestId, name: "Filter", quantity: 1 };
    await expect(saveVisitQuickAddPart(input)).rejects.toMatchObject({ code: "UNCONFIRMED" });
    order.partsNeeded = clone(rawOrder.parts_needed);
    await saveVisitQuickAddPart(input); expect(api.part).toHaveBeenCalledOnce();
  });
  it("refuses reused IDs with different part content", async () => {
    await saveVisitQuickAddPart({ entryId, requestId, name: "Filter", quantity: 1 });
    await expect(saveVisitQuickAddPart({ entryId, requestId, name: "Other", quantity: 1 })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(api.part).toHaveBeenCalledOnce();
  });
  it("saves exactly one canonical expense with explicit claim, vehicle and order FKs", async () => {
    const input = expenseInput(); await saveVisitQuickAddExpense(input); await saveVisitQuickAddExpense(input);
    expect(api.expense).toHaveBeenCalledOnce(); expect(api.voucher).toHaveBeenCalledOnce();
    expect(api.expense).toHaveBeenCalledWith(expect.objectContaining({ id: requestId, canonicalWorkOrderId: orderId, linkedWorkOrderId: orderId, sourceWorkOrderId: orderId, claimId, sourceClaimId: claimId, vehicleId: vehicle, customerId: customer }));
    expect(expenses.size).toBe(1);
  });
  it("does not announce an expense whose RETURNING result was never readable", async () => {
    api.expense.mockResolvedValue({ id: requestId });
    await expect(saveVisitQuickAddExpense(expenseInput())).rejects.toMatchObject({ code: "UNCONFIRMED" });
  });
  it("rejects an unpersisted or wrong expense FK and does not recreate it on retry", async () => {
    await saveVisitQuickAddExpense(expenseInput()); expenses.get(requestId).work_order_id = id(99);
    await expect(saveVisitQuickAddExpense(expenseInput())).rejects.toMatchObject({ code: "CONFLICT" }); expect(api.expense).toHaveBeenCalledOnce();
  });
  it("preserves cash accounting separation", async () => {
    entry.insurance_claim_id = null; rawOrder.claim_id = null; rawOrder.work_order_type = "cash"; order.claimId = undefined;
    await saveVisitQuickAddExpense(expenseInput());
    expect(api.expense).toHaveBeenCalledWith(expect.objectContaining({ claimId: undefined, sourceClaimId: undefined }));
  });
  it("retains duplicate validation errors without a second write or balance adjustment", async () => {
    api.expense.mockRejectedValue(new Error("EXPENSE_DUPLICATE_EXACT"));
    await expect(saveVisitQuickAddExpense(expenseInput())).rejects.toThrow("EXPENSE_DUPLICATE_EXACT"); expect(expenses.size).toBe(0);
  });
  it("validates active category/cashbox tree and real dates before reserving a voucher", async () => {
    await expect(saveVisitQuickAddExpense({ ...expenseInput(), categoryId: id(99) })).rejects.toMatchObject({ code: "INVALID" });
    await expect(saveVisitQuickAddExpense({ ...expenseInput(), date: "2026-02-30" })).rejects.toMatchObject({ code: "INVALID" }); expect(api.voucher).not.toHaveBeenCalled();
  });
  it("uses the operational document engine and the same file for every confirmed relation", async () => {
    const files = [image()]; const onProgress = vi.fn();
    entry.intake_revision = 4; entry.signature = "previous signature"; entry.receipt = { status: "used" }; const previous = clone(entry);
    await saveVisitQuickAddPhotos({ entryId, requestId, files, onProgress });
    expect(api.photos).not.toHaveBeenCalled(); expect(api.register).toHaveBeenCalledWith(expect.objectContaining({ tenantId: tenant, scope: "operational", mimeType: "image/jpeg" }));
    expect(api.link.mock.calls.map(([input]) => [input.entityType, input.entityId])).toEqual([["vehicle_entry", entryId], ["claim", claimId], ["work_order", orderId]]);
    expect(new Set(api.link.mock.calls.map(([input]) => input.fileId)).size).toBe(1); expect(entry).toEqual(previous);
    expect(onProgress.mock.calls.at(-1)?.[0]).toMatchObject({ phase: "confirmed", completedFiles: 1 });
    await expect(saveVisitQuickAddPhotos({ entryId, requestId, files: [new File(["pdf"], "doc.pdf", { type: "application/pdf" })] })).rejects.toMatchObject({ code: "INVALID" });
  });
  it("validates all photo contents before writing and respects document engine role restrictions", async () => {
    await expect(saveVisitQuickAddPhotos({ entryId, requestId, files: [image(), new File(["<svg>"], "unsafe.svg", { type: "image/svg+xml" })] })).rejects.toMatchObject({ name: "DocumentFileError" });
    expect(api.register).not.toHaveBeenCalled(); profile.role = "technician";
    await expect(saveVisitQuickAddPhotos({ entryId, requestId, files: [image()] })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("requires file bytes and every persisted entity link before reporting a photo saved", async () => {
    hideLink = true; const progress = vi.fn();
    await expect(saveVisitQuickAddPhotos({ entryId, requestId, files: [image()], onProgress: progress })).rejects.toMatchObject({ code: "UNCONFIRMED" });
    expect(progress.mock.calls.some(([event]) => event.phase === "confirmed")).toBe(false);
    hideLink = false; const path = [...objects.keys()][0]; objects.set(path, new Blob(["wrong bytes"]));
    await expect(saveVisitQuickAddPhotos({ entryId, requestId, files: [image()] })).rejects.toMatchObject({ code: "UNCONFIRMED" });
  });
  it("recovers partial operational photo uploads by hash without duplicate files or links", async () => {
    const register = api.register.getMockImplementation()!; api.register.mockImplementationOnce(register).mockRejectedValueOnce(new Error("Upload network error"));
    const files = [image(), image("rear.jpg", 1)]; const onProgress = vi.fn();
    await expect(saveVisitQuickAddPhotos({ entryId, requestId, files, onProgress })).rejects.toThrow("Upload network error");
    expect(documents.size).toBe(1); expect(onProgress.mock.calls.at(-1)?.[0]).toMatchObject({ phase: "error", completedFiles: 1 });
    await saveVisitQuickAddPhotos({ entryId, requestId, files }); expect(documents.size).toBe(2); expect(objects.size).toBe(2); expect(links.size).toBe(6);
  });
  it("supports operational photos on claim-only visits and saves upload notes separately", async () => {
    entry.work_order_id = null;
    await saveVisitQuickAddPhotos({ entryId, requestId, files: [image()], notes: "Photo upload note" });
    expect(api.link.mock.calls.map(([input]) => input.entityType)).toEqual(["vehicle_entry", "claim"]);
    expect(api.note).toHaveBeenCalledWith({ entryId, requestId, body: "Photo upload note" }); expect(api.part).not.toHaveBeenCalled();
  });
  it("refuses changed visit relationships during Storage verification before linking old targets", async () => {
    const download = api.download.getMockImplementation()!;
    api.download.mockImplementationOnce(async path => {
      const result = await download(path);
      entry.work_order_id = null; entry.insurance_claim_id = null;
      return result;
    });
    const onProgress = vi.fn();
    await expect(saveVisitQuickAddPhotos({ entryId, requestId, files: [image()], onProgress })).rejects.toMatchObject({ code: "STALE" });
    expect(api.link).not.toHaveBeenCalled(); expect(onProgress.mock.calls.some(([event]) => event.phase === "confirmed")).toBe(false);
  });
  it("refuses a success acknowledgement when linkage changes after the last link read", async () => {
    const link = api.link.getMockImplementation()!;
    api.link.mockImplementation(async input => { await link(input); if (input.entityType === "work_order") { entry.work_order_id = null; entry.insurance_claim_id = null; } });
    const onProgress = vi.fn();
    await expect(saveVisitQuickAddPhotos({ entryId, requestId, files: [image()], onProgress })).rejects.toMatchObject({ code: "STALE" });
    expect(onProgress.mock.calls.some(([event]) => event.phase === "confirmed")).toBe(false);
  });
  it("checks full relationships again after saving an upload caption", async () => {
    api.note.mockImplementationOnce(async () => { entry.work_order_id = null; entry.insurance_claim_id = null; return {}; });
    await expect(saveVisitQuickAddPhotos({ entryId, requestId, files: [image()], notes: "Caption" })).rejects.toMatchObject({ code: "STALE" });
  });
  it("prevents simultaneous submissions of the same request", async () => {
    let finish!: () => void; const register = api.register.getMockImplementation()!;
    api.register.mockImplementationOnce(async input => { await new Promise<void>(resolve => { finish = resolve; }); return register(input); });
    const input = { entryId, requestId, files: [image()] };
    const first = saveVisitQuickAddPhotos(input); await vi.waitFor(() => expect(api.register).toHaveBeenCalled());
    await expect(saveVisitQuickAddPhotos(input)).rejects.toMatchObject({ code: "BUSY" }); finish(); await first; expect(api.register).toHaveBeenCalledOnce();
  });
});
