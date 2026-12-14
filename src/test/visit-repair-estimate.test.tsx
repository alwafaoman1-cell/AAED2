// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import VisitRepairEstimate from "@/components/insurance/VisitRepairEstimate";
import { estimateDraft, estimatePatch, loadVisitEstimate, saveVisitEstimate } from "@/lib/visitRepairEstimate";

const mock = vi.hoisted(() => ({
  from: vi.fn(), entry: vi.fn(), rpc: vi.fn(), update: vi.fn(), insert: vi.fn(), build: vi.fn(),
  archive: vi.fn(), generate: vi.fn(), download: vi.fn(), mail: vi.fn(), guarded: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mock.from, rpc: mock.rpc, auth: { onAuthStateChange: vi.fn() } } }));
vi.mock("@/lib/vehicleEntryService", () => ({ getVehicleEntry: mock.entry }));
vi.mock("@/lib/repairEstimate", () => ({
  loadRepairEstimateTerms: async () => "Terms", buildRepairEstimateHtml: mock.build,
  isCurrentRepairEstimate: (row: typeof initial) => row.claim_estimate_document_status === "ready",
  saveRepairEstimatePdf: mock.archive, renderRepairEstimatePdf: mock.generate,
}));
vi.mock("@/lib/pdfFileDownload", () => ({ downloadPdfBlob: mock.download }));
vi.mock("@/components/PdfPreviewDialog", () => ({ default: ({ preparedBlob }: { preparedBlob: Blob }) => <div>PDF {preparedBlob.size}</div> }));
vi.mock("@/components/PdfFileLinks", () => ({ default: () => <span>Direct link</span> }));

const scope = { tenantId: "tenant", entryId: "visit", claimId: "claim", vehicleId: "vehicle" };
const entry = { id: "visit", tenant_id: "tenant", insurance_claim_id: "claim", vehicle_id: "vehicle", status: "Issued" };
const number = "ALW-26-00123";
const pdf = new Blob(["%PDF-1.7"], { type: "application/pdf" });
const initial = {
  id: "claim", tenant_id: "tenant", vehicle_id: "vehicle", vehicle_entry_id: "visit", claim_number: "CL-123",
  estimation_type: "auto", estimate_date: "2026-09-02", estimated_cost: 120, estimated_amount: 120,
  status: "pending", approved_amount: 65, updated_at: "v1", upl_items: [],
  claim_estimate_document_status: "draft", claim_estimate_number: number, claim_estimate_storage_path: null,
};
let claim = { ...initial };

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage("en");
  claim = { ...initial };
  mock.entry.mockResolvedValue(entry);
  mock.from.mockImplementation((table: string) => {
    if (table === "claim_audit_logs") return { insert: mock.insert.mockResolvedValue({ error: null }) };
    if (table !== "insurance_claims") throw new Error("Unexpected table " + table);
    const query = {
      select: () => query, eq: (key: string, value: string) => { mock.guarded(key, value); return query; },
      is: () => query, single: async () => ({ data: { ...claim } }),
      update: (patch: Record<string, unknown>) => { mock.update(patch); return query; },
      maybeSingle: async () => {
        claim = { ...claim, ...mock.update.mock.lastCall![0], updated_at: "v2" };
        return { data: { id: claim.id, updated_at: claim.updated_at } };
      },
    };
    return query;
  });
  mock.rpc.mockImplementation(async (name: string) => {
    if (name === "reserve_claim_estimate_number") claim = { ...claim, claim_estimate_number: number, updated_at: "v3" };
    return { data: { number, historical_conflict: false } };
  });
  mock.build.mockReturnValue("<main>Estimate</main>");
  mock.generate.mockResolvedValue(pdf);
  mock.archive.mockImplementation(async () => {
    claim = { ...claim, updated_at: "v4", claim_estimate_storage_path: "path", claim_estimate_document_status: "ready" };
    return { blob: pdf, path: "path", updatedAt: "v4" };
  });
});
afterEach(cleanup);

function show(props = {}) {
  return render(<QueryClientProvider client={new QueryClient()}>
    <MemoryRouter><VisitRepairEstimate {...scope} userId="actor" allowWrite blocked={false} onSend={mock.mail} {...props} /></MemoryRouter>
  </QueryClientProvider>);
}
async function open() {
  fireEvent.click(screen.getByRole("button", { name: "Repair estimate" }));
  return within(await screen.findByRole("dialog"));
}

describe("visit estimate", () => {
  it("opens from the register without reserving, uploading or modifying a record", async () => {
    show({ initialOpen: true });
    expect(await screen.findByRole("dialog")).toBeVisible();
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.archive).not.toHaveBeenCalled();
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it("validates OMR, UPL item totals and dates without patching approvals or the claim number", () => {
    const base = { type: "lump_sum" as const, date: "2026-12-14", amount: "١٢٣٫٤٥٦", items: [] };
    expect(estimatePatch(base)).toEqual({ estimate_date: base.date, estimation_type: "lump_sum", estimated_amount: 123.456, estimated_cost: 123.456, upl_items: [] });
    for (const amount of ["", "1.", "-1", "a02", "1.2312"]) expect(estimatePatch({ ...base, amount })).toBeNull();
    expect(estimatePatch({ ...base, date: "2026-02-31" })).toBeNull();
    expect(estimatePatch({ ...base, type: "upl" })).toBeNull();
    expect(estimatePatch({ ...base, type: "upl", items: [{ description: "Paint", quantity: 3, unit_price: 2.215 }] })?.estimated_cost).toBe(6.645);
  });

  it("does not infer a claim or query the backend for an unlinked visit", () => {
    show({ claimId: null });
    expect(screen.getByRole("link", { name: /Independent estimates/ })).toHaveAttribute("href", "/insurance/independent-estimates");
    expect(mock.from).not.toHaveBeenCalled();
  });

  it("rejects conflicting visit ids, redirected claims, tenant mismatches and stale writes", async () => {
    mock.entry.mockResolvedValueOnce({ ...entry, converted_claim_id: "other" });
    await expect(loadVisitEstimate(scope)).rejects.toThrow("VISIT_ESTIMATE_LINK");
    claim.vehicle_entry_id = "other";
    await expect(loadVisitEstimate(scope)).rejects.toThrow("VISIT_ESTIMATE_LINK");
    claim = { ...initial, tenant_id: "other" };
    await expect(loadVisitEstimate(scope)).rejects.toThrow("VISIT_ESTIMATE_LINK");
    claim = { ...initial };
    const loaded = await loadVisitEstimate(scope);
    claim.updated_at = "v-other";
    await expect(saveVisitEstimate(scope, loaded.claim, estimateDraft(loaded.claim))).rejects.toThrow("VISIT_ESTIMATE_STALE");
    expect(mock.update).not.toHaveBeenCalled();
  });

  it("only creates on request, reserves once, then archives and previews the verified version", async () => {
    claim.claim_estimate_number = null;
    show();
    const dialog = await open();
    expect(mock.rpc).not.toHaveBeenCalled();
    fireEvent.change(dialog.getByLabelText("Estimate (OMR)"), { target: { value: "130.500" } });
    const create = dialog.getByRole("button", { name: "Create and preview" });
    fireEvent.click(create);
    fireEvent.click(create);
    expect(await dialog.findByText("Direct link")).toBeVisible();
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("reserve_claim_estimate_number", { p_claim_id: "claim" });
    expect(mock.guarded).toHaveBeenCalledWith("updated_at", "v1");
    expect(mock.update).toHaveBeenCalledTimes(1);
    expect(mock.insert).toHaveBeenCalledWith(expect.objectContaining({ user_id: "actor", claim_id: "claim", vehicle_id: "vehicle" }));
    expect(mock.archive).toHaveBeenCalledWith(expect.objectContaining({ number, expectedUpdatedAt: "v3" }));
    expect(await screen.findByText("PDF 8")).toBeVisible();
    expect(claim).toMatchObject({ estimated_cost: 130.5, approved_amount: 65, claim_estimate_number: number });
  });

  it("blocks changes before writing when an existing number has a historical conflict", async () => {
    const loaded = await loadVisitEstimate(scope);
    mock.rpc.mockResolvedValueOnce({ data: { number, historical_conflict: true } });
    await expect(saveVisitEstimate(scope, loaded.claim, estimateDraft(loaded.claim))).rejects.toThrow("VISIT_ESTIMATE_NUMBER");
    expect(mock.update).not.toHaveBeenCalled();
  });

  it("debounces edits into one guarded save, reads back, then reopens the same estimate from the cloud", async () => {
    const first = show();
    const dialog = await open();
    const amount = dialog.getByLabelText("Estimate (OMR)");
    fireEvent.change(amount, { target: { value: "2" } });
    fireEvent.change(amount, { target: { value: "245" } });
    expect(dialog.getByRole("button", { name: "Download estimate" })).toBeDisabled();
    await waitFor(() => expect(mock.insert).toHaveBeenCalledOnce(), { timeout: 2500 });
    expect(mock.update).toHaveBeenCalledOnce();
    expect(mock.entry).toHaveBeenCalledTimes(3);
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("get_claim_estimate_number_state", { p_claim_id: "claim" });
    expect(mock.archive).not.toHaveBeenCalled();
    first.unmount();
    show();
    const fresh = await open();
    expect(fresh.getByLabelText("Estimate (OMR)")).toHaveValue("245");
    fireEvent.click(fresh.getByRole("button", { name: "Engineer email" }));
    await waitFor(() => expect(mock.mail).toHaveBeenCalledOnce());
  });

  it("rechecks the visit and claim before opening the existing engineer composer", async () => {
    show();
    const dialog = await open();
    mock.entry.mockResolvedValueOnce({ ...entry, insurance_claim_id: "other" });
    fireEvent.click(dialog.getByRole("button", { name: "Engineer email" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("Unable to verify");
    expect(mock.mail).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
  });

  it("downloads the same prepared Arabic PDF with no duplicate number or claim update", async () => {
    await i18n.changeLanguage("ar");
    show();
    fireEvent.click(screen.getByRole("button", { name: "تحميل التقدير" }));
    await waitFor(() => expect(mock.download).toHaveBeenCalledWith(pdf, "Estimate-" + number + ".pdf"));
    expect(mock.build).toHaveBeenCalledWith(expect.objectContaining({ id: "claim" }), { number, language: "ar", terms: "Terms" });
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("get_claim_estimate_number_state", { p_claim_id: "claim" });
    expect(mock.update).not.toHaveBeenCalled();
  });

  it("refreshes the existing PDF exactly once when the operator finishes an edit before the debounce", async () => {
    show();
    const dialog = await open();
    fireEvent.change(dialog.getByLabelText("Estimate (OMR)"), { target: { value: "98.125" } });
    fireEvent.click(dialog.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mock.update).toHaveBeenCalledOnce();
    expect(mock.archive).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ number, expectedUpdatedAt: "v2" }));
    expect(claim.estimated_cost).toBe(98.125);
  });

  it("exports a different rendering of a current PDF without replacing its archive", async () => {
    claim.claim_estimate_document_status = "ready";
    show();
    fireEvent.click(screen.getByRole("button", { name: "Download estimate" }));
    await waitFor(() => expect(mock.download).toHaveBeenCalledOnce());
    expect(mock.generate).toHaveBeenCalledOnce();
    expect(mock.archive).not.toHaveBeenCalled();
  });

  it("keeps download available if the guarded archive RPC is missing, with an explicit warning", async () => {
    mock.archive.mockRejectedValueOnce({ code: "PGRST202" });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Download estimate" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Local PDF only");
    expect(mock.download).toHaveBeenCalledOnce();
    expect(mock.update).not.toHaveBeenCalled();
  });

  it.each([{ allowWrite: false, status: "ready" }, { allowWrite: true, status: "sent" }])("does not overwrite protected estimates (%s)", async ({ allowWrite, status }) => {
    claim.claim_estimate_document_status = status;
    show({ allowWrite });
    const dialog = await open();
    expect(dialog.getByLabelText("Estimate (OMR)")).toBeDisabled();
    fireEvent.click(dialog.getByRole("button", { name: "Download estimate" }));
    await waitFor(() => expect(mock.download).toHaveBeenCalledOnce());
    expect(mock.archive).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
  });
});
