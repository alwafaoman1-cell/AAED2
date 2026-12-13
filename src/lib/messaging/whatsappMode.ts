import { useFeatures } from "@/contexts/featureContextState";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";

export type WhatsAppMode = "manual" | "provider";

export type WhatsAppModeSetting = {
  tenantId: string;
  enabled: boolean;
  mode: WhatsAppMode;
  settings: { [key: string]: Json | undefined };
  updatedAt: string | null;
};

// This hint is only for labels. Never dispatch from a cached or loading context.
export function useWhatsAppMode(): WhatsAppMode {
  const { loading, settings } = useFeatures();
  return !loading && settings?.whatsapp?.sendMode === "provider" ? "provider" : "manual";
}

async function currentTenant(expectedTenant?: string) {
  const { data, error } = await supabase.rpc("get_user_tenant_id");
  if (error || typeof data !== "string" || !data.trim() || (expectedTenant !== undefined && data !== expectedTenant)) {
    throw new Error("WHATSAPP_MODE_UNAVAILABLE");
  }
  return data;
}

/** Read the independent, non-secret delivery preference even when the feature is off. */
export async function readWhatsAppModeSetting(expectedTenant?: string): Promise<WhatsAppModeSetting> {
  const tenantId = await currentTenant(expectedTenant);
  const { data, error } = await supabase.from("tenant_features")
    .select("tenant_id,feature_key,enabled,settings,updated_at")
    .eq("tenant_id", tenantId).eq("feature_key", "whatsapp").maybeSingle();
  if (error) throw new Error("WHATSAPP_MODE_UNAVAILABLE");
  // A confirmed absent feature has the same enabled default as FeatureContext.
  if (data === null) return { tenantId, mode: "manual", enabled: true, settings: {}, updatedAt: null };
  if (data?.tenant_id !== tenantId || data.feature_key !== "whatsapp" || typeof data.enabled !== "boolean"
    || !data.updated_at || !data.settings || typeof data.settings !== "object" || Array.isArray(data.settings)) {
    throw new Error("WHATSAPP_MODE_UNAVAILABLE");
  }
  const mode = data.settings.sendMode;
  if (mode !== undefined && mode !== "manual" && mode !== "provider") throw new Error("WHATSAPP_MODE_UNAVAILABLE");
  return { tenantId, mode: mode === "provider" ? "provider" : "manual", enabled: data.enabled, settings: data.settings, updatedAt: data.updated_at };
}

// A manual draft bypasses the provider function. Confirm the same active staff
// scope from the authenticated profile before handing data to another app.
async function activeStaff() {
  const { data: auth, error } = await supabase.auth.getUser();
  const userId = auth?.user?.id;
  if (error || !userId) throw new Error("WHATSAPP_MODE_UNAVAILABLE");
  const { data: profile, error: profileError } = await supabase.from("profiles")
    .select("user_id,tenant_id,role,account_status,disabled_at").eq("user_id", userId).maybeSingle();
  if (profileError || profile?.user_id !== userId || profile.account_status !== "active" || profile.disabled_at !== null
    || !["admin", "manager", "supervisor", "insurance", "technician", "accountant"].includes(profile.role)) {
    throw new Error("WHATSAPP_MODE_UNAVAILABLE");
  }
  return profile;
}

export async function readWhatsAppDispatchScope(expectedTenant?: string): Promise<{ tenantId: string; userId: string; mode: WhatsAppMode }> {
  const [setting, profile] = await Promise.all([readWhatsAppModeSetting(expectedTenant), activeStaff()]);
  if (profile.tenant_id !== setting.tenantId) throw new Error("WHATSAPP_MODE_UNAVAILABLE");
  if (!setting.enabled) throw new Error("WHATSAPP_DISABLED");
  return { tenantId: setting.tenantId, userId: profile.user_id, mode: setting.mode };
}

export async function readWhatsAppMode(expectedTenant?: string): Promise<WhatsAppMode> {
  return (await readWhatsAppDispatchScope(expectedTenant)).mode;
}

// The existing feature policies authorize managers and admins. A version guard
// prevents saving a stale preference over another administrator's feature edits.
export async function saveWhatsAppMode(
  previous: WhatsAppModeSetting,
  mode: WhatsAppMode,
  actor: { user_id: string; tenant_id: string; role: string },
  isCurrent: () => boolean,
): Promise<WhatsAppModeSetting> {
  if (!["admin", "manager"].includes(actor.role) || !actor.user_id || previous.tenantId !== actor.tenant_id
    || (mode !== "manual" && mode !== "provider") || !isCurrent()) throw new Error("WHATSAPP_MODE_FORBIDDEN");
  const [tenantId, profile] = await Promise.all([currentTenant(previous.tenantId), activeStaff()]);
  if (profile.user_id !== actor.user_id || profile.tenant_id !== tenantId || profile.role !== actor.role) {
    throw new Error("WHATSAPP_MODE_FORBIDDEN");
  }
  if (!isCurrent()) throw new Error("WHATSAPP_MODE_STALE");
  const changes = { settings: { ...previous.settings, sendMode: mode }, updated_by: actor.user_id };
  const features = supabase.from("tenant_features");
  const write = previous.updatedAt === null
    ? features.insert({ tenant_id: tenantId, feature_key: "whatsapp", ...changes })
    : features.update(changes).eq("tenant_id", tenantId).eq("feature_key", "whatsapp").eq("updated_at", previous.updatedAt);
  const { data: saved, error: writeError } = await write.select("updated_at").maybeSingle();
  if (writeError?.code === "23505" || (!writeError && !saved)) throw new Error("WHATSAPP_MODE_STALE");
  if (writeError || !saved?.updated_at || !isCurrent()) throw new Error("WHATSAPP_MODE_UNAVAILABLE");
  const confirmed = await readWhatsAppModeSetting(tenantId);
  if (!isCurrent() || confirmed.updatedAt !== saved.updated_at || confirmed.settings.sendMode !== mode
    || confirmed.enabled !== previous.enabled) throw new Error("WHATSAPP_MODE_STALE");
  return confirmed;
}
