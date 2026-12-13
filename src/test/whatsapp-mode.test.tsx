// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WhatsAppModeSettings from "@/components/settings/WhatsAppModeSettings";
import { readWhatsAppDispatchScope, readWhatsAppMode, readWhatsAppModeSetting, saveWhatsAppMode, useWhatsAppMode } from "@/lib/messaging/whatsappMode";

const api = vi.hoisted(() => ({
  language: "en",
  actor: { user_id: "staff", tenant_id: "shop", role: "admin" },
  loading: false, hint: "provider", refresh: vi.fn(),
  getUser: vi.fn(), rpc: vi.fn(), featureRead: vi.fn(), profileRead: vi.fn(), write: vi.fn(),
  update: vi.fn(), insert: vi.fn(), filter: vi.fn(),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ profile: api.actor }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: api.language } }) }));
vi.mock("@/contexts/featureContextState", () => ({
  useFeatures: () => ({ loading: api.loading, refresh: api.refresh, settings: { whatsapp: { sendMode: api.hint } } }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getUser: api.getUser }, rpc: api.rpc,
    from(table: string) {
      let writing = false;
      const query = {
        select: () => query,
        eq: (key: string, value: string) => { api.filter(table, writing, key, value); return query; },
        update: (value: unknown) => { api.update(value); writing = true; return query; },
        insert: (value: unknown) => { api.insert(value); writing = true; return query; },
        maybeSingle: () => {
          if (table === "profiles" && !writing) return api.profileRead();
          if (table !== "tenant_features") throw new Error("Unexpected table " + table);
          return writing ? api.write() : api.featureRead();
        },
      };
      return query;
    },
  },
}));

const staff = { user_id: "staff", tenant_id: "shop", role: "admin", account_status: "active", disabled_at: null };
const feature = { tenant_id: "shop", feature_key: "whatsapp", updated_at: "v1", enabled: true, settings: { custom: { keep: 1 } } };
const after = { ...feature, updated_at: "v2", settings: { ...feature.settings, sendMode: "provider" } };
function ok(data: unknown) { return { data, error: null }; }

beforeEach(() => {
  vi.resetAllMocks();
  api.language = "en"; api.loading = false; api.hint = "provider";
  api.actor = { user_id: "staff", tenant_id: "shop", role: "admin" };
  api.getUser.mockResolvedValue(ok({ user: { id: "staff" } }));
  api.rpc.mockResolvedValue(ok("shop"));
  api.profileRead.mockResolvedValue(ok(staff));
  api.featureRead.mockResolvedValue(ok(feature));
  api.write.mockResolvedValue(ok({ updated_at: "v2" }));
  api.refresh.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("WhatsApp dispatch preference", () => {
  it("uses an advisory hint only when the context is loaded", () => {
    const hook = renderHook(() => useWhatsAppMode());
    expect(hook.result.current).toBe("provider");
    api.loading = true; hook.rerender();
    expect(hook.result.current).toBe("manual");
    api.loading = false; api.hint = "other"; hook.rerender();
    expect(hook.result.current).toBe("manual");
  });
  it("reads the actual mode every time and defaults to manual only for a confirmed absent setting", async () => {
    api.featureRead.mockResolvedValueOnce(ok(null)).mockResolvedValueOnce(ok(feature)).mockResolvedValueOnce(ok(after));
    await expect(readWhatsAppDispatchScope("shop")).resolves.toEqual({ tenantId: "shop", userId: "staff", mode: "manual" });
    await expect(readWhatsAppMode("shop")).resolves.toBe("manual");
    await expect(readWhatsAppMode()).resolves.toBe("provider");
    expect(api.rpc).toHaveBeenCalledWith("get_user_tenant_id");
    expect(api.filter).toHaveBeenCalledWith("tenant_features", false, "tenant_id", "shop");
    expect(api.filter).toHaveBeenCalledWith("tenant_features", false, "feature_key", "whatsapp");
    expect(api.filter).toHaveBeenCalledWith("profiles", false, "user_id", "staff");
    expect(api.featureRead).toHaveBeenCalledTimes(3);
  });
  it.each(["admin", "manager", "supervisor", "insurance", "technician", "accountant"])("allows active %s", async role => {
    api.profileRead.mockResolvedValue(ok({ ...staff, role }));
    await expect(readWhatsAppMode()).resolves.toBe("manual");
  });
  it.each([{ role: "customer" }, { user_id: "other" }, { tenant_id: "other" }, { disabled_at: "disabled" }, { account_status: "inactive" }])("rejects bad profile %o", async overrides => {
    api.profileRead.mockResolvedValue(ok({ ...staff, ...overrides }));
    await expect(readWhatsAppMode()).rejects.toThrow("WHATSAPP_MODE_UNAVAILABLE");
  });
  it("rejects missing auth, a changed shop or failed cloud reads", async () => {
    api.getUser.mockResolvedValueOnce(ok({ user: null }));
    await expect(readWhatsAppMode()).rejects.toThrow("WHATSAPP_MODE_UNAVAILABLE");
    await expect(readWhatsAppMode("other")).rejects.toThrow("WHATSAPP_MODE_UNAVAILABLE");
    api.rpc.mockResolvedValueOnce({ data: null, error: { message: "unavailable" } });
    await expect(readWhatsAppMode()).rejects.toThrow("WHATSAPP_MODE_UNAVAILABLE");
    api.featureRead.mockResolvedValueOnce({ data: null, error: { message: "timeout" } });
    await expect(readWhatsAppMode()).rejects.toThrow("WHATSAPP_MODE_UNAVAILABLE");
  });
  it.each([null, [], "provider", { sendMode: null }, { sendMode: "auto" }])("rejects malformed settings %o", async settings => {
    api.featureRead.mockResolvedValueOnce(ok({ ...feature, settings }));
    await expect(readWhatsAppMode()).rejects.toThrow("WHATSAPP_MODE_UNAVAILABLE");
  });
  it("cannot dispatch through a disabled feature", async () => {
    api.featureRead.mockResolvedValueOnce(ok({ ...after, enabled: false }));
    await expect(readWhatsAppMode()).rejects.toThrow("WHATSAPP_DISABLED");
  });
  it("inserts a missing row without overriding feature defaults", async () => {
    api.featureRead.mockResolvedValueOnce(ok(null)).mockResolvedValueOnce(ok(after));
    await saveWhatsAppMode(await readWhatsAppModeSetting(), "provider", api.actor, () => true);
    expect(api.insert).toHaveBeenCalledWith({ tenant_id: "shop", feature_key: "whatsapp", updated_by: "staff", settings: { sendMode: "provider" } });
  });
  it("fails without a write after role change or loss of the current view", async () => {
    const setting = await readWhatsAppModeSetting();
    api.profileRead.mockResolvedValueOnce(ok({ ...staff, role: "technician" }));
    await expect(saveWhatsAppMode(setting, "provider", api.actor, () => true)).rejects.toThrow("WHATSAPP_MODE_FORBIDDEN");
    await expect(saveWhatsAppMode(setting, "provider", api.actor, vi.fn().mockReturnValueOnce(true).mockReturnValue(false))).rejects.toThrow("WHATSAPP_MODE_STALE");
    expect(api.update).not.toHaveBeenCalled(); expect(api.insert).not.toHaveBeenCalled();
  });
});

describe("WhatsApp settings", () => {
  it("saves only the changed field with concurrency guard and readback, without enabling a disabled feature", async () => {
    api.featureRead.mockResolvedValueOnce(ok({ ...feature, enabled: false })).mockResolvedValueOnce(ok({ ...after, enabled: false }));
    render(<WhatsAppModeSettings />);
    expect(await screen.findByText(/WhatsApp is disabled/)).toBeVisible();
    expect(screen.getByRole("radio", { name: /Open WhatsApp/ })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: /Send directly/ }));
    expect(api.update).not.toHaveBeenCalled();
    const save = screen.getByRole("button", { name: "Save sending method" });
    fireEvent.click(save); fireEvent.click(save);
    expect(await screen.findByText(/Sending method saved/)).toBeVisible();
    expect(api.update).toHaveBeenCalledExactlyOnceWith({ settings: after.settings, updated_by: "staff" });
    expect(api.filter).toHaveBeenCalledWith("tenant_features", true, "updated_at", "v1");
    expect(api.filter).toHaveBeenCalledWith("tenant_features", true, "tenant_id", "shop");
    expect(api.filter).toHaveBeenCalledWith("tenant_features", true, "feature_key", "whatsapp");
    expect(api.featureRead).toHaveBeenCalledTimes(2);
    expect(api.refresh).toHaveBeenCalledOnce();
    expect(save).toBeDisabled();
  });
  it("lets a manager switch back to manual in Arabic", async () => {
    api.language = "ar"; api.actor.role = "manager";
    api.profileRead.mockResolvedValue(ok({ ...staff, role: "manager" }));
    api.featureRead.mockResolvedValueOnce(ok(after)).mockResolvedValueOnce(ok({ ...after, updated_at: "v3", settings: { sendMode: "manual" } }));
    api.write.mockResolvedValueOnce(ok({ updated_at: "v3" }));
    render(<WhatsAppModeSettings />);
    expect(await screen.findByRole("radio", { name: "الإرسال المباشر عبر المزود" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "فتح واتساب والتأكيد يدويًا" }));
    fireEvent.click(screen.getByRole("button", { name: "حفظ طريقة الإرسال" }));
    expect(await screen.findByText(/تم حفظ طريقة الإرسال/)).toBeVisible();
    expect(api.update).toHaveBeenCalledWith({ settings: { ...feature.settings, sendMode: "manual" }, updated_by: "staff" });
  });
  it.each(["stale", "wrong readback"])("does not report success after %s", async conflict => {
    if (conflict === "stale") api.write.mockResolvedValueOnce(ok(null));
    render(<WhatsAppModeSettings />);
    fireEvent.click(await screen.findByRole("radio", { name: /Send directly/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save sending method" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/settings changed/);
    expect(api.refresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reload sending method" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(await screen.findByRole("radio", { name: /Open WhatsApp/ })).toBeChecked();
  });
  it("drops a pending save if the logged-in user changes before the write", async () => {
    let resolve!: (profile: unknown) => void;
    api.profileRead.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const view = render(<WhatsAppModeSettings />);
    fireEvent.click(await screen.findByRole("radio", { name: /Send directly/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save sending method" }));
    await waitFor(() => expect(api.profileRead).toHaveBeenCalledOnce());
    api.actor = { ...api.actor, user_id: "someone-else" };
    view.rerender(<WhatsAppModeSettings />);
    await act(async () => resolve(ok(staff)));
    expect(api.update).not.toHaveBeenCalled();
    expect(await screen.findByRole("radio", { name: /Open WhatsApp/ })).toBeChecked();
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("shows no editor to staff without permission", () => {
    api.actor.role = "supervisor";
    render(<WhatsAppModeSettings />);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(api.rpc).not.toHaveBeenCalled();
  });
});
