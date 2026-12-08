// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { buildVehicleEntryHtml } from "@/lib/vehicleEntryService";
import { collectVisitAttachments } from "@/lib/vehicleVisitAttachments";

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8").replace(/\r\n/g, "\n");

describe("vehicle entry receipt contract", () => {
  it("defines non-destructive vehicle entry migration objects", () => {
    const sql = read("supabase/migrations/20260725173000_vehicle_entry_receipt.sql");
    expect(sql).toContain("create table if not exists public.vehicle_entries");
    expect(sql).toContain("create table if not exists public.vehicle_entry_damage_marks");
    expect(sql).toContain("create table if not exists public.vehicle_entry_documents");
    expect(sql).toContain("create table if not exists public.vehicle_entry_signatures");
    expect(sql).toContain("create table if not exists public.vehicle_entry_audit_logs");
    expect(sql).toContain("create or replace function public.next_vehicle_entry_number");
    expect(sql).toContain("alter table public.vehicle_media");
    expect(sql).toContain("add column if not exists vehicle_entry_id");
    expect(sql.toLowerCase()).not.toContain("drop table");
    expect(sql.toLowerCase()).not.toContain("delete from public.insurance_claims");
    expect(sql.toLowerCase()).not.toContain("delete from public.job_orders");
  });

  it("registers vehicle entry routes and sidebar entry", () => {
    const app = read("src/App.tsx");
    const sidebar = read("src/components/AppSidebar.tsx");
    expect(app).toContain('import("./pages/vehicle-entry/VehicleEntryList")');
    expect(app).toContain('path="/vehicle-entry"');
    expect(app).toContain('path="/vehicle-entry/new"');
    expect(app).toContain('path="/vehicle-entry/:id"');
    expect(app).toContain('path="/vehicle-entry/:id/edit"');
    expect(sidebar).toContain('path: "/vehicle-entry"');
  });

  it("uses shared query keys and an atomic, verified intake save without identity prewrites", () => {
    const queryKeys = read("src/lib/queryKeys.ts");
    const service = read("src/lib/vehicleEntryService.ts");
    expect(queryKeys).toContain("vehicleEntries");
    expect(queryKeys).toContain('["vehicle_entries"]');
    const saveStart = service.indexOf("export async function saveVehicleEntry(");
    const saveBody = service.slice(saveStart, service.indexOf("export async function cancelVehicleEntry", saveStart));
    expect(saveStart).toBeGreaterThan(-1);
    expect(saveBody).toContain('rpc("save_vehicle_entry_intake"');
    expect(saveBody.match(/\.rpc\(/g)).toHaveLength(1);
    for (const field of ["p_entry_id", "p_expected_updated_at", "p_form", "p_technical", "p_technical_revision"]) expect(saveBody).toContain(field);
    expect(saveBody).toContain("result.entry.tenant_id !== tenantId");
    expect(saveBody).toContain("result.entry.id !== form.id");
    expect(saveBody).toContain("result.technical?.id");
    expect(saveBody).not.toContain("ensureVehicleForCustomer");
    expect(saveBody).not.toContain("ensureVehicleForVisit");
    expect(saveBody).not.toContain("saveDamageMarks(");
    expect(saveBody).not.toContain(".from(");
    const migrations = readdirSync(join(root, "supabase/migrations")).filter((name) => name.endsWith("_atomic_vehicle_intake_with_technical_declaration.sql"));
    expect(migrations).toHaveLength(1);
    const atomicSql = read(`supabase/migrations/${migrations[0]}`).toLowerCase();
    expect(atomicSql).toContain("save_vehicle_entry_intake");
    for (const table of ["vehicle_entries", "vehicle_entry_damage_marks", "vehicle_technical_declarations"]) expect(atomicSql).toContain(table);
    expect(atomicSql).toContain("for update");
    expect(atomicSql).toContain("vehicle_intake_vehicle_deleted");
    expect(service).toContain("uploadVehicleEntryFiles");
    expect(service).toContain("saveVehicleEntrySignature");
    expect(service).toContain("convertVehicleEntryToClaim");
    expect(service).toContain("createWorkOrderFromVehicleEntry");
    expect(service).toContain("softDeleteVehicleEntryMedia");
    expect(service).toContain("buildVehicleEntryHtml");
    expect(service).toContain("insurance_claims!vehicle_entries_insurance_claim_id_fkey");
    expect(service).toContain("job_orders!vehicle_entries_work_order_id_fkey");
    expect(service).not.toContain("localStorage");
  });

  it("registers claim vehicle entry with the shared sequence and an atomic duplicate guard", () => {
    const service = read("src/lib/vehicleEntryService.ts");
    const detail = read("src/pages/insurance/InsuranceClaimDetail.tsx");
    const guard = read("supabase/migrations/20260820120000_claim_vehicle_entry_duplicate_guard.sql");
    expect(service).toContain("ensureVehicleEntryForClaim");
    expect(service).toContain("getVehicleEntryByClaimId");
    expect(detail).toContain("handleRegisterVehicleEntry");
    expect(detail).toContain('vehicle_presence_status: "in_workshop"');
    expect(detail).toContain("فتح ملف المركبة");
    expect(detail).toContain("Open vehicle file");
    expect(detail).toContain('navigate(`/vehicle-entry/${vehicleEntryByClaimQuery.data.id}`)');
    expect(guard).toContain("pg_advisory_xact_lock");
    expect(guard).toContain("Vehicle entry already exists for this claim");
    expect(guard.toLowerCase()).not.toContain("delete from");
  });

  it("shows a dedicated archived handover paper after claim cancellation", () => {
    const detail = read("src/pages/insurance/InsuranceClaimDetail.tsx");
    const handover = read("src/lib/cancelledClaimVehicleHandover.ts");
    const upload = read("src/lib/uploadHtmlAsPdf.ts");
    expect(detail).toContain("ورقة تسليم المطالبة الملغاة");
    expect(detail).toContain('status === "cancelled" && showCancelledHandover');
    expect(detail).toContain('category: "cancelled_delivery_proof"');
    expect(handover).toContain("CANCELLED CLAIM VEHICLE HANDOVER");
    expect(handover).toContain("ولا يُعد فاتورة");
    expect(handover).toContain("height:296mm");
    expect(handover).toContain("page-break-inside:avoid");
    expect(handover).toContain("font-size:14pt");
    expect(handover).not.toContain("min-height:297mm");
    expect(upload).toContain('"cancelled_delivery_proof"');
  });

  it("keeps media in vehicle_media and exports real XLSX from the list", () => {
    const service = read("src/lib/vehicleEntryService.ts");
    const list = read("src/pages/vehicle-entry/VehicleEntryList.tsx");
    expect(service).toContain('.from("vehicle_media" as any)');
    expect(service).toContain("vehicle_entry_id");
    expect(service).toContain("onConflict: \"tenant_id,storage_bucket,storage_path\"");
    expect(service).toContain("resolveVehicleMediaUrls");
    expect(read("src/lib/vehicleMediaUrls.ts")).toContain("refreshSignedUrls");
    expect(service).toContain("public_url: null");
    expect(list).toContain('await import("xlsx")');
    expect(list).toContain("XLSX.writeFile");
    expect(list).not.toContain("exportRowsAsCsv");
  });

  it("supports interactive damage map and signatures in the form", () => {
    const form = read("src/pages/vehicle-entry/VehicleEntryForm.tsx");
    const controller = read("src/hooks/useVehicleEntryEditor.ts");
    const condition = read("src/components/vehicle-entry/VehicleEntryConditionStep.tsx");
    const review = read("src/components/vehicle-entry/VehicleEntryReviewStep.tsx");
    const drawing = read("src/components/vehicle-entry/VehicleEntryDrawingTools.tsx");
    expect(form).toContain("useVehicleEntryEditor");
    expect(form).toContain("<VehicleEntryConditionStep");
    expect(form).toContain("<VehicleEntryReviewStep");
    expect(condition).toContain("<DamageMap");
    expect(condition).toContain("onAdd={addDamageAt}");
    expect(drawing).toContain("function DamageMap");
    expect(drawing).toContain("onPointerDown");
    expect(drawing).toContain("onKeyDown");
    expect(drawing).toContain("function SignaturePad");
    expect(drawing).toContain('toDataURL("image/png")');
    expect(review).toContain('handleSignature("delivered_by", dataUrl)');
    expect(review).toContain('handleSignature("receiver", dataUrl)');
    expect(controller).toContain("saveVehicleEntrySignature");
    expect(controller).toContain("uploadVehicleEntryFiles");
  });

  it("keeps vehicle entry officer, delivery source, staged photos, and editable declaration cloud-backed", () => {
    const form = read("src/components/vehicle-entry/VehicleEntryIdentityStep.tsx");
    const review = read("src/components/vehicle-entry/VehicleEntryReviewStep.tsx");
    const controller = read("src/hooks/useVehicleEntryEditor.ts");
    const service = read("src/lib/vehicleEntryService.ts");
    expect(form).toContain("InsuranceCompanyAutocomplete");
    expect(controller).toContain("useInsuranceEmployees");
    expect(form).toContain('type: "owner"');
    expect(form).toContain('type: "driver"');
    expect(form).toContain('type: "tow"');
    expect(form).toContain("chooseDeliveredBy(type)");
    expect(form).toContain('key: "customerBrought"');
    expect(review).toContain("ENTRY_PHOTO_SLOTS");
    expect(review).toContain("pendingPhotos");
    expect(review).toContain("stageEntryPhoto(activePhotoCategory");
    expect(review).toContain("removePendingPhoto(slot.key)");
    expect(review).toContain("vehicleIntakeWizard.views.stagedPhotos");
    expect(review).toContain("form.declaration_ar");
    expect(review).toContain("form.declaration_en");
    expect(review).toContain("additionalPhotos");
    expect(review).toContain("documents");
    expect(service).toContain("declaration_ar: cleanText(form.declaration_ar)");
    expect(service).toContain("declaration_en: cleanText(form.declaration_en)");
  });

  it("prints a real barcode, categorized entry photos, and highlighted identity fields without removed accident fields", () => {
    const service = read("src/lib/vehicleEntryService.ts");
    const currentTemplate = service.slice(service.indexOf("export function buildVehicleEntryHtml(entry"));
    expect(service).toContain('import JsBarcode from "jsbarcode"');
    expect(currentTemplate).toContain("buildVehicleEntryBarcode");
    expect(currentTemplate).toContain("front_view");
    expect(currentTemplate).toContain("main_damage");
    expect(currentTemplate).toContain("/assets/vehicle-damage-map.png");
    expect(currentTemplate).toContain("damage-map-image");
    expect(currentTemplate).toContain("damage-map-stage");
    expect(currentTemplate).toContain("deliveryType === \"tow\"");
    expect(currentTemplate).toContain("اسم السائق Driver Name");
    expect(currentTemplate).toContain("important-value");
    expect(currentTemplate).toContain("رقم أمر الإصلاح Repair Order No.");
    expect(currentTemplate).not.toContain("نوع الوقود Fuel Type");
    expect(currentTemplate).not.toContain("تاريخ الحادث Accident Date");
    expect(currentTemplate).not.toContain("مكان الحادث Accident Location");
    expect(currentTemplate).not.toContain("نوع الحادث Accident Type");
  });

  it("reads the canonical vehicle entry aliases in detail and uses resolved media URLs", () => {
    const detail = read("src/pages/vehicle-entry/VehicleEntryDetail.tsx");
    expect(detail).toContain("entry.customer || entry.customers");
    expect(detail).toContain("entry.vehicle || entry.vehicles");
    expect(detail).toContain("entry.delivered_by || entry.delivered_by_snapshot");
    expect(detail).toContain("<VehicleVisitCondition entry={entry}");
    expect(detail).toContain("<VehicleVisitAttachments entryId={entry.id}");
    const sections = read("src/components/vehicle-entry/VehicleVisitDetailSections.tsx");
    expect(sections).toContain("entry.damage_marks ?? entry.vehicle_entry_damage_marks");
    const files = collectVisitAttachments({ vehicle_media: [{ id: "media-1", media_type: "image", url: "https://resolved.example/file", public_url: "https://stale.example/file" }] }, { documents: [], documentFiles: [] });
    expect(files.intake).toHaveLength(1);
    expect(files.intake[0].url).toBe("https://resolved.example/file");
  });

  it("renders the entry barcode and the saved declaration into print HTML", () => {
    const html = buildVehicleEntryHtml({
      entry_number: "ENT-2026-00058",
      arrival_date: "2026-08-22",
      arrival_time: "10:30",
      customer_snapshot: { name: "Test Owner", phone: "90000000" },
      vehicle_snapshot: { plate_number: "12345", plate_letters: "A", make: "Toyota", vin: "VIN123", highlight_color: "#dc2626" },
      insurance_snapshot: {},
      delivered_by: { full_name: "Test Owner", delivery_type: "owner" },
      vehicle_condition: {},
      vehicle_contents: {},
      damage_marks: [],
      vehicle_media: [],
      vehicle_entry_signatures: [],
      declaration_ar: "إقرار مخصص محفوظ",
      declaration_en: "Saved custom declaration",
    }, "ar");
    expect(html).toContain("<svg");
    expect(html).toContain("ENT-2026-00058");
    expect(html).toContain("إقرار مخصص محفوظ");
    expect(html).toContain("Saved custom declaration");
  });

  it("allows issuing an intake form for paper signing without inventing electronic signatures", () => {
    const service = read("src/lib/vehicleEntryService.ts");
    const saveStart = service.indexOf("export async function saveVehicleEntry");
    const saveBody = service.slice(saveStart, service.indexOf("export async function cancelVehicleEntry", saveStart));
    const issueStart = service.indexOf("export async function issueVehicleEntry");
    const issueBody = service.slice(issueStart, service.indexOf("async function insertVehicleEntryAudit"));
    expect(saveBody).not.toContain("assertVehicleEntryCanBeIssued");
    expect(issueBody).not.toContain("vehicle_entry_signatures");
    expect(issueBody).toContain('status: "Issued"');
    expect(issueBody).toContain('.is("deleted_at", null)');
    const review = read("src/components/vehicle-entry/VehicleEntryReviewStep.tsx");
    expect(review).toContain('t("vehicleIntakeWizard.paperSignature")');
    expect(review).toContain("disabled={!form.id || editor.hasDraftChanges");
  });

  it("supports a secure one-time customer signature page backed by the canonical entry signature", () => {
    const migration = read("supabase/migrations/20260912170000_vehicle_entry_customer_signature.sql");
    const app = read("src/App.tsx");
    const publicPage = read("src/pages/public/VehicleEntrySignPage.tsx");
    const detail = read("src/pages/vehicle-entry/VehicleEntryDetail.tsx");
    const service = read("src/lib/vehicleEntryService.ts");
    const realtime = read("src/hooks/useRealtimeSync.ts");

    expect(migration).toContain("create table if not exists public.vehicle_entry_signature_links");
    expect(migration).toContain("enable row level security");
    expect(migration).toContain("create_vehicle_entry_signature_link");
    expect(migration).toContain("get_vehicle_entry_for_customer_signature");
    expect(migration).toContain("submit_vehicle_entry_customer_signature");
    expect(migration).toContain("signature_role = 'delivered_by'");
    expect(migration).toContain("for update");
    expect(migration).toContain("consent_version");
    expect(migration).toContain("declaration_ar_snapshot");
    expect(migration).toContain("grant execute on function public.submit_vehicle_entry_customer_signature");
    expect(migration.toLowerCase()).not.toContain("delete from public.vehicle_entries");
    expect(migration.toLowerCase()).not.toContain("drop table");

    expect(app).toContain('import("./pages/public/VehicleEntrySignPage")');
    expect(app).toContain('path="/vehicle-entry/sign/:token"');
    expect(publicPage).toContain("LegacyUnifiedPortalRedirect");
    expect(publicPage).not.toContain("get_vehicle_entry_for_customer_signature");
    expect(read("src/lib/unifiedVehiclePortal.ts")).toContain("customer_vehicle_portal_sign");
    expect(read("src/components/LegacyUnifiedPortalRedirect.tsx")).toContain("customer_vehicle_portal_resolve");
    expect(detail).toContain("<VehicleCustomerPortalPanel");
    expect(service).toContain("createVehicleEntryCustomerSignatureLink");
    const signatureQueryKeys = JSON.parse(`[${realtime.match(/vehicle_entry_signatures:\s*\[([^\]]*)\]/)?.[1] || ""}]`);
    expect(signatureQueryKeys).toEqual(expect.arrayContaining([
      "vehicle_entries", "vehicle_360", "vehicle-intake-receipts", "intake-receipt-history",
    ]));
  });

  it("keeps media storage scoped and legacy public routes free of bearer media loaders", () => {
    const publicPage = read("src/pages/public/VehicleEntrySignPage.tsx");
    const mediaFunction = read("supabase/functions/vehicle-entry-signature-media/handler.ts");
    const config = read("supabase/config.toml");

    expect(publicPage).toContain("LegacyUnifiedPortalRedirect");
    expect(publicPage).not.toContain("loadVehicleSignatureMedia");
    expect(read("src/lib/vehicleSignatureMedia.ts")).toContain('supabase.functions.invoke("vehicle-entry-signature-media"');
    expect(read("supabase/functions/vehicle-entry-signature-media/index.ts")).toContain("Deno.serve(createSignatureMediaHandler");
    expect(mediaFunction).toContain('admin.rpc("customer_vehicle_portal_media_scope"');
    expect(mediaFunction).toContain("body?.portal_token");
    expect(mediaFunction).toContain("body?.portal_session");
    expect(mediaFunction).not.toContain('.from("vehicle_entry_signature_links")');
    expect(mediaFunction).toContain('.from("vehicle_media")');
    expect(mediaFunction).toContain('.eq("media_type", "image")');
    expect(mediaFunction).toContain('.is("deleted_at", null)');
    expect(mediaFunction).toContain("createSignedUrl(path, 60)");
    expect(mediaFunction).toContain("path.startsWith(`${tenantId}/vehicle-entry/${entryId}/`)");
    expect(mediaFunction).not.toContain('"Access-Control-Allow-Origin": "*"');
    expect(config).toContain("[functions.vehicle-entry-signature-media]\nverify_jwt = false");
  });
});
