import { supabase } from "@/integrations/supabase/client";
import { isUuid } from "@/lib/uuid";

export const SUPERVISOR_ACTIVITY_PATH = "/supervisor/activity";
export const SUPERVISOR_ACTIVITY_CATEGORIES = [
  "upload", "update", "intake", "stage", "approval", "expense", "parts", "message", "removal", "other",
] as const;
export type SupervisorActivityCategory = typeof SUPERVISOR_ACTIVITY_CATEGORIES[number];

export interface SupervisorActivityItem {
  id: string;
  actorId: string;
  actorName: string;
  occurredAt: string;
  category: SupervisorActivityCategory;
  action: string;
  subjectType: string;
  subjectId: string;
  reference: string;
  details?: string | null;
}

export interface SupervisorActivityPage {
  items: SupervisorActivityItem[];
  total: number;
  page: number;
  pageSize: number;
  supervisors: { id: string; name: string }[];
}

export interface SupervisorActivityRequest {
  tenantId: string;
  userId?: string;
  category?: string;
  search?: string;
  from?: string;
  to?: string;
  page: number;
}

function isCategory(value: unknown): value is SupervisorActivityCategory {
  return typeof value === "string" && SUPERVISOR_ACTIVITY_CATEGORIES.some(category => category === value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 10) === value;
}

function isActivity(value: unknown): value is SupervisorActivityItem {
  return isRecord(value) && typeof value.id === "string" && value.id.length > 0
    && isUuid(value.actorId) && typeof value.actorName === "string"
    && typeof value.occurredAt === "string" && Number.isFinite(Date.parse(value.occurredAt))
    && isCategory(value.category) && typeof value.action === "string"
    && typeof value.subjectType === "string" && typeof value.subjectId === "string"
    && typeof value.reference === "string" && (value.details == null || typeof value.details === "string");
}

export async function fetchSupervisorActivity(request: SupervisorActivityRequest): Promise<SupervisorActivityPage> {
  const { tenantId, userId, from, to, page } = request;
  const category = request.category === "all" ? undefined : request.category;
  const search = request.search?.trim();
  if (!isUuid(tenantId) || (userId && !isUuid(userId)) || (category && !isCategory(category))
    || !Number.isSafeInteger(page) || page < 1 || (search && search.length > 120)
    || (from && !isDay(from)) || (to && !isDay(to)) || (from && to && from > to)) {
    throw new Error("SUPERVISOR_ACTIVITY_INVALID_FILTERS");
  }

  const { data, error } = await supabase.rpc("supervisor_activity_page" as any, {
    p_tenant_id: tenantId,
    p_user_id: userId || null,
    p_category: category || null,
    p_search: search || null,
    p_from: from || null,
    p_to: to || null,
    p_page: page,
  });
  if (error) throw error;

  const result: unknown = data;
  if (!isRecord(result)
    || typeof result.total !== "number" || !Number.isSafeInteger(result.total) || result.total < 0
    || result.page !== page || typeof result.pageSize !== "number" || !Number.isSafeInteger(result.pageSize)
    || result.pageSize < 1 || result.pageSize > 50
    || !Array.isArray(result.items) || result.items.length > Math.min(result.total, result.pageSize)
    || !result.items.every(isActivity)
    || !Array.isArray(result.supervisors)
    || !result.supervisors.every(person => isRecord(person) && isUuid(person.id) && typeof person.name === "string")
    || result.items.some(item => (userId && item.actorId !== userId) || (category && item.category !== category))
    || new Set(result.items.map(item => item.id)).size !== result.items.length) {
    throw new Error("SUPERVISOR_ACTIVITY_INVALID_RESPONSE");
  }
  return result as unknown as SupervisorActivityPage;
}
