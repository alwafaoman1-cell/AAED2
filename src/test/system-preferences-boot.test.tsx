// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { Session } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SystemPreferencesBoot from "@/components/SystemPreferencesBoot";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { clearAllAuthProfileCache } from "@/lib/authProfileCache";
import { clearTenantCache } from "@/lib/cloud/createCloudStore";
import { clearCloudSettingsCache } from "@/lib/cloudSettings";
import { DEFAULT_SYSTEM_PREFERENCES, hexToHslTriplet, SYSTEM_PREFERENCES_KEY } from "@/lib/systemPreferences";

const cloud = vi.hoisted(() => ({
  listeners: new Set<(event: string, session: Session | null) => void>(),
  currentSession: null as Session | null,
  getVerifiedUser: vi.fn(),
  readProfile: vi.fn(),
  readPreferences: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: cloud.getVerifiedUser,
      getSession: async () => ({ data: { session: cloud.currentSession }, error: null }),
      onAuthStateChange(listener: (event: string, session: Session | null) => void) {
        cloud.listeners.add(listener);
        return { data: { subscription: { unsubscribe: () => cloud.listeners.delete(listener) } } };
      },
    },
    from(table: string) {
      const filters: Record<string, string> = {};
      const query = {
        select: () => query,
        eq(column: string, value: string) {
          filters[column] = value;
          return query;
        },
        maybeSingle() {
          if (table === "profiles") return cloud.readProfile(filters.user_id);
          if (table === "tenant_settings") return cloud.readPreferences(filters.tenant_id, filters.key);
          throw new Error(`Unexpected table ${table}`);
        },
      };
      return query;
    },
    channel() {
      const channel = { on: () => channel, subscribe: () => channel };
      return channel;
    },
    removeChannel: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@/lib/pdfTemplateSettings", () => ({
  loadTemplateSettingsFromCloud: vi.fn().mockResolvedValue(undefined),
}));

function emitAuth(event: string, userId: string | null) {
  cloud.currentSession = userId ? ({ user: { id: userId } } as Session) : null;
  act(() => {
    cloud.listeners.forEach((listener) => listener(event, cloud.currentSession));
  });
}

function AuthProbe() {
  const { loading, profile } = useAuth();
  return <output>{loading ? "Loading" : profile?.role ?? "Signed out"}</output>;
}

function renderBoot() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <SystemPreferencesBoot />
        <AuthProbe />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

function preferences(color: string) {
  return {
    data: {
      value: { activeThemeId: "custom", themes: [{ id: "custom", name: "Custom", primary: color }] },
      version: 1,
    },
    error: null,
  };
}

function deferReply<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

function primaryTheme() {
  return document.documentElement.style.getPropertyValue("--primary");
}

const defaultTheme = hexToHslTriplet(DEFAULT_SYSTEM_PREFERENCES.themes[0].primary);

describe("system preferences startup", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/supervisor");
    cloud.currentSession = null;
    cloud.getVerifiedUser.mockReset().mockImplementation(async () => ({
      data: { user: cloud.currentSession?.user },
      error: null,
    }));
    cloud.readProfile.mockReset().mockImplementation(async (userId: string) => ({
      data: { user_id: userId, tenant_id: `tenant-${userId}`, role: "supervisor", account_status: "active" },
      error: null,
    }));
    cloud.readPreferences.mockReset();
  });

  afterEach(() => {
    cleanup();
    clearAllAuthProfileCache();
    clearTenantCache();
    clearCloudSettingsCache();
    document.documentElement.removeAttribute("style");
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("verifies the user and profile once and opens the protected UI while the preference read is pending", async () => {
    const identity = deferReply<{ data: { user: { id: string } }; error: null }>();
    const settings = deferReply<ReturnType<typeof preferences>>();
    cloud.getVerifiedUser.mockReturnValueOnce(identity.promise);
    cloud.readPreferences.mockReturnValueOnce(settings.promise);

    renderBoot();
    emitAuth("INITIAL_SESSION", "a");
    await waitFor(() => expect(cloud.getVerifiedUser).toHaveBeenCalledTimes(1));
    expect(cloud.readProfile).not.toHaveBeenCalled();
    expect(cloud.readPreferences).not.toHaveBeenCalled();
    expect(primaryTheme()).toBe(defaultTheme);

    await act(async () => identity.resolve({ data: { user: { id: "a" } }, error: null }));
    await screen.findByText("supervisor");
    expect(cloud.getVerifiedUser).toHaveBeenCalledTimes(1);
    expect(cloud.readProfile).toHaveBeenCalledExactlyOnceWith("a");
    expect(cloud.readPreferences).toHaveBeenCalledExactlyOnceWith("tenant-a", SYSTEM_PREFERENCES_KEY);
    expect(primaryTheme()).toBe(defaultTheme);

    await act(async () => settings.resolve(preferences("#0088cc")));
    expect(primaryTheme()).toBe(hexToHslTriplet("#0088cc"));
    emitAuth("SIGNED_OUT", null);
    await screen.findByText("Signed out");
    expect(primaryTheme()).toBe(defaultTheme);
    expect(cloud.readPreferences).toHaveBeenCalledTimes(1);
  });

  it("ignores a late preference from the previous user after signing in to another workshop", async () => {
    const previous = deferReply<ReturnType<typeof preferences>>();
    cloud.readPreferences.mockImplementation((tenantId: string) =>
      tenantId === "tenant-a" ? previous.promise : Promise.resolve(preferences("#228844"))
    );

    renderBoot();
    emitAuth("INITIAL_SESSION", "a");
    await waitFor(() => expect(cloud.readPreferences).toHaveBeenCalledWith("tenant-a", SYSTEM_PREFERENCES_KEY));

    emitAuth("SIGNED_IN", "b");
    await waitFor(() => expect(primaryTheme()).toBe(hexToHslTriplet("#228844")));
    expect(cloud.readPreferences).toHaveBeenCalledTimes(2);
    expect(cloud.readPreferences).toHaveBeenLastCalledWith("tenant-b", SYSTEM_PREFERENCES_KEY);
    await act(async () => previous.resolve(preferences("#ff0000")));
    expect(primaryTheme()).toBe(hexToHslTriplet("#228844"));
  });

  it("resets the theme while an updated profile is being verified", async () => {
    cloud.readPreferences.mockResolvedValueOnce(preferences("#0088cc")).mockResolvedValueOnce(preferences("#228844"));
    renderBoot();
    emitAuth("INITIAL_SESSION", "a");
    await waitFor(() => expect(primaryTheme()).toBe(hexToHslTriplet("#0088cc")));

    const identity = deferReply<{ data: { user: { id: string } }; error: null }>();
    cloud.getVerifiedUser.mockReturnValueOnce(identity.promise);
    cloud.readProfile.mockResolvedValueOnce({
      data: { user_id: "a", tenant_id: "tenant-b", role: "supervisor", account_status: "active" },
      error: null,
    });
    emitAuth("USER_UPDATED", "a");
    expect(primaryTheme()).toBe(defaultTheme);
    expect(cloud.readPreferences).toHaveBeenCalledTimes(1);

    await act(async () => identity.resolve({ data: { user: { id: "a" } }, error: null }));
    await waitFor(() => expect(primaryTheme()).toBe(hexToHslTriplet("#228844")));
    expect(cloud.readPreferences).toHaveBeenLastCalledWith("tenant-b", SYSTEM_PREFERENCES_KEY);
  });

  it("uses the default theme if the authenticated identity cannot be confirmed in time", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const identity = deferReply<{ data: { user: { id: string } }; error: null }>();
    cloud.getVerifiedUser.mockReturnValue(identity.promise);

    renderBoot();
    emitAuth("INITIAL_SESSION", "a");
    await act(async () => vi.advanceTimersByTimeAsync(8_001));

    expect(screen.getByText("Signed out")).toBeTruthy();
    expect(cloud.getVerifiedUser).toHaveBeenCalledTimes(1);
    expect(cloud.readProfile).not.toHaveBeenCalled();
    expect(cloud.readPreferences).not.toHaveBeenCalled();
    expect(primaryTheme()).toBe(defaultTheme);
  });
});
