import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listVehicleWorkshopActivityYears, listVehicleWorkshopMonthlyActivity } from "@/lib/vehicleWorkshopMonthlyActivity";

const transport = vi.hoisted(() => ({ fetch: vi.fn<typeof fetch>() }));

vi.mock("@/integrations/supabase/client", async () => {
  const { PostgrestClient } = await import("@supabase/postgrest-js");
  return { supabase: new PostgrestClient("https://workshop.test/rest/v1", { fetch: transport.fetch }) };
});

const tenantId = "test-workshop";
const year = 2026;

function lastRequest() {
  const [input, init] = transport.fetch.mock.calls.at(-1)!;
  return { url: new URL(String(input)), init };
}

beforeEach(() => transport.fetch.mockReset());

afterEach(() => vi.useRealTimers());

describe("monthly workshop activity", () => {
  it("uses the actual confirmed arrival for a planned inspection, in Oman time", async () => {
    transport.fetch.mockResolvedValue(Response.json([
      { id: "001", arrival_date: "2026-02-10", confirmed_at: null },
      { id: "002", arrival_date: "2026-02-28", confirmed_at: "2026-03-31T21:30:00+00:00" },
      { id: "003", arrival_date: "2025-12-02", confirmed_at: "2025-12-31T20:30:00+00:00" },
      { id: "004", arrival_date: "2026-12-31", confirmed_at: "2026-12-31T20:00:00+00:00" },
    ]));
    const signal = new AbortController().signal;
    expect(await listVehicleWorkshopMonthlyActivity({ tenantId, year, metric: "arrival", signal }))
      .toEqual([1, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]);

    const { url, init } = lastRequest();
    expect(url.pathname).toBe("/rest/v1/vehicle_entries");
    expect(init?.method).toBe("GET");
    expect(init?.signal).toBe(signal);
    expect(url.searchParams.get("tenant_id")).toBe(`eq.${tenantId}`);
    expect(url.searchParams.get("deleted_at")).toBe("is.null");
    expect(url.searchParams.get("or")).toContain("arrival_confirmation.neq.pending");
    expect(url.searchParams.get("or")).toContain("arrival_confirmation.eq.confirmed");
    expect(url.searchParams.get("or")).toContain("status.neq.Draft");
    expect(url.searchParams.get("or")).toContain("arrival_confirmation_at.gte.2025-12-31");
    expect(url.searchParams.get("select")).toBe("id,arrival_date,confirmed_at:vehicle_condition->>arrival_confirmation_at");
  });

  it("gets delivery counts by valid final handover time, independent of repair stages", async () => {
    transport.fetch.mockResolvedValue(Response.json([
      { id: "001", delivered_at: "2025-12-31T20:10:00+00:00" },
      { id: "002", delivered_at: "2026-05-31T20:10:00+00:00" },
    ]));

    expect(await listVehicleWorkshopMonthlyActivity({ tenantId, year, metric: "delivered" }))
      .toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);

    const { url } = lastRequest();
    expect(url.pathname).toBe("/rest/v1/vehicle_handover_records");
    expect(url.searchParams.get("tenant_id")).toBe(`eq.${tenantId}`);
    expect(url.searchParams.get("status")).toBe("eq.finalized");
    expect(url.searchParams.get("select")).toBe("id,delivered_at");
    expect(url.searchParams.getAll("delivered_at")).toEqual(["gte.2026-01-01T00:00:00+04:00", "lt.2027-01-01T00:00:00+04:00"]);
  });

  it("reads through the date slice across page boundaries", async () => {
    transport.fetch
      .mockResolvedValueOnce(Response.json(Array.from({ length: 500 }, (_, index) => ({
        id: String(index + 1).padStart(3, "0"),
        arrival_date: "2026-05-30",
      }))))
      .mockResolvedValueOnce(Response.json([{ id: "501", arrival_date: "2026-05-31" }]));

    const months = await listVehicleWorkshopMonthlyActivity({ tenantId, year, metric: "arrival" });
    expect(months[4]).toBe(501);
    expect(transport.fetch).toHaveBeenCalledTimes(2);
    const { url } = lastRequest();
    expect(url.searchParams.get("id")).toBe("gt.500");
    expect(url.searchParams.get("order")).toBe("id.asc");
    expect(url.searchParams.get("limit")).toBe("500");
  });

  it("populates the year range from genuine records across both indicators", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2025-12-31T20:30:00+00:00"));
    transport.fetch
      .mockResolvedValueOnce(Response.json([{ arrival_date: "2023-03-10" }]))
      .mockResolvedValueOnce(Response.json([{ confirmed_at: "2020-12-31T20:10:00+00:00" }]))
      .mockResolvedValueOnce(Response.json([{ delivered_at: "2022-10-12T10:10:00+00:00" }]));

    const years = await listVehicleWorkshopActivityYears({ tenantId });
    expect(years.at(-1)).toBe(2021);
    expect(years).toContain(2023);
    expect(years).toContain(year);
    expect(transport.fetch).toHaveBeenCalledTimes(3);
    for (const [input] of transport.fetch.mock.calls) {
      const url = new URL(String(input));
      expect(url.searchParams.get("tenant_id")).toBe(`eq.${tenantId}`);
      expect(url.searchParams.get("limit")).toBe("1");
    }
  });

  it("surfaces cloud failure without substituting zeros", async () => {
    transport.fetch.mockResolvedValue(Response.json(
      { code: "42501", message: "Permission denied" },
      { status: 403 },
    ));

    await expect(listVehicleWorkshopMonthlyActivity({ tenantId, year, metric: "delivered" }))
      .rejects.toMatchObject({ code: "42501" });
  });
});
