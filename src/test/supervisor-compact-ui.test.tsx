// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SupervisorVehicleCard } from "@/components/supervisor/SupervisorVehicleCard";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { useSupervisorTheme } from "@/hooks/useSupervisorTheme";
import type { SupervisorVehicle } from "@/lib/supervisorWorkspace";
import i18n from "@/i18n";
const projection = vi.hoisted(() => ({ centerTab: vi.fn(), savePhoto: vi.fn(), role: "supervisor" }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ profile: { role: projection.role } }),
}));
vi.mock("@/lib/supervisorVehiclePhotos", () => ({ saveSupervisorVehiclePhoto: projection.savePhoto }));
vi.mock("@/lib/vehicleVisitLifecycle", () => ({ getVehicleCenterTab: projection.centerTab }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: vi.fn(), auth: { onAuthStateChange: vi.fn() } } }));
vi.mock("@/lib/supervisorWorkspace", () => ({ supervisorCanOpenAction: (row: SupervisorVehicle, action: string) =>
  action === "messages" ? Boolean(row.entryId || row.claimId) : action === "stages" || action === "location" ? Boolean(row.entryId)
    : action === "expense" ? Boolean(row.entryId || row.workOrderId) : Boolean(row.workOrderId) }));
const row: SupervisorVehicle = { key: "one", entryId: "one", number: "ENT-1", workOrderNumber: "WO-I-26-0124", workOrderId: "order",
  customer: "Customer", vehicle: "Toyota RAV4", plate: "RR 12345", country: "OM", arrivalDate: "2026-10-21", channel: "insurance",
  custody: "in_workshop", stage: "arrived", review: false, legacy: false };
const permissions = { expense: true, stages: true, workOrder: true, entry: true, messages: true };
beforeEach(async () => { projection.centerTab.mockReset(); projection.savePhoto.mockReset(); projection.centerTab.mockReturnValue("in_workshop"); projection.role = "supervisor"; await i18n.changeLanguage("en"); });
afterEach(cleanup);
describe("compact supervisor card", () => {
  it("keeps complete references, separate day counters, and primary actions in the workspace", () => {
    const action = vi.fn();
    const { container } = render(<SupervisorVehicleCard row={row} permissions={permissions} onAction={action} onOpenEntry={vi.fn()} milestones={[]} now={Date.parse("2026-11-06T08:00:00+04:00")} />);
    expect(screen.getByText("WO-I-26-0124").className).toContain("whitespace-nowrap");
    expect(screen.getByText("WO-I-26-0124")).toHaveClass("text-destructive", "font-bold");
    expect(container.querySelector('[data-clock="arrivalAge"]')?.getAttribute("data-tone")).toBe("overdue");
    expect(screen.getByText("No approval date")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Update stage" }));
    expect(action).toHaveBeenCalledWith("stages", row);
    fireEvent.click(screen.getByRole("button", { name: /Actual location/ }));
    expect(action).toHaveBeenCalledWith("location", row);
    expect(screen.queryByRole("button", { name: "Add expense" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Add expense" }));
    expect(action).toHaveBeenCalledWith("expense", row);
    expect(container.querySelector('a[href^="/work-orders"],a[href^="/insurance"],a[href^="/accounting"]')).toBeNull();
    expect(screen.getByRole("button", { name: "More actions" })).toBeTruthy();
  });
  it.each([
    ["with_customer", "supervisor", true], ["with_customer", "technician", false],
    ["awaiting_arrival", "supervisor", false], ["delivered", "supervisor", false],
  ] as const)("routes the inspection action from %s for %s", (tab, role, allowed) => {
    projection.centerTab.mockReturnValue(tab);
    projection.role = role;
    const entry = { id: "one", entry_number: "ENT-1", status: "Issued", vehicle_id: "vehicle",
      vehicle_location: "مع العميل", insurance_claim_id: "claim", claim: { status: "pending", vehicle_presence_status: "with_customer" } };
    const visit = { entry, workflow: null, stage: "approved", operationalStage: "approved",
      reviewReason: null, hasFinalHandover: tab === "delivered", hasSignedTemporaryRelease: true } as const;
    function InspectionDestination() {
      const { state, search } = useLocation();
      return <p>{state?.fromSupervisor ? "Supervisor" : "Other"} {search}</p>;
    }
    render(<MemoryRouter initialEntries={["/supervisor"]}><Routes>
      <Route path="/supervisor" element={<SupervisorVehicleCard row={{ ...row, custody: "with_customer", visit }}
        permissions={permissions} onAction={vi.fn()} onOpenEntry={vi.fn()} />} />
      <Route path="/inspection/insurance/new" element={<InspectionDestination />} />
    </Routes></MemoryRouter>);
    const link = screen.queryByRole("link", { name: "Vehicle inspection · ENT-1" });
    if (allowed) {
      expect(link).toHaveAttribute("href", "/inspection/insurance/new?entry=one");
      fireEvent.click(link!);
      expect(screen.getByText("Supervisor ?entry=one")).toBeInTheDocument();
    } else {
      expect(link).toBeNull();
    }
  });
  it("does not bypass permissions or make an unconfirmed order editable", () => {
    render(<SupervisorVehicleCard row={{ ...row, workOrderId: undefined }} permissions={{ ...permissions, stages: false, expense: false }} onAction={vi.fn()} onOpenEntry={vi.fn()} />);
    expect((screen.getByRole("button", { name: "Update stage" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "Enter" });
    expect(screen.getByRole("menuitem", { name: "Add expense" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("menuitem", { name: "Photos" })).toBeNull();
  });
  it("keeps the visit reference neutral when no work-order number is available", () => {
    render(<SupervisorVehicleCard row={{ ...row, workOrderNumber: undefined }} permissions={permissions} onAction={vi.fn()} onOpenEntry={vi.fn()} />);
    expect(screen.getByText("ENT-1")).not.toHaveClass("text-destructive");
  });
  it.each([
    { stage: "delivered", custody: "with_customer", location: "مع العميل", handover: true, review: false, confirmed: true },
    { stage: "ready", custody: "with_customer", location: "مع العميل", handover: true, review: false, confirmed: false },
    { stage: "delivered", custody: "with_customer", location: "مع العميل", handover: false, review: false, confirmed: false },
    { stage: "delivered", custody: "with_customer", location: "داخل الورشة", handover: true, review: false, confirmed: false },
    { stage: "delivered", custody: "needs_review", location: "مع العميل", handover: true, review: true, confirmed: false },
  ] as const)("marks recorded exit only after verified delivery: $stage, $location, $handover, $review", ({ stage, custody, location, handover, review, confirmed }) => {
    const visit = { entry: { id: "one", vehicle_location: location }, workflow: null, stage,
      operationalStage: stage, reviewReason: review ? "custody_conflict" : null, hasFinalHandover: handover };
    render(<SupervisorVehicleCard row={{ ...row, stage, custody, review, visit }} permissions={permissions} onAction={vi.fn()} onOpenEntry={vi.fn()} />);
    const badge = screen.queryByText("Delivered · exit recorded");
    expect(Boolean(badge)).toBe(confirmed);
    if (confirmed) {
      expect(badge).toHaveClass("text-success");
      expect(screen.getByRole("article")).toHaveClass("border-s-4");
    }
  });
  it.each([
    { reviewReturn: true, finalized: true, badge: true },
    { reviewReturn: true, finalized: false, badge: false },
    { reviewReturn: false, finalized: true, badge: false },
  ])("keeps the claim-link warning separate from a proven review exit: $reviewReturn, $finalized", ({ reviewReturn, finalized, badge }) => {
    const visit = {
      entry: { id: "one", vehicle_location: "مع العميل",
        vehicle_condition: reviewReturn ? { review_return: { source_handover_id: "prior-handover" } } : {} },
      workflow: null, stage: "needs_review", operationalStage: "delivered",
      reviewReason: "claim_link_conflict", hasFinalHandover: finalized,
    } as const;
    render(<SupervisorVehicleCard row={{ ...row, stage: visit.operationalStage, custody: "needs_review", review: true, visit }}
      permissions={permissions} onAction={vi.fn()} onOpenEntry={vi.fn()} />);
    expect(Boolean(screen.queryByText("Delivered · exit recorded"))).toBe(badge);
    expect(screen.getByText("Visit needs review. Check the record before operational actions.")).toBeTruthy();
  });
  it.each([
    { stage: "ready", source: "Take a photo", capture: true },
    { stage: "delivered", source: "Choose from gallery", capture: false },
    { stage: "cancelled", source: "Take a photo", capture: true },
  ] as const)("adds a photo with $source when $stage without advancing the stage", async ({ stage, source, capture }) => {
    const saved = vi.fn();
    const onAction = vi.fn();
    let confirmUpload: (item: { id: string }) => void = () => {};
    projection.savePhoto.mockImplementation(() => new Promise(resolve => { confirmUpload = resolve; }));
    const current = { ...row, stage, workOrderId: undefined, workOrderNumber: undefined };
    const { container } = render(<SupervisorVehicleCard row={current} permissions={permissions} onAction={onAction} onOpenEntry={vi.fn()} onPhotoSaved={saved} />);
    const camera = screen.getByRole("button", { name: "Add photo to vehicle file" });
    const cameraInput = container.querySelector<HTMLInputElement>('input[type="file"][capture="environment"]')!;
    const galleryInput = container.querySelector<HTMLInputElement>('input[type="file"]:not([capture])')!;
    expect(cameraInput).toHaveAttribute("accept", "image/*");
    expect(galleryInput).toHaveAttribute("accept", "image/*");
    const input = capture ? cameraInput : galleryInput;
    const opensChooser = vi.spyOn(input, "click");
    const otherChooser = vi.spyOn(capture ? galleryInput : cameraInput, "click");
    expect(camera).toBeEnabled();
    fireEvent.keyDown(camera, { key: "Enter" });
    expect(opensChooser).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: source }));
    expect(opensChooser).toHaveBeenCalledTimes(1);
    expect(otherChooser).not.toHaveBeenCalled();
    const image = new File(["camera fixture"], "capture.jpg", { type: "image/jpeg" });
    fireEvent.change(input, { target: { files: [image] } });
    await waitFor(() => expect(projection.savePhoto).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ entryId: current.entryId, file: image })));
    expect(camera).toBeDisabled();
    expect(screen.queryByText("Photo saved to the vehicle file.")).toBeNull();
    expect(onAction).not.toHaveBeenCalled();
    confirmUpload({ id: "confirmed-photo" });
    expect(await screen.findByText("Photo saved to the vehicle file.")).toBeInTheDocument();
    expect(saved).toHaveBeenCalledExactlyOnceWith(current);
  });
  it("keeps a failed capture for retry and requires a saved visit and permission", async () => {
    const callback = vi.fn();
    const { container, rerender } = render(<SupervisorVehicleCard row={row} permissions={permissions} onAction={vi.fn()} onOpenEntry={vi.fn()} onPhotoSaved={callback} />);
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const image = new File(["same image"], "retry.jpg", { type: "image/jpeg" });
    projection.savePhoto.mockRejectedValueOnce(new Error("network unavailable")).mockResolvedValueOnce({ id: "photo" });
    fireEvent.change(input, { target: { files: [image] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not confirm the photo was saved.");
    expect(callback).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry upload" }));
    expect(await screen.findByText("Photo saved to the vehicle file.")).toBeInTheDocument();
    expect(projection.savePhoto.mock.calls.map(([request]) => request.file)).toEqual([image, image]);
    rerender(<SupervisorVehicleCard row={{ ...row, entryId: undefined }} permissions={permissions} onAction={vi.fn()} onOpenEntry={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Add photo to vehicle file" })).toBeDisabled();
    rerender(<SupervisorVehicleCard row={row} permissions={{ ...permissions, entry: false }} onAction={vi.fn()} onOpenEntry={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Add photo to vehicle file" })).toBeDisabled();
  });
  it("has fully translated Arabic labels and the same color thresholds", async () => {
    await i18n.changeLanguage("ar");
    const { container } = render(<SupervisorVehicleCard row={row} permissions={permissions} onAction={vi.fn()} onOpenEntry={vi.fn()} milestones={[]} now={Date.parse("2026-11-20T08:00:00+04:00")} />);
    expect(screen.getByRole("button", { name: "تحديث المرحلة" })).toBeTruthy();
    const camera = screen.getByRole("button", { name: "إضافة صورة إلى ملف المركبة" });
    expect(camera).toBeEnabled();
    fireEvent.keyDown(camera, { key: "Enter" });
    expect(screen.getByRole("menuitem", { name: "التقاط بالكاميرا" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "اختيار من الاستوديو" })).toBeInTheDocument();
    expect(screen.getByText("أكثر من 25 يومًا — متابعة عاجلة")).toBeTruthy();
    expect(container.querySelector('[data-clock="arrivalAge"]')?.getAttribute("data-tone")).toBe("critical");
  });
  it.each(["with_customer", "in_workshop"])("uses the central confirmed custody result for the pending badge and arrival clock at %s", tab => {
    const visit = { entry: { id: "one", vehicle_location: "مع العميل", vehicle_condition: { visit_purpose: "inspection", arrival_confirmation: "pending" } },
      workflow: null, stage: "arrived" as const, operationalStage: "arrived" as const, reviewReason: null,
      hasFinalHandover: false, hasSignedTemporaryRelease: tab === "with_customer" };
    projection.centerTab.mockReturnValue(tab);
    const { container } = render(<SupervisorVehicleCard row={{ ...row, visit }} permissions={permissions} onAction={vi.fn()} onOpenEntry={vi.fn()} milestones={[]} now={Date.parse("2026-11-06T08:00:00+04:00")} />);
    expect(screen.getByText("Arrived")).toBeTruthy();
    expect(container.querySelector('[data-clock="arrivalAge"]')?.getAttribute("data-tone")).toBe("overdue");
    expect(projection.centerTab).toHaveBeenCalledWith(visit);
    expect(visit.entry.vehicle_condition.arrival_confirmation).toBe("pending");
  });
  it("keeps a genuine prepared arrival unconfirmed in both the badge and clock", () => {
    projection.centerTab.mockReturnValue("awaiting_arrival");
    const visit = { entry: { id: "one", vehicle_location: "مع العميل", vehicle_condition: { visit_purpose: "inspection", arrival_confirmation: "pending" } },
      workflow: null, stage: "arrived" as const, operationalStage: "arrived" as const, reviewReason: null, hasFinalHandover: false };
    const { container } = render(<SupervisorVehicleCard row={{ ...row, visit }} permissions={permissions} onAction={vi.fn()} onOpenEntry={vi.fn()} milestones={[]} />);
    expect(screen.queryByText("Arrived")).toBeNull();
    expect(screen.getByText("Date not confirmed")).toBeTruthy();
    expect(container.querySelector('[data-clock="arrivalAge"]')?.getAttribute("data-tone")).toBe("unknown");
  });
});
describe("route-scoped low-glare theme", () => {
  function Theme() { useSupervisorTheme(); return null; }
  it("applies to portal dialogs and is removed when leaving Supervisor, without persisting operational data", () => {
    const { unmount } = render(<Theme />);
    expect(document.documentElement.dataset.workspace).toBe("supervisor");
    unmount(); expect(document.documentElement.dataset.workspace).toBeUndefined();
  });
});
