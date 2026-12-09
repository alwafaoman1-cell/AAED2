// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  eq: vi.fn(),
  insert: vi.fn(),
  readUpdate: vi.fn(),
  readInsert: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: () => Promise.resolve({ data: "tenant-1", error: null }),
    from: () => ({
      update: () => ({
        eq: (...args: unknown[]) => {
          mocks.eq(...args);
          return { select: () => ({ maybeSingle: mocks.readUpdate }) };
        },
      }),
      insert: (payload: unknown) => {
        mocks.insert(payload);
        return { select: () => ({ single: mocks.readInsert }) };
      },
    }),
  },
}));
vi.mock("sonner", () => ({
  toast: { error: mocks.toastError, success: vi.fn() },
}));

import { useCreateInsuranceEstimate, useUpdateInsuranceEstimate } from "@/hooks/useInsuranceEstimates";
import i18n from "@/i18n";

function setup() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { wrapper };
}

describe("insurance estimate update failure", () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    await i18n.changeLanguage("ar");
  });
  afterEach(() => cleanup());

  it("rejects a failed cloud update and displays the error", async () => {
    mocks.readUpdate.mockResolvedValue({ error: new Error("تعذر حفظ التقدير في السحابة") });
    const { result } = renderHook(() => useUpdateInsuranceEstimate(), setup());

    await act(async () => {
      await expect(result.current.mutateAsync({ id: "estimate-1", patch: { notes: "updated" } }))
        .rejects.toThrow("تعذر حفظ التقدير في السحابة");
    });

    expect(mocks.toastError).toHaveBeenCalledWith("تعذر حفظ التقدير في السحابة");
  });

  it("confirms both edited values by reading the saved row", async () => {
    const patch = { estimate_number: "INS-CORRECTED-12", estimate_date: "2026-12-03" };
    mocks.readUpdate.mockResolvedValue({ data: { id: "estimate-1", ...patch }, error: null });
    const { result } = renderHook(() => useUpdateInsuranceEstimate(), setup());
    await act(async () => { await result.current.mutateAsync({ id: "estimate-1", patch }); });
    expect(mocks.eq).toHaveBeenCalledWith("id", "estimate-1");
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("rejects a readback with a stale date or no updated row", async () => {
    const patch = { estimate_date: "2026-12-03" };
    mocks.readUpdate.mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: { id: "estimate-1", estimate_date: "2026-12-04", estimate_number: "INS-CORRECTED-12" }, error: null });
    const { result } = renderHook(() => useUpdateInsuranceEstimate(), setup());
    await act(async () => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await expect(result.current.mutateAsync({ id: "estimate-1", patch })).rejects.toThrow("تعذّر تأكيد حفظ");
      }
    });
  });

  it("shows a specific error for a duplicate number", async () => {
    mocks.readUpdate.mockResolvedValue({
      data: null,
      error: { code: "23505", message: 'duplicate key violates unique constraint "insurance_estimates_tenant_estimate_number_uidx"' },
    });
    const { result } = renderHook(() => useUpdateInsuranceEstimate(), setup());
    await act(async () => {
      await expect(result.current.mutateAsync({ id: "estimate-1", patch: { estimate_number: "TAKEN" } }))
        .rejects.toThrow("رقم التقدير مستخدم بالفعل");
    });
  });

  it("accepts the database's automatic number and confirms the selected creation date", async () => {
    const draft = { estimate_date: "2026-12-04" };
    const saved = { id: "estimate-2", estimate_number: "INS-EST-2026-00101", ...draft };
    mocks.readInsert.mockResolvedValue({ data: saved, error: null });
    const { result } = renderHook(() => useCreateInsuranceEstimate(), setup());
    await act(async () => {
      await expect(result.current.mutateAsync(draft)).resolves.toEqual(saved);
    });
    expect(mocks.insert).toHaveBeenCalledWith({ ...draft, tenant_id: "tenant-1" });
  });
});
