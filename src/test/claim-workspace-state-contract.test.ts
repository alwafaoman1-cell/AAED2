import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { parseMoneyInput } from "@/lib/formatters/numberFormat";

const sourceText = readFileSync(resolve(process.cwd(), "src/pages/insurance/InsuranceClaimDetail.tsx"), "utf8");
const source = ts.createSourceFile("InsuranceClaimDetail.tsx", sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function findNode<T extends ts.Node>(predicate: (node: ts.Node) => node is T): T {
  let found: T | undefined;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (predicate(node)) found = node;
    else ts.forEachChild(node, visit);
  };
  visit(source);
  if (!found) throw new Error("The claim controller contract could not be found");
  return found;
}

function variable(name: string): ts.Expression {
  const declaration = findNode((node): node is ts.VariableDeclaration => ts.isVariableDeclaration(node) && node.name.getText(source) === name);
  if (!declaration.initializer) throw new Error(`Missing initializer: ${name}`);
  return declaration.initializer;
}

// Execute the actual controller expressions with isolated dependencies, without
// mounting the page or permitting a database, file upload or status mutation.
function compile<T>(expression: ts.Node, environment: Record<string, unknown>): T {
  const compiled = ts.transpileModule(`const extracted = ${expression.getText(source)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  return new Function(...Object.keys(environment), `${compiled}\nreturn extracted;`)(...Object.values(environment)) as T;
}

const invoiceClick = findNode((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node)
  && node.name?.text === "saveAndIssueTaxInvoice");

const verifiedVehicleId = "22222222-2222-4222-8222-222222222222";
const claimCustomerId = "11111111-1111-4111-8111-111111111111";

const claimArrival = {
  claimId: "claim-1",
  runningStatus: "running",
  deliveredByName: "Test deliverer",
  deliveryType: "driver",
};

function arrivalFixture(options: Record<string, unknown> = {}) {
  const ensureVehicleEntryForClaim = vi.fn().mockResolvedValue({
    created: true,
    entry: { id: "visit-1", entry_number: "ENT-1", arrival_date: "2026-12-03", arrival_time: "12:00" },
  });
  const confirmArrival = vi.fn();
  const error = vi.fn();
  const update = vi.fn().mockReturnThis();
  const select = vi.fn().mockReturnThis();
  const eq = vi.fn().mockReturnThis();
  const single = vi.fn().mockResolvedValue({ data: { id: "claim-1", workshop_arrival_date: "2026-12-03" }, error: null });
  const claimTable = { update, select, eq, single };
  const environment = {
    id: "claim-1", isNew: false, existing: { id: "claim-1", tenant_id: "tenant-1" },
    confirmedActualArrival: true, requirementsEnabled: true, registeringVehicleEntry: false,
    arrivalForm: claimArrival, arrivalSubmission: { current: false },
    setRegisteringVehicleEntry: vi.fn(), setConfirmArrivalOpen: confirmArrival,
    supabase: { auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "staff-1" } } }) }, from: vi.fn(() => claimTable) },
    ensureVehicleEntryForClaim, toast: { success: vi.fn(), error, info: vi.fn() },
    t: (key: string) => key, workspaceText: (_ar: string, en: string) => en,
    customerId: claimCustomerId, vehicleId: verifiedVehicleId, companyId: "insurer-1", linkedWorkOrderId: null,
    ownerName: "Test customer", ownerPhone: "", customer: null, vehicle: null, vehiclePlate: "1234", vehicleMake: "Test make",
    vehicleModel: "", vehicleYear: "", vehicleColor: "", vehicleVin: "", company: "Test insurer", insuranceCo: null,
    claimNumber: "CLM-1", lpoNumber: "", navigate: vi.fn(), setWorkshopArrivalDate: vi.fn(),
    syncClaimOperationalFile: vi.fn().mockResolvedValue(undefined), writeClaimAudit: vi.fn().mockResolvedValue(undefined),
    queryClient: { invalidateQueries: vi.fn().mockResolvedValue(undefined) },
    queryKeys: { vehicleEntries: { all: ["vehicle_entries"] }, insuranceClaims: { detail: () => ["insurance_claims"] } },
    ...options,
  };
  const canConfirmArrival = compile<boolean>(variable("canConfirmArrival"), environment);
  const register = compile<() => Promise<void>>(variable("handleRegisterVehicleEntry"), { ...environment, canConfirmArrival });
  return { canConfirmArrival, register, ensureVehicleEntryForClaim, confirmArrival, error };
}

type SavedClaim = { id: string; vehicle_id: string | null };
type SaveClaim = () => Promise<SavedClaim | false | undefined>;

function issueFixture(handleSave: SaveClaim, generateTaxInvoice: ReturnType<typeof vi.fn>, vehicleId = verifiedVehicleId) {
  const error = vi.fn();
  const click = compile<() => Promise<void>>(invoiceClick, {
    handleSave, generateTaxInvoice, vehicleId, invoiceSubmission: { current: false }, setIssuingInvoice: vi.fn(),
    toast: { error }, workspaceText: (_ar: string, en: string) => en,
    insuranceInvoiceError: (reason: unknown) => String(reason), isEnglish: true,
  });
  return { click, error };
}

function saveFixture() {
  const verified = { id: "claim-1", notes: "", tenant_id: "tenant-1", job_order_id: null, vehicle_id: verifiedVehicleId };
  const update = vi.fn().mockResolvedValue(verified);
  const audit = vi.fn().mockResolvedValue(undefined);
  const environment: Record<string, unknown> = {
    company: "Test insurer", claimNumber: "CLM-1", companyId: "insurer-1", insuranceEmployeeId: null,
    customerId: claimCustomerId, vehicleId: verifiedVehicleId, linkedWorkOrderId: null,
    effectiveEstimate: 100, approvedAmount: "100", ownerName: "Test customer", ownerPhone: "",
    vehicleMake: "", vehicleModel: "", vehiclePlate: "", vehicleYear: "", vehicleColor: "", vehicleVin: "",
    estimationType: "lump_sum", uplItems: [], neededParts: [], estimateDate: "2026-11-15",
    workshopArrivalDate: "2026-11-14", workStartedAt: "2026-11-15", isNew: false, id: "claim-1",
    supabase: { rpc: vi.fn().mockResolvedValue({ data: "tenant-1" }) },
    toast: { error: vi.fn() }, ensureClaimCustomerId: vi.fn().mockResolvedValue(claimCustomerId),
    isUuid: (value: string) => /^[a-f\d-]{36}$/i.test(value), parseMoneyInput,
    buildNotesWithLpo: () => "", getLpoValues: () => ({ number: "", date: "", amount: "", note: "" }),
    updateClaim: { mutateAsync: update }, queryClient: { setQueryData: vi.fn() },
    queryKeys: { insuranceClaims: { detail: (id: string) => ["claim", id] } },
    hydrateFromVerifiedClaim: vi.fn(), syncClaimOperationalFile: vi.fn().mockResolvedValue(undefined), writeClaimAudit: audit,
  };
  return { environment, update, audit };
}

describe("claim workspace controller preservation", () => {
  it("issues and renders the same three-decimal amounts returned by the billing evidence", async () => {
    const subtotal = 100.010;
    const vat = 5.001;
    const total = 105.011;
    const amounts = { subtotal, vat, total };
    const readInsuranceBillingEvidence = vi.fn().mockResolvedValue({
      amount: subtotal, ...amounts, delivery_at: "2026-12-01T08:00:00.000Z", lpo_number: "TEST-LPO",
    });
    const mutateAsync = vi.fn().mockResolvedValue({ invoice_number: "INV-26-000101", lpo_number: "TEST-LPO" });
    const getInsuranceTaxInvoiceHtml = vi.fn().mockReturnValue("<html>Invoice</html>");
    const buildZatcaQrDataUrl = vi.fn().mockResolvedValue("qr");
    const generate = compile<() => Promise<void>>(variable("generateTaxInvoice"), {
      id: "claim-1",
      existing: { tenant_id: "tenant-1" },
      insuranceCo: { id: "insurer-1", name: "Test insurer", commercial_registration: "CR-1", tax_number: "TAX-1" },
      getLpoValues: () => ({ note: "" }),
      readInsuranceBillingEvidence, buildZatcaQrDataUrl, getInsuranceTaxInvoiceHtml,
      OMAN_VAT_RATE: 0.05,
      resolveInsuranceInvoiceDate: () => new Date("2026-12-02T08:00:00.000Z"),
      getTemplateSettings: () => ({ companyName: "Test workshop", vatNumber: "TAX-2" }),
      vehicle: null, vehicleMake: "", vehicleModel: "", vehiclePlate: "",
      estimationType: "lump_sum", uplItems: [], claimNumber: "CLAIM-1", notes: "", ownerName: "", company: "Test insurer",
      issueInsuranceInvoice: { mutateAsync }, formatDateLatin: () => "2026-12-02",
      setTaxInvoiceHtml: vi.fn(), setTaxInvoiceNumber: vi.fn(), setShowTaxInvoice: vi.fn(),
    });

    await generate();

    expect(readInsuranceBillingEvidence).toHaveBeenCalledWith("claim-1");
    expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({
      ...amounts, claim_id: "claim-1", lpo_number: "TEST-LPO",
      items: [expect.objectContaining({ quantity: 1, unit_price: subtotal })],
    }));
    expect(buildZatcaQrDataUrl).toHaveBeenCalledWith(expect.objectContaining({ vat, total }));
    expect(getInsuranceTaxInvoiceHtml).toHaveBeenCalledWith(
      expect.objectContaining({ subtotal, taxTotal: vat, total }),
    );
  });

  it.each(["update", "audit", "validation", "LPO readback"])("does not issue an invoice after %s failure", async (failure) => {
    const { environment, update, audit } = saveFixture();
    if (failure === "update") update.mockRejectedValue(new Error("Save failed"));
    if (failure === "audit") audit.mockRejectedValue(new Error("Audit failed"));
    if (failure === "validation") environment.claimNumber = "";
    if (failure === "LPO readback") {
      environment.getLpoValues = () => ({ number: "LPO-1", date: "", amount: "", note: "" });
      environment.buildNotesWithLpo = () => "[LPO:LPO-1]";
      const query = { update: vi.fn(), eq: vi.fn(), select: vi.fn(), single: vi.fn().mockResolvedValue({ data: null, error: new Error("Readback failed") }) };
      query.update.mockReturnValue(query);
      query.eq.mockReturnValue(query);
      query.select.mockReturnValue(query);
      environment.supabase = { rpc: vi.fn().mockResolvedValue({ data: "tenant-1" }), from: () => query };
    }
    const handleSave = compile<SaveClaim>(variable("handleSave"), environment);
    const generateTaxInvoice = vi.fn();
    const { click } = issueFixture(handleSave, generateTaxInvoice);
    await click();
    expect(generateTaxInvoice).not.toHaveBeenCalled();
    expect((environment.toast as { error: ReturnType<typeof vi.fn> }).error).toHaveBeenCalled();
  });

  it("issues an invoice only after verified save and audit, excluding physical custody dates", async () => {
    expect(sourceText).toContain("onClick={saveAndIssueTaxInvoice}");
    const { environment, update, audit } = saveFixture();
    const handleSave = compile<SaveClaim>(variable("handleSave"), environment);
    const generateTaxInvoice = vi.fn();
    const { click } = issueFixture(handleSave, generateTaxInvoice);
    await click();
    expect(generateTaxInvoice).toHaveBeenCalledOnce();
    expect(audit.mock.invocationCallOrder[0]).toBeLessThan(generateTaxInvoice.mock.invocationCallOrder[0]);
    const updates = update.mock.calls[0][0].updates;
    expect(updates).not.toHaveProperty("vehicle_id");
    expect(updates).not.toHaveProperty("workshop_arrival_date");
    expect(updates).not.toHaveProperty("work_started_at");
    expect(updates).not.toHaveProperty("status");
    expect(updates).not.toHaveProperty("rejection_reason");
    expect(updates.estimate_date).toBe("2026-11-15");
  });

  it("reads the saved vehicle by tenant and ID even when its registered owner differs", async () => {
    const query = findNode((node): node is ts.VariableDeclaration => ts.isVariableDeclaration(node)
      && ts.isObjectBindingPattern(node.name) && node.name.elements.some((element) => element.name.getText(source) === "linkedVehicle"));
    if (!query.initializer || !ts.isCallExpression(query.initializer)) throw new Error("Missing saved vehicle query");
    const persistedVehicle = { id: verifiedVehicleId, brand: "Test vehicle", customer_id: "registered-owner-2" };
    const select = vi.fn().mockReturnThis();
    const eq = vi.fn().mockReturnThis();
    const is = vi.fn().mockReturnThis();
    const maybeSingle = vi.fn().mockResolvedValue({ data: persistedVehicle });
    const from = vi.fn().mockReturnValue({ select, eq, is, maybeSingle });
    const querySource = query.initializer.arguments[0];
    const options = compile<{ enabled: boolean; queryFn: () => Promise<unknown> }>(querySource, {
      claimVehicleId: verifiedVehicleId, claimTenantId: "tenant-1", isUuid: () => true,
      queryKeys: { vehicles: { detail: (id: string) => ["vehicle", id] } }, supabase: { from },
    });
    expect(options.enabled).toBe(true);
    expect(await options.queryFn()).toBe(persistedVehicle);
    expect(from).toHaveBeenCalledExactlyOnceWith("vehicles");
    expect(eq.mock.calls).toEqual([["tenant_id", "tenant-1"], ["id", verifiedVehicleId]]);
    expect(is).toHaveBeenCalledExactlyOnceWith("deleted_at", null);
  });

  it("keeps the verified vehicle out of ordinary saves and stops issuance when the draft has no link", async () => {
    const { environment, update, audit } = saveFixture();
    environment.vehicleId = "";
    const handleSave = compile<SaveClaim>(variable("handleSave"), environment);
    const generateTaxInvoice = vi.fn();
    const { click, error } = issueFixture(handleSave, generateTaxInvoice, "");
    await click();
    expect(update.mock.calls[0][0].updates).not.toHaveProperty("vehicle_id");
    expect(environment.hydrateFromVerifiedClaim).toHaveBeenCalledWith(expect.objectContaining({ vehicle_id: verifiedVehicleId }));
    expect(environment.syncClaimOperationalFile).toHaveBeenCalledWith(expect.objectContaining({ vehicleId: verifiedVehicleId }));
    expect(audit).toHaveBeenCalledOnce();
    expect(generateTaxInvoice).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("linked vehicle changed"));
  });

  it("tracks the three newly covered saveable draft fields without treating dedicated rejection as a generic save", () => {
    const initializer = variable("hasUnsavedChanges");
    if (!ts.isCallExpression(initializer)) throw new Error("Expected the single root dirty comparison");
    const comparison = initializer.arguments[0];
    const existing = {
      insurance_company: "", claim_number: "", estimated_cost: 0, approved_amount: 0,
      estimation_type: "lump_sum", upl_items: [], needed_parts: [], status: "pending", rejection_reason: "",
      estimate_date: "2026-11-15", notes: "",
    };
    const baseline: Record<string, unknown> = {
      existing, isNew: false, company: "", companyId: null, insuranceEmployeeId: null, claimNumber: "",
      customerId: "", vehicleId: "", ownerName: "", ownerPhone: "", estimatedCost: "0", approvedAmount: "0",
      vehicleMake: "", vehicleModel: "", vehiclePlate: "", vehicleYear: "", vehicleColor: "", vehicleVin: "",
      estimateDate: "2026-11-15", workshopArrivalDate: "", workStartedAt: "", buildNotesWithLpo: () => "",
      estimationType: "lump_sum", uplItems: [], neededParts: [], status: "pending", rejectionReason: "",
      parseMoneyInput, normalizeClaimEstimationType: (value: unknown) => value || "auto", dateOnly: (value: unknown) => value ? String(value).slice(0, 10) : "",
    };
    expect(compile<() => boolean>(comparison, baseline)()).toBe(false);
    for (const patch of [
      { estimationType: "upl" }, { uplItems: [{ name: "Repair item", amount: 20 }] },
      { neededParts: [{ name: "Bumper", quantity: 1 }] },
    ]) {
      expect(compile<() => boolean>(comparison, { ...baseline, ...patch })()).toBe(true);
    }
    expect(compile<() => boolean>(comparison, baseline)()).toBe(false);
    expect(compile<() => boolean>(comparison, { ...baseline, status: "rejected", rejectionReason: "Insurer declined" })()).toBe(false);
  });

  it("keeps rejection behind its dedicated saved-claim and reason checks", () => {
    const mutate = vi.fn();
    const environment = { id: "claim-1", isNew: false, rejectionReason: "", toast: { error: vi.fn() }, updateStatus: { mutate }, setStatus: vi.fn() };
    compile<() => void>(variable("handleReject"), environment)();
    expect(mutate).not.toHaveBeenCalled();
    compile<() => void>(variable("handleReject"), { ...environment, isNew: true, rejectionReason: "Insurer declined" })();
    expect(mutate).not.toHaveBeenCalled();
    compile<() => void>(variable("handleReject"), { ...environment, rejectionReason: "Insurer declined" })();
    expect(mutate).toHaveBeenCalledExactlyOnceWith(
      { id: "claim-1", status: "rejected", rejection_reason: "Insurer declined" },
      { onSuccess: expect.any(Function) },
    );
  });

  it("retains LPO values when the billing panel unmounts and exposes one editor for either claim mode", () => {
    const initializer = variable("getLpoValues");
    if (!ts.isCallExpression(initializer)) throw new Error("Expected the root LPO reader");
    const getLpoValues = compile<() => unknown>(initializer.arguments[0], {
      lpoNumberRef: { current: null }, lpoDateRef: { current: null }, lpoAmountRef: { current: null }, lpoNoteRef: { current: null },
      lpoNumber: "LPO-1", lpoDate: "2026-11-15", lpoAmount: "100.000", lpoNote: "Saved draft note",
    });
    expect(getLpoValues()).toEqual({ number: "LPO-1", date: "2026-11-15", amount: "100.000", note: "Saved draft note" });
    expect(sourceText).toContain("{isNew && lpoInvoiceSection}");
    expect(sourceText).toContain("{!isNew && lpoInvoiceSection}");
  });

  it("keeps approval and actual-arrival shortcuts on the existing controlled workflow", () => {
    expect(sourceText).toContain('if (requestedVisitAction === "approve" && existing.status === "pending") openApproveDialog();');
    expect(sourceText).toContain('document.getElementById("claim-record-vehicle-arrival")');
    expect(sourceText).toMatch(/disabled=\{[^}]*!canConfirmArrival/);
    expect(sourceText).toContain("<VehicleRunningStatusField");
    expect(sourceText).not.toContain('TabsContent forceMount');
    expect(sourceText).not.toContain('forceMount value="payments"');
  });

  it.each([
    ["the vehicle is not confirmed present", { confirmedActualArrival: false }],
    ["the input belongs to a different claim", { arrivalForm: { ...claimArrival, claimId: "old-claim" } }],
    ["the running condition has not been checked", { arrivalForm: { ...claimArrival, runningStatus: "unknown" } }],
    ["the actual deliverer is missing", { arrivalForm: { ...claimArrival, deliveredByName: " " } }],
    ["the arrival method is missing", { arrivalForm: { ...claimArrival, deliveryType: undefined } }],
  ])("does not record arrival when %s", async (_reason, options) => {
    const fixture = arrivalFixture(options);
    expect(fixture.canConfirmArrival).toBe(false);
    await fixture.register();
    expect(fixture.ensureVehicleEntryForClaim).not.toHaveBeenCalled();
  });

  it.each(["running", "not_running"])("saves the observed %s state and actual deliverer to the linked intake", async (runningStatus) => {
    const arrivalForm = { ...claimArrival, runningStatus };
    const fixture = arrivalFixture({ arrivalForm });
    expect(fixture.canConfirmArrival).toBe(true);
    expect(fixture.ensureVehicleEntryForClaim).not.toHaveBeenCalled();
    await fixture.register();
    expect(fixture.ensureVehicleEntryForClaim).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        claimId: "claim-1", vehicleId: verifiedVehicleId,
        arrival: { runningStatus, deliveredByName: "Test deliverer", deliveryType: "driver" },
      }),
      "staff-1",
    );
    expect(fixture.confirmArrival).toHaveBeenCalledExactlyOnceWith(false);
    expect(fixture.error).not.toHaveBeenCalled();
  });

  it("passes missing observations through to the audited policy without assuming a running state or deliverer", async () => {
    const arrivalForm = { claimId: "claim-1", runningStatus: "unknown", deliveredByName: "", deliveryType: undefined };
    const fixture = arrivalFixture({ requirementsEnabled: false, arrivalForm });
    expect(fixture.canConfirmArrival).toBe(true);
    await fixture.register();
    expect(fixture.ensureVehicleEntryForClaim).toHaveBeenCalledWith(
      expect.objectContaining({ arrival: { runningStatus: "unknown", deliveredByName: "", deliveryType: undefined } }),
      "staff-1",
    );
    expect(arrivalFixture({
      requirementsEnabled: false, arrivalForm: { ...arrivalForm, deliveredByName: "Actual deliverer" },
    }).canConfirmArrival).toBe(false);
  });

  it("keeps arrival details available for a retry when saving fails", async () => {
    const fixture = arrivalFixture();
    fixture.ensureVehicleEntryForClaim.mockRejectedValueOnce(new Error("Intake save failed"));
    await fixture.register();
    expect(fixture.error).toHaveBeenCalled();
    expect(fixture.confirmArrival).not.toHaveBeenCalled();
    await fixture.register();
    expect(fixture.ensureVehicleEntryForClaim).toHaveBeenCalledTimes(2);
    expect(fixture.confirmArrival).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("prevents a second arrival submission while the first is saving", async () => {
    const fixture = arrivalFixture();
    const firstRequest = fixture.register();
    const secondRequest = fixture.register();
    await Promise.all([firstRequest, secondRequest]);
    expect(fixture.ensureVehicleEntryForClaim).toHaveBeenCalledOnce();
    expect(fixture.confirmArrival).toHaveBeenCalledExactlyOnceWith(false);
  });
});
