// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { SupervisorClaimApproval } from "@/components/supervisor/SupervisorClaimApproval";

const m = vi.hoisted(() => ({
  role: "supervisor",
  tenant: "00000000-0000-4000-8000-000000000123",
  claim: "00000000-0000-4000-8000-000000000456",
  read: vi.fn(),
  mutateAsync: vi.fn(),
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    profile: { tenant_id: m.tenant, role: m.role, user_id: "staff" },
    hasRole: (...roles: string[]) => roles.includes(m.role),
  }),
}));
vi.mock("@/hooks/useInsuranceClaims", () => ({
  useUpdateClaimStatus: () => ({ mutateAsync: m.mutateAsync, isPending: false }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => {
    const query = { select: () => query, eq: () => query, is: () => query, maybeSingle: m.read };
    return query;
  } },
}));

function showApproval(allowSupervisor: boolean) {
  const saved = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <SupervisorClaimApproval claimId={m.claim} allowSupervisor={allowSupervisor} onApproved={saved} />
  </QueryClientProvider>);
  return saved;
}

beforeEach(async () => {
  vi.clearAllMocks();
  m.role = "supervisor";
  await i18n.changeLanguage("en");
  m.read.mockResolvedValue({ data: { id: m.claim, status: "pending", estimated_amount: 150 }, error: null });
  m.mutateAsync.mockResolvedValue({ id: m.claim, tenant_id: m.tenant, status: "approved", approved_amount: 160 });
});
afterEach(cleanup);

describe("approval in the supervisor stage workspace", () => {
  it("requires a confirmed amount and verifies the linked claim before success", async () => {
    const saved = showApproval(true);
    const submit = await screen.findByRole("button", { name: "Approve claim" });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "160" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(submit);
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(m.mutateAsync).toHaveBeenCalledExactlyOnceWith({
      id: m.claim, status: "approved", expected_status: "pending", approved_amount: 160,
    });
  });

  it("keeps other uses of the shared form and other roles restricted", () => {
    showApproval(false);
    expect(screen.queryByRole("button", { name: "Approve claim" })).toBeNull();
    cleanup();
    m.role = "technician";
    showApproval(true);
    expect(screen.queryByRole("button", { name: "Approve claim" })).toBeNull();
    expect(m.read).not.toHaveBeenCalled();
  });

  it("surfaces an unconfirmed save without closing the approval", async () => {
    const saved = showApproval(true);
    m.mutateAsync.mockResolvedValue({ id: m.claim, tenant_id: "different", status: "approved", approved_amount: 150 });
    const submit = await screen.findByRole("button", { name: "Approve claim" });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent("Claim approval was not confirmed.");
    expect(saved).not.toHaveBeenCalled();
  });
});

