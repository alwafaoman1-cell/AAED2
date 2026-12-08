// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HomeShortcuts from "@/pages/HomeShortcuts";

const mock = vi.hoisted(() => ({
  profile: { tenant_id: "tenant-a", full_name: "Test" } as { tenant_id: string; full_name: string } | null,
  rpc: vi.fn(),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ profile: mock.profile }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mock.rpc } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "en" } }) }));

const counts = (value: number) => ({
  data: { openWorkOrders: value, todayWorkOrders: 0, vehicles: 0,
    pendingClaims: 0, lowStock: 0, unpaidInvoices: 0, pendingInspections: 0 },
  error: null,
});
const page = () => <MemoryRouter><HomeShortcuts /></MemoryRouter>;
const workOrders = () => screen.getByRole("link", { name: /Work Orders/ });
function deferred() {
  let resolve!: (value: ReturnType<typeof counts>) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<ReturnType<typeof counts>>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
let visibility: "visible" | "hidden";
function show(value: typeof visibility) {
  act(() => { visibility = value; document.dispatchEvent(new Event("visibilitychange")); });
}
async function settle() { await act(async () => { await Promise.resolve(); }); }

beforeEach(() => {
  vi.useFakeTimers();
  mock.profile = { tenant_id: "tenant-a", full_name: "Test" };
  mock.rpc.mockReset().mockResolvedValue(counts(11));
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("home counters only refresh automatically while visible", () => {
  it("does not make an initial or timed RPC while hidden, then reads fresh counts on return", async () => {
    visibility = "hidden";
    render(page());
    await act(async () => { vi.advanceTimersByTime(3 * 60_000); });
    expect(mock.rpc).not.toHaveBeenCalled();
    expect(within(workOrders()).queryByText("11")).toBeNull();
    show("visible");
    await settle();
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("home_shortcut_counts_rpc", { p_tenant_id: "tenant-a" });
    expect(within(workOrders()).getByText("11")).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(59_999); });
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(mock.rpc).toHaveBeenCalledTimes(2);
  });

  it("pauses an existing timer and resumes its 60-second cadence after one fresh cloud read", async () => {
    render(page());
    await settle();
    show("hidden");
    await act(async () => { vi.advanceTimersByTime(10 * 60_000); });
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    mock.rpc.mockResolvedValue(counts(22));
    show("visible");
    await settle();
    expect(mock.rpc).toHaveBeenCalledTimes(2);
    expect(within(workOrders()).queryByText("11")).toBeNull();
    expect(within(workOrders()).getByText("22")).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(mock.rpc).toHaveBeenCalledTimes(3);
  });

  it("does not overlap a slow read and discards its pre-hide result before one return refresh", async () => {
    const first = deferred(), fresh = deferred();
    mock.rpc.mockReturnValueOnce(first.promise).mockReturnValueOnce(fresh.promise);
    render(page());
    await act(async () => { vi.advanceTimersByTime(2 * 60_000); });
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    show("hidden");
    show("visible");
    show("visible");
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    await act(async () => { first.resolve(counts(11)); });
    expect(mock.rpc).toHaveBeenCalledTimes(2);
    expect(within(workOrders()).queryByText("11")).toBeNull();
    await act(async () => { fresh.resolve(counts(22)); });
    expect(within(workOrders()).getByText("22")).toBeTruthy();
  });

  it.each(["resolve", "reject"] as const)("ignores tenant A's late %s and keeps tenant B's pending request reserved", async outcome => {
    const old = deferred(), current = deferred();
    mock.rpc.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const view = render(page());
    mock.profile = { tenant_id: "tenant-b", full_name: "Other" };
    view.rerender(page());
    expect(mock.rpc).toHaveBeenCalledTimes(2);
    expect(mock.rpc).toHaveBeenLastCalledWith("home_shortcut_counts_rpc", { p_tenant_id: "tenant-b" });
    await act(async () => {
      if (outcome === "resolve") old.resolve(counts(11));
      else old.reject(new Error("old tenant failed"));
      await Promise.resolve();
      vi.advanceTimersByTime(60_000);
    });
    expect(mock.rpc).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(workOrders()).queryByText("11")).toBeNull();
    await act(async () => { current.resolve(counts(22)); });
    expect(within(workOrders()).getByText("22")).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(mock.rpc).toHaveBeenCalledTimes(3);
    expect(mock.rpc).toHaveBeenLastCalledWith("home_shortcut_counts_rpc", { p_tenant_id: "tenant-b" });
  });

  it("shows a current cloud error and deduplicates explicit retries without inventing zero counters", async () => {
    const retry = deferred();
    mock.rpc.mockResolvedValueOnce({ data: null, error: new Error("denied") }).mockReturnValueOnce(retry.promise);
    render(page());
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("Cloud counters could not be loaded");
    expect(within(workOrders()).queryByText("0")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(mock.rpc).toHaveBeenCalledTimes(2);
    await act(async () => { retry.resolve(counts(22)); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(workOrders()).getByText("22")).toBeTruthy();
  });

  it("removes the previous cloud count if the fresh return read fails", async () => {
    render(page());
    await settle();
    expect(within(workOrders()).getByText("11")).toBeTruthy();
    show("hidden");
    mock.rpc.mockResolvedValueOnce({ data: null, error: new Error("current read denied") });
    show("visible");
    await settle();
    expect(mock.rpc).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alert")).toHaveTextContent("Cloud counters could not be loaded");
    expect(within(workOrders()).queryByText("11")).toBeNull();
    expect(within(workOrders()).queryByText("0")).toBeNull();
  });

  it("uses the current tenant after a hidden switch and removes timers and visibility work on unmount", async () => {
    const pending = deferred();
    const added = vi.spyOn(document, "addEventListener");
    const removed = vi.spyOn(document, "removeEventListener");
    visibility = "hidden";
    mock.rpc.mockReturnValueOnce(pending.promise);
    const view = render(page());
    mock.profile = { tenant_id: "tenant-b", full_name: "Other" };
    view.rerender(page());
    expect(mock.rpc).not.toHaveBeenCalled();
    show("visible");
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("home_shortcut_counts_rpc", { p_tenant_id: "tenant-b" });
    show("hidden");
    show("visible");
    const listeners = added.mock.calls.filter(call => call[0] === "visibilitychange");
    const activeListener = listeners[listeners.length - 1][1];
    view.unmount();
    expect(removed).toHaveBeenCalledWith("visibilitychange", activeListener);
    await act(async () => {
      pending.resolve(counts(22));
      await Promise.resolve();
      vi.advanceTimersByTime(5 * 60_000);
    });
    show("visible");
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not show a failed cloud read or issue an RPC without a tenant", async () => {
    mock.profile = null;
    render(page());
    await act(async () => { vi.advanceTimersByTime(2 * 60_000); });
    show("hidden");
    show("visible");
    expect(mock.rpc).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
