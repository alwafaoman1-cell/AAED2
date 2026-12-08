import { useEffect } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { applySystemTheme, DEFAULT_SYSTEM_PREFERENCES, useSystemPreferences } from "@/lib/systemPreferences";

function TenantSystemPreferences() {
  useSystemPreferences();
  return null;
}

export default function SystemPreferencesBoot() {
  const { loading, profile } = useAuth();
  const tenantId = loading ? undefined : profile?.tenant_id;

  // Reset the previous workshop's theme while the next verified scope loads.
  useEffect(() => {
    applySystemTheme(DEFAULT_SYSTEM_PREFERENCES);
  }, [tenantId]);

  // AuthProvider warms the tenant cache when it confirms the profile. A cold
  // preference read must not start a competing identity and profile lookup.
  return tenantId ? <TenantSystemPreferences key={tenantId} /> : null;
}

