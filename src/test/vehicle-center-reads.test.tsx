// @vitest-environment jsdom
import { afterEach, describe, it, vi, expect } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { runVehicleCenterRead } from "@/lib/vehicleCenterReads";
import { useApprovalIdleVehicles } from "@/hooks/useApprovalIdleVehicles";

const mocks = vi.hoisted(() => ({ count: vi.fn(), list: vi.fn(), role: "manager" }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ profile: { tenant_id: "tenant", user_id: "user", role: mocks.role } }),
}));
vi.mock("@/lib/vehicleVisitLifecycle", () => ({
  countIdleApprovals: mocks.count, listVehicleVisitCenterPage: mocks.list,
}));

function deferred() {
  let resolve!: (value: number) => void;
  const promise = new Promise<number>((done) => { resolve = done; });
  return { promise, resolve };
}
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  mocks.role = "manager";
});

describe("vehicle-center read scheduling", () => {
  it("prioritizes the current list and discards queued obsolete searches without starting requests", async () => {
    const active = new AbortController();
    const obsolete = new AbortController();
    const initial = deferred();
    const calls: string[] = [];
    const first = runVehicleCenterRead(active.signal, () => initial.promise);
    const count = runVehicleCenterRead(active.signal, async () => calls.push("count"), "count");
    const old = runVehicleCenterRead(obsolete.signal, async () => calls.push("old"));
    const latest = runVehicleCenterRead(active.signal, async () => calls.push("latest"));
    obsolete.abort();
    await expect(old).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toEqual([]);
    initial.resolve(1);
    await Promise.all([first, latest, count]);
    expect(calls).toEqual(["latest", "count"]);
  });

  it("releases a cancelled request even if its transport stalls and fetches fresh results after a write", async () => {
    const first = deferred();
    const controller = new AbortController();
    const old = runVehicleCenterRead(controller.signal, () => first.promise);
    controller.abort();
    const read = vi.fn(async () => 5);
    const fresh = runVehicleCenterRead(new AbortController().signal, read);
    expect(read).not.toHaveBeenCalled();
    await expect(old).rejects.toMatchObject({ name: "AbortError" });
    await expect(fresh).resolves.toBe(5);
    first.resolve(1);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("does not block a manual retry after a server timeout", async () => {
    const signal = new AbortController().signal;
    const first = runVehicleCenterRead(signal, async () => { throw new Error("statement timeout"); });
    const retry = runVehicleCenterRead(signal, async () => 1);
    await expect(first).rejects.toThrow("statement timeout");
    await expect(retry).resolves.toBe(1);
  });
});

describe("idle approval notification", () => {
  function setup() {
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    return { client, wrapper };
  }
  async function advance(ms: number) {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  }
  it("makes one trailing count for a burst and never loads the matching cards for the bell", async () => {
    vi.useFakeTimers();
    const { client, wrapper } = setup();
    mocks.count.mockResolvedValueOnce({ total: 3 }).mockResolvedValue({ total: 1 });
    const { result } = renderHook(() => useApprovalIdleVehicles(), { wrapper });
    await advance(365);
    expect(result.current.data?.total).toBe(3);
    for (let i = 0; i < 4; i++) {
      void client.invalidateQueries({ queryKey: ["vehicle_visit"] });
      await advance(1500);
    }
    expect(mocks.count).toHaveBeenCalledTimes(1);
    await advance(4100);
    expect(mocks.count).toHaveBeenCalledTimes(2);
    expect(result.current.data?.total).toBe(1);
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("keeps a real one-item page distinct from the count", async () => {
    vi.useFakeTimers();
    const { wrapper } = setup();
    mocks.list.mockResolvedValue({ items: [{}], total: 10 });
    const { result } = renderHook(() => useApprovalIdleVehicles({ pageSize: 1, page: 2 }), { wrapper });
    await advance(10);
    expect(mocks.list).toHaveBeenCalledWith({ tab: "approval_idle", pageSize: 1, page: 2, signal: expect.any(AbortSignal) });
    expect(result.current.data?.items).toHaveLength(1);
    expect(mocks.count).not.toHaveBeenCalled();
  });
  it("never starts a request for an unauthorized role or after unmounting", async () => {
    vi.useFakeTimers();
    const { wrapper } = setup();
    mocks.role = "technician";
    const hook = renderHook(() => useApprovalIdleVehicles(), { wrapper });
    await advance(500);
    mocks.role = "supervisor";
    hook.rerender();
    hook.unmount();
    await advance(500);
    expect(mocks.count).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
  });
});
