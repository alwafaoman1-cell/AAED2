import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSupervisorActivity } from "@/lib/supervisorActivity";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

const tenantId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const otherUser = "33333333-3333-4333-8333-333333333333";
const item = {
  id: "link-1", actorId: userId, actorName: "Supervisor A", occurredAt: "2026-12-07T08:30:00+00:00",
  category: "upload", action: "file_linked", subjectType: "vehicle_entry", subjectId: tenantId,
  reference: "ENT-110 AB 12345", details: "rear.jpg",
};
const result = { items: [item], total: 27, page: 2, pageSize: 25, supervisors: [{ id: userId, name: "Supervisor A" }] };

describe("supervisor activity read contract", () => {
  beforeEach(() => { rpc.mockReset().mockResolvedValue({ data: result, error: null }); });

  it("sends server filters and keeps the full matching total on a partial page", async () => {
    await expect(fetchSupervisorActivity({
      tenantId, userId, category: "upload", search: "  rear.jpg ", from: "2026-12-01", to: "2026-12-07", page: 2,
    })).resolves.toEqual(result);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("supervisor_activity_page", {
      p_tenant_id: tenantId, p_user_id: userId, p_category: "upload", p_search: "rear.jpg",
      p_from: "2026-12-01", p_to: "2026-12-07", p_page: 2,
    });
  });

  it("leaves missing dates to the server default and preserves a confirmed empty result", async () => {
    rpc.mockResolvedValueOnce({ data: { ...result, items: [], total: 0, page: 1 }, error: null });
    await expect(fetchSupervisorActivity({ tenantId, category: "all", page: 1 })).resolves.toMatchObject({ total: 0, items: [] });
    expect(rpc).toHaveBeenCalledWith("supervisor_activity_page", expect.objectContaining({
      p_from: null, p_to: null, p_category: null, p_user_id: null,
    }));
  });

  it.each([
    { from: "2026-02-30" }, { from: "2026-12-07", to: "2026-12-01" },
    { userId: "supervisor" }, { category: "not-a-category" }, { page: 0 },
    { search: "x".repeat(121) },
  ])("rejects invalid filter input without making a request", async overrides => {
    await expect(fetchSupervisorActivity({ tenantId, page: 1, ...overrides })).rejects.toThrow("SUPERVISOR_ACTIVITY_INVALID_FILTERS");
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    { items: [{ ...item, actorId: otherUser }] }, { items: [{ ...item, category: "expense" }] },
    { items: [{ ...item, occurredAt: "missing" }] }, { items: [item, item] },
    { items: null }, { total: null }, { pageSize: 1000 },
  ])("rejects an unconfirmed or inconsistent page", async changes => {
    rpc.mockResolvedValueOnce({ data: { ...result, ...changes }, error: null });
    await expect(fetchSupervisorActivity({ tenantId, userId, category: "upload", page: 2 }))
      .rejects.toThrow("SUPERVISOR_ACTIVITY_INVALID_RESPONSE");
  });

  it("propagates failure instead of displaying an empty activity log", async () => {
    const error = new Error("SUPERVISOR_ACTIVITY_FORBIDDEN");
    rpc.mockResolvedValueOnce({ data: null, error });
    await expect(fetchSupervisorActivity({ tenantId, page: 1 })).rejects.toBe(error);
  });
});
