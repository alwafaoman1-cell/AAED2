// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VehicleVisitControlPanel } from "@/pages/vehicle-entry/VehicleVisitControlPanel";
import i18n from "@/i18n";

const mocks = vi.hoisted(() => ({ detail: vi.fn(), advance: vi.fn(), reconcile: vi.fn(), staff: vi.fn(), resolveOrder:vi.fn(), managerContext:vi.fn(), managerAdjust:vi.fn(), profile:null as any, roles: ["admin"] as string[] }));
const recordedReturn = vi.hoisted(() => vi.fn());
vi.mock("@/lib/vehicleCancelledClaimReturn", async (original) => ({
  ...await original<typeof import("@/lib/vehicleCancelledClaimReturn")>(),
  getCancelledClaimVehicleReturn: recordedReturn,
}));
vi.mock('@/lib/vehicleVisitManager',async original=>({...await original<object>(),getVehicleVisitManagerContext:mocks.managerContext,adjustVehicleVisitManager:mocks.managerAdjust}));
vi.mock('@/lib/workOrderListActions',()=>({resolveWorkOrderListAction:mocks.resolveOrder}));
vi.mock('@/components/workorders/VehicleDeliveryReceiptDialog',()=>({default:()=> <div>Canonical vehicle handover form</div>}));
vi.mock('@/components/workorders/WorkOrderStatusDialog',()=>({default:()=> <div>Canonical work order review form</div>}));
vi.mock("@/lib/vehicleVisitLifecycle", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/vehicleVisitLifecycle")>();
  return {
    ...real,
    getVehicleVisitDetail: mocks.detail,
    advanceVehicleVisit: mocks.advance,
    reconcileVehicleVisitCustody: mocks.reconcile,
    listVehicleVisitStaff: mocks.staff,
  };
});
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-1" }, profile:mocks.profile, hasRole: (...roles: string[]) => roles.some((role) => mocks.roles.includes(role)) }),
}));

function visit(stage: "arrived" | "approved", revision: number, persisted = true) {
  return {
    entry: { id: "entry-1", entry_number: "TEST-1", vehicle_id: "vehicle-1", vehicle_location: "داخل الورشة", insurance_claim_id: "claim-1",
      claim: { id: "claim-1", claim_number: "TEST-C", status: "approved", vehicle_id: "vehicle-1", vehicle_presence_status: "in_workshop" },
      work_order: { id: "order-1", order_number: "TEST-W", status: "received", vehicle_id: "vehicle-1" } },
    workflow: persisted ? { entry_id: "entry-1", stage, revision, review_reason: null } : null,
    stage, reviewReason: null, hasFinalHandover: false, transitions: [], handovers: [], releases: [],
    documents: [], documentFiles: [], expenses: [], cashInvoices: [], insuranceInvoices: [], mediaCount: 0,
  };
}

function renderPanel(presentation: "default" | "workspace" = "default") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter><VehicleVisitControlPanel entryId="entry-1" presentation={presentation} /></MemoryRouter></QueryClientProvider>);
}

beforeEach(async () => {
  await i18n.changeLanguage("ar");
  mocks.detail.mockReset(); mocks.advance.mockReset(); mocks.reconcile.mockReset(); mocks.staff.mockReset();
  recordedReturn.mockReset();
  mocks.roles = ["admin"];mocks.resolveOrder.mockReset();mocks.resolveOrder.mockResolvedValue({cloudId:'order-1',vehicleId:'vehicle-1'});
  mocks.profile=null;mocks.managerContext.mockReset();mocks.managerAdjust.mockReset();
  mocks.staff.mockResolvedValue([{ user_id: "user-1", full_name: "Test Manager" }]);
  Object.defineProperty(window, "matchMedia", { writable: true, value: vi.fn().mockImplementation(() => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() })) });
});

describe("vehicle visit transition panel", () => {
  it("uses a lightweight shared workspace projection while preserving stages and primary approval", async () => {
    mocks.profile = { tenant_id: "tenant-1", user_id: "user-1", role: "manager" }; mocks.roles = ["manager"];
    const pending: any = visit("arrived", 0);
    pending.operationalStage = "arrived"; pending.entry.tenant_id = "tenant-1"; pending.entry.claim.status = "pending";
    mocks.detail.mockResolvedValue(pending);
    renderPanel("workspace");
    await screen.findByRole("button", { name: i18n.t("vehicleVisitWorkspace.approval") });
    expect(mocks.detail).toHaveBeenCalledWith("entry-1", { includeOperationalFile: false });
    expect(screen.getByRole("list", { name: i18n.t("vehicleVisit.stage") })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: i18n.t("vehicleVisit.operationalFile") })).toBeNull();
    expect(screen.queryByText(i18n.t("vehicleVisit.insuranceFlow"))).toBeNull();
    const cancellation = screen.getByRole("button", { name: i18n.t("vehicleVisitWorkspace.cancelClaim") });
    expect(cancellation.closest("details")).not.toHaveAttribute("open");
    expect(mocks.advance).not.toHaveBeenCalled();
  });
  it('uses the existing location choices to open a fresh audited manager correction at a later stage and hides the old blocked Back action',async()=>{
    mocks.profile={tenant_id:'tenant-1',user_id:'user-1',role:'manager'};mocks.roles=['manager'];
    const ready:any={...visit('approved',2),stage:'ready',operationalStage:'ready'};ready.workflow.stage='ready';ready.entry.work_order.status='completed';
    mocks.detail.mockResolvedValue(ready);mocks.managerContext.mockResolvedValue({entry_id:'entry-1',tenant_id:'tenant-1',vehicle_id:'vehicle-1',stage:'ready',presence:'in_workshop',workflow_revision:2,entry_updated_at:'2026-11-15T07:00:00Z',stage_dates:{arrived:'2026-11-15T04:00:00Z',ready:'2026-11-15T07:00:00Z'},editable:true,is_review:false,intake_signed:true,manager_adjustment:null,last_changed_at:null});
    renderPanel();fireEvent.click(await screen.findByRole('button',{name:'مع العميل'}));
    expect(await screen.findByLabelText('موقع المركبة الفعلي')).toHaveValue('with_customer');
    expect(mocks.managerContext).toHaveBeenCalledWith('entry-1','tenant-1');expect(mocks.managerAdjust).not.toHaveBeenCalled();expect(mocks.advance).not.toHaveBeenCalled();
    expect(screen.queryByRole('button',{name:i18n.t('vehicleVisit.back')})).toBeNull();expect(screen.queryByText(i18n.t('supervisorWorkspace:reverseSourceFirst'))).toBeNull();
  });
  it('opens the existing handover form from the next-stage button without creating a delivery transition first',async()=>{
    const ready:any={...visit('approved',2),stage:'ready',operationalStage:'ready'};ready.workflow.stage='ready';
    Object.assign(ready.entry,{tenant_id:'tenant-1',work_order_id:'order-1'});
    Object.assign(ready.entry.work_order,{status:'completed',tenant_id:'tenant-1',vehicle_entry_id:'entry-1',claim_id:'claim-1',work_order_type:'insurance'});
    mocks.detail.mockResolvedValue(ready);renderPanel();
    const next=await screen.findByRole('button',{name:/الانتقال للمرحلة التالية/});expect(next.hasAttribute('disabled')).toBe(false);
    expect(screen.queryByRole('button',{name:i18n.t('vehicleVisitWorkspace.delivery')})).toBeNull();
    fireEvent.click(next);await screen.findByText('Canonical vehicle handover form');
    expect(mocks.advance).not.toHaveBeenCalled();
  });
  it.each(['default','workspace'] as const)('routes a historical ready/received conflict to explicit work-order review in %s, never automatic delivery',async(presentation)=>{
    const ready:any={...visit('approved',2),stage:'ready',operationalStage:'ready'};ready.workflow.stage='ready';
    Object.assign(ready.entry,{tenant_id:'tenant-1',work_order_id:'order-1'});
    Object.assign(ready.entry.work_order,{status:'received',work_completed_at:'2026-07-30T00:00:00Z',tenant_id:'tenant-1',vehicle_entry_id:'entry-1',claim_id:'claim-1',work_order_type:'insurance'});
    mocks.detail.mockResolvedValue(ready);renderPanel();
    fireEvent.click(await screen.findByRole('button',{name:i18n.t('vehicleVisitWorkspace.reviewOrder')}));
    await screen.findByText('Canonical work order review form');expect(mocks.advance).not.toHaveBeenCalled();
    expect(screen.queryByText('Canonical vehicle handover form')).toBeNull();
  });
  it("shows the review badge once rather than duplicating the stage and warning badge", async () => {
    mocks.detail.mockResolvedValue({...visit("arrived", 0),operationalStage:"needs_review",reviewReason:"work_order_link_conflict"});
    renderPanel();
    await screen.findByText(i18n.t("vehicleVisit.work_order_link_conflict"));
    expect(screen.getAllByText(i18n.t("vehicleVisit.needs_review"))).toHaveLength(1);
  });
  it.each(["admin", "manager", "insurance"])("explains the signed cancellation and scopes the physical return action to managers (%s)", async (role) => {
    mocks.roles = [role];
    const restored = visit("arrived", 2);
    mocks.detail.mockResolvedValue({
      ...restored, stage: "needs_review", operationalStage: "needs_review", reviewReason: "source_regressed",
      entry: {
        ...restored.entry, status: "Issued", tenant_id: "tenant-1", work_order: null,
        claim: { ...restored.entry.claim, status: "pending", tenant_id: "tenant-1", cancelled_handover_signed_at: "2025-11-28T06:00:00Z" },
      },
      workflow: { ...restored.workflow, stage: "cancelled", review_reason: "source_regressed", tenant_id: "tenant-1", vehicle_id: "vehicle-1" },
      transitions: [{ id: "cancel-event", revision: 2, from_stage: "arrived", to_stage: "cancelled", source: "claim", occurred_at: "2025-11-28T05:59:00Z" }],
    });
    renderPanel();
    await screen.findByText(i18n.t("vehicleVisit.reopenedClaimSignedExit"));
    const button = screen.queryByRole("button", { name: "تسجيل عودة بعد الإلغاء" });
    if (role === "insurance") {
      expect(button).toBeNull();
      expect(screen.getByText(i18n.t("vehicleVisit.reopenedClaimReviewManager"))).toBeInTheDocument();
    } else {
      expect(button).toBeInTheDocument();
      fireEvent.click(button!);
      expect(screen.getByLabelText("تاريخ ووقت العودة الفعلية بتوقيت عُمان")).toHaveValue("");
    }
    expect(mocks.advance).not.toHaveBeenCalled();
  });
  it.each(["missing-pointer", "wrong-result", "matching-result"])("only opens a return visit confirmed against the archived workflow (%s)", async (result) => {
    mocks.profile = { tenant_id: "tenant-1" };
    const returnedEntryId = "00000000-0000-4000-8000-000000000004";
    const original = visit("arrived", 2);
    mocks.detail.mockResolvedValue({
      ...original, stage: "cancelled", operationalStage: "cancelled",
      entry: { ...original.entry, status: "Cancelled", tenant_id: "tenant-1", claim: null, work_order: null },
      workflow: {
        ...original.workflow, stage: "cancelled", tenant_id: "tenant-1", vehicle_id: "vehicle-1",
        cancelled_claim_return_entry_id: result === "missing-pointer" ? null : returnedEntryId,
      },
    });
    recordedReturn.mockResolvedValue({
      entry_id: result === "matching-result" ? returnedEntryId : "00000000-0000-4000-8000-000000000005",
    });
    renderPanel();
    await screen.findByRole("link", { name: "TEST-1" });
    const name = i18n.t("vehicleVisit.openCancelledClaimReturn");
    if (result === "missing-pointer") {
      expect(recordedReturn).not.toHaveBeenCalled();
      expect(screen.queryByRole("link", { name })).not.toBeInTheDocument();
    } else if (result === "wrong-result") {
      await waitFor(() => expect(recordedReturn).toHaveBeenCalledWith("entry-1"));
      expect(screen.queryByRole("link", { name })).not.toBeInTheDocument();
    } else {
      expect(await screen.findByRole("link", { name })).toHaveAttribute("href", `/vehicle-entry/${returnedEntryId}`);
    }
  });
  it("shows the handover prerequisite once and keeps its inline action accessible", async () => {
    const ready=visit("approved", 2);
    ready.entry.work_order.status="completed";
    mocks.detail.mockResolvedValue({...ready,stage:"ready",operationalStage:"ready",workflow:{...ready.workflow,stage:"ready"}});
    renderPanel();
    await screen.findByRole("button",{name:i18n.t("vehicleVisitWorkspace.delivery")});
    expect(screen.getAllByText(i18n.t("vehicleVisit.signedHandoverRequired"))).toHaveLength(1);
  });
  it("opens a recorded transition and confirms the cloud read-back before updating the stage", async () => {
    mocks.detail.mockResolvedValueOnce(visit("arrived", 0)).mockResolvedValueOnce(visit("approved", 1));
    mocks.advance.mockResolvedValue({ entry_id: "entry-1", stage: "approved", revision: 1 });
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: /الانتقال للمرحلة التالية/ }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("ملاحظات"), { target: { value: "موافقة التأمين مؤكدة" } });
    fireEvent.click(screen.getByRole("button", { name: "تأكيد الانتقال" }));
    await waitFor(() => expect(mocks.advance).toHaveBeenCalledWith(expect.objectContaining({
      entryId: "entry-1", revision: 0, stage: "approved", notes: "موافقة التأمين مؤكدة", responsibleUserId: "user-1",
    })));
    await waitFor(() => expect(mocks.detail).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("allows an explicit first transition for a consistent legacy visit without a silent backfill", async () => {
    mocks.detail.mockResolvedValue(visit("arrived", 0, false));
    renderPanel();
    expect(await screen.findByRole("button", { name: /الانتقال للمرحلة التالية/ })).toBeTruthy();
    expect(mocks.advance).not.toHaveBeenCalled();
  });
  it("does not present insurance approval as cash or allow a pending claim to advance", async () => {
    const pending = visit("arrived", 0);
    pending.entry.claim.status = "pending";
    mocks.detail.mockResolvedValue(pending);
    renderPanel();
    const next = await screen.findByRole("button", { name: /الانتقال للمرحلة التالية/ });
    expect(next.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/اعتمد المطالبة التأمينية أولًا/)).toBeTruthy();
    expect(screen.queryByText(/موافقة العميل على أعمال الإصلاح النقدي/)).toBeNull();
  });
  it("keeps a legacy insurance approval timestamp from starting work while the claim is still pending", async () => {
    const pending = visit("approved", 0);
    pending.entry.claim.status = "pending";
    mocks.detail.mockResolvedValue(pending);
    renderPanel();
    const next = await screen.findByRole("button", { name: /الانتقال للمرحلة التالية/ });
    expect(next.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("link", { name: "افتح السجل المطلوب" })).toBeNull();
    expect(screen.getByRole("button", { name: "اعتماد المطالبة" })).toBeTruthy();
  });
  it("explains permission denial before presenting a transition the server would reject", async () => {
    mocks.roles = ["technician"];
    mocks.detail.mockResolvedValue(visit("arrived", 0));
    renderPanel();
    expect((await screen.findByRole("button", { name: /الانتقال للمرحلة التالية/ })).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("لا تتوفر صلاحية اعتماد هذه المرحلة في هذا المسار.")).toBeTruthy();
  });
  it("does not start work while the linked claim still says the vehicle is with the customer", async () => {
    const conflicting = visit("approved", 0);
    conflicting.entry.claim.vehicle_presence_status = "with_customer";
    mocks.detail.mockResolvedValue(conflicting);
    renderPanel();
    expect((await screen.findByRole("button", { name: /الانتقال للمرحلة التالية/ })).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/أثبت وجود المركبة داخل الورشة/)).toBeTruthy();
  });
  it("requires explicit repair consent only for a cash work order and never labels it as payment", async () => {
    const cash = visit("arrived", 0);
    cash.entry.insurance_claim_id = null as any;
    cash.entry.claim = null as any;
    (cash.entry.work_order as any).work_order_type = "general_customer";
    mocks.detail.mockResolvedValue(cash);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: /الانتقال للمرحلة التالية/ }));
    const confirm = screen.getByRole("button", { name: "تأكيد الانتقال" });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/هذا ليس تسجيل دفعة/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/أؤكد موافقة العميل/));
    expect(confirm.hasAttribute("disabled")).toBe(false);
  });
  it("does not offer an impossible cash transition without a linked work order", async () => {
    const cash = visit("arrived", 0);
    cash.entry.insurance_claim_id = null as any;
    cash.entry.claim = null as any;
    cash.entry.work_order = null as any;
    mocks.detail.mockResolvedValue(cash);
    renderPanel();
    const next = await screen.findByRole("button", { name: /الانتقال للمرحلة التالية/ });
    expect(next.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/أنشئ أمر عمل كاش/)).toBeTruthy();
  });
  it("records a manager's physical custody correction only after a reason and cloud read-back", async () => {
    const before: any = visit("arrived", 0);
    before.reviewReason = "custody_conflict";
    before.stage = "needs_review";
    before.entry.claim.vehicle_presence_status = "with_customer";
    const after = visit("arrived", 0);
    after.entry.claim.vehicle_presence_status = "in_workshop";
    mocks.detail.mockResolvedValueOnce(before).mockResolvedValueOnce(after);
    mocks.reconcile.mockResolvedValue(undefined);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "مراجعة موقع المركبة" }));
    fireEvent.click(screen.getByLabelText(/تحققت بنفسي/));
    fireEvent.change(screen.getByLabelText("سبب الإلغاء أو الرجوع"), { target: { value: "فحصت المركبة داخل الورشة" } });
    fireEvent.click(screen.getByRole("button", { name: "تأكيد الموقع وتوثيق التصحيح" }));
    await waitFor(() => expect(mocks.reconcile).toHaveBeenCalledWith("entry-1", "فحصت المركبة داخل الورشة"));
    await waitFor(() => expect(mocks.detail).toHaveBeenCalledTimes(2));
  });
});
