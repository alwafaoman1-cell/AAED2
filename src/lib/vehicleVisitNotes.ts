import { supabase } from "@/integrations/supabase/client";
import { getCurrentTenantId } from "@/lib/cloud/createCloudStore";
import { isUuid } from "@/lib/uuid";
import { hasConfirmedVehicleEntryWorkOrderLink } from "@/lib/vehicleEntryWorkOrderLink";

export const VEHICLE_VISIT_NOTE_ACTION = "vehicle_visit.staff_note_added";
const STAFF = ["admin", "manager", "insurance", "supervisor", "technician"];
const COLUMNS = "id,tenant_id,vehicle_entry_id,user_id,action,new_value,created_at";
type Row = Record<string, any>;
export interface VehicleVisitNote {
  id: string;
  entryId: string;
  body: string;
  actorId: string;
  createdAt: string;
  entryNumber?: string;
}

async function authority() {
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new Error("VISIT_NOTE_FORBIDDEN");
  const profile = await supabase.from("profiles").select("user_id,tenant_id,role,account_status,disabled_at")
    .eq("user_id", data.user.id).maybeSingle();
  if (profile.error) throw profile.error;
  const row = profile.data;
  if (!row || row.user_id !== data.user.id || !row.tenant_id || row.account_status !== "active"
    || row.disabled_at != null || !STAFF.includes(row.role)) throw new Error("VISIT_NOTE_FORBIDDEN");
  if (await getCurrentTenantId() !== row.tenant_id) throw new Error("VISIT_NOTE_STALE_SESSION");
  return { tenantId: row.tenant_id, actorId: row.user_id };
}

async function readEntry(entryId: string, tenantId: string) {
  if (!isUuid(entryId)) throw new Error("VISIT_NOTE_ENTRY_REQUIRED");
  const result = await supabase.from("vehicle_entries" as any).select("id,tenant_id,entry_number")
    .eq("tenant_id", tenantId).eq("id", entryId).is("deleted_at", null).maybeSingle();
  if (result.error) throw result.error;
  const row = result.data as Row | null;
  if (!row || row.id !== entryId || row.tenant_id !== tenantId) throw new Error("VISIT_NOTE_ENTRY_REQUIRED");
  return row;
}

function project(row: Row): VehicleVisitNote {
  return { id: row.id, entryId: row.vehicle_entry_id, body: row.new_value.body,
    actorId: row.user_id, createdAt: row.created_at };
}

function matches(row: Row, expected: { id: string; tenantId: string; entryId: string; actorId: string; body: string }) {
  return row.id === expected.id && row.tenant_id === expected.tenantId && row.vehicle_entry_id === expected.entryId
    && row.user_id === expected.actorId && row.action === VEHICLE_VISIT_NOTE_ACTION
    && row.new_value?.body === expected.body && row.new_value?.schemaVersion === 1 && Boolean(row.created_at);
}

/** Operational notes live in their own append-only audit events. Signed intake
 * notes, claim/LPO notes and financial records are never rewritten. */
export async function appendVehicleVisitNote(input: { entryId: string; body: string; requestId: string }): Promise<VehicleVisitNote> {
  const body = input.body.trim();
  if (!body || body.length > 4000 || !isUuid(input.requestId)) throw new Error("VISIT_NOTE_INVALID");
  const actor = await authority();
  await readEntry(input.entryId, actor.tenantId);
  const expected = { id: input.requestId, entryId: input.entryId, body, ...actor };
  const readSaved = async () => {
    const result = await supabase.from("vehicle_entry_audit_logs" as any).select(COLUMNS)
      .eq("tenant_id", actor.tenantId).eq("id", input.requestId).maybeSingle();
    if (result.error) throw result.error;
    const row = result.data as Row | null;
    if (row && !matches(row, expected)) throw new Error("VISIT_NOTE_REQUEST_CONFLICT");
    return row;
  };
  // A lost network response can leave an already saved operation. Reuse the
  // operation UUID; never update an audit event or insert a second note.
  const prior = await readSaved();
  if (prior) return project(prior);
  const latest = await authority();
  if (latest.actorId !== actor.actorId || latest.tenantId !== actor.tenantId) throw new Error("VISIT_NOTE_STALE_SESSION");
  await readEntry(input.entryId, actor.tenantId);
  let insertError: unknown;
  try {
    const inserted = await supabase.from("vehicle_entry_audit_logs" as any).insert({
      id: input.requestId, tenant_id: actor.tenantId, vehicle_entry_id: input.entryId,
      user_id: actor.actorId, action: VEHICLE_VISIT_NOTE_ACTION, new_value: { body, schemaVersion: 1 },
    }).select(COLUMNS).single();
    insertError = inserted.error;
    if (inserted.data && !matches(inserted.data as Row, expected)) throw new Error("VISIT_NOTE_REQUEST_CONFLICT");
  } catch (error) { insertError = error; }
  const saved = await readSaved();
  if (!saved) throw insertError || new Error("VISIT_NOTE_READBACK_FAILED");
  return project(saved);
}

export async function listVehicleVisitNotes(entryId: string): Promise<VehicleVisitNote[]> {
  const actor = await authority();
  await readEntry(entryId, actor.tenantId);
  const rows: VehicleVisitNote[] = [];
  for (let offset = 0; ; offset += 200) {
    const result = await supabase.from("vehicle_entry_audit_logs" as any).select(COLUMNS)
      .eq("tenant_id", actor.tenantId).eq("vehicle_entry_id", entryId).eq("action", VEHICLE_VISIT_NOTE_ACTION)
      .order("created_at", { ascending: false }).order("id", { ascending: false }).range(offset, offset + 199);
    if (result.error) throw result.error;
    const page = (result.data || []) as Row[];
    for (const row of page) {
      if (row.tenant_id !== actor.tenantId || row.vehicle_entry_id !== entryId || row.action !== VEHICLE_VISIT_NOTE_ACTION
        || typeof row.new_value?.body !== "string") throw new Error("VISIT_NOTE_CONFLICT");
      rows.push(project(row));
    }
    if (page.length < 200) break;
  }
  return rows;
}

/** Read-only projection through explicit, same-vehicle cloud foreign keys. */
export async function listLinkedVehicleVisitNotes(source: "claim" | "work_order", sourceId: string): Promise<VehicleVisitNote[]> {
  if (!isUuid(sourceId)) return [];
  const actor = await authority();
  const result = await supabase.from((source === "claim" ? "insurance_claims" : "job_orders") as any)
    .select(source === "claim" ? "id,tenant_id,vehicle_id,deleted_at" : "id,tenant_id,vehicle_id,vehicle_entry_id,claim_id,work_order_type,deleted_at,parent_work_order_id")
    .eq("tenant_id", actor.tenantId).eq("id", sourceId).is("deleted_at", null).maybeSingle();
  if (result.error) throw result.error;
  const entity = result.data as Row | null;
  if (!entity) return [];
  if (entity.id !== sourceId || entity.tenant_id !== actor.tenantId || !entity.vehicle_id) throw new Error("VISIT_NOTE_CONFLICT");
  const keys = source === "claim" ? ["insurance_claim_id", "converted_claim_id"] : ["work_order_id", "converted_work_order_id"];
  const entries = await supabase.from("vehicle_entries" as any)
    .select("id,tenant_id,entry_number,vehicle_id,insurance_claim_id,converted_claim_id,work_order_id,converted_work_order_id")
    .eq("tenant_id", actor.tenantId).eq("vehicle_id", entity.vehicle_id).is("deleted_at", null)
    .or([...keys.map(key => `${key}.eq.${sourceId}`), ...(source === "work_order" && entity.vehicle_entry_id ? [`id.eq.${entity.vehicle_entry_id}`] : [])].join(","));
  if (entries.error) throw entries.error;
  if (((entries.data || []) as Row[]).some(entry => entry.tenant_id !== actor.tenantId || entry.vehicle_id !== entity.vehicle_id)) throw new Error("VISIT_NOTE_CONFLICT");
  const safe = ((entries.data || []) as Row[]).filter(entry => source === "work_order"
    ? hasConfirmedVehicleEntryWorkOrderLink(entry as any, entity as any)
    : !(entry.insurance_claim_id && entry.converted_claim_id && entry.insurance_claim_id !== entry.converted_claim_id)
      && [entry.insurance_claim_id, entry.converted_claim_id].includes(entity.id));
  const groups = await Promise.all(safe.map(async entry => (await listVehicleVisitNotes(entry.id))
    .map(note => ({ ...note, entryNumber: entry.entry_number }))));
  return groups.flat().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
