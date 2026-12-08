// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import SupervisorActivityPage from "@/pages/apps/SupervisorActivityPage";
import type { SupervisorActivityItem, SupervisorActivityRequest } from "@/lib/supervisorActivity";

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), role: "manager" }));
const tenantId = "9b598078-0770-43cd-92a1-20600a2d8522";
const supervisorId = "0d29af09-b329-417a-994b-5e1bf94745f2";
const visitId = "d09dae78-e880-4bc0-8b16-20943feab868";

vi.mock("@/components/LanguageSwitcher", () => ({ default: () => null }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    profile: { tenant_id: tenantId, user_id: "reader" },
    hasRole: (...roles: string[]) => roles.includes(mocks.role),
  }),
}));
vi.mock("@/lib/supervisorActivity", async (original) => ({
  ...await original<typeof import("@/lib/supervisorActivity")>(),
  fetchSupervisorActivity: mocks.fetch,
}));

const item: SupervisorActivityItem = {
  id: "row-1", actorId: supervisorId, actorName: "Omar", occurredAt: "2026-12-07T23:30:00Z",
  action: "file_uploaded", category: "upload", subjectType: "vehicle_entry", subjectId: visitId,
  reference: "ENT-0042 ABC 2988", details: "vehicle-photo.jpg",
};

function response(request: SupervisorActivityRequest, row: SupervisorActivityItem = item) {
  return {
    items: [{ ...row, id: `row-${request.page}` }],
    page: request.page, pageSize: 25, total: 26, supervisors: [{ id: supervisorId, name: "Omar" }],
  };
}

function renderPage() {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })}>
    <MemoryRouter><SupervisorActivityPage /></MemoryRouter>
  </QueryClientProvider>);
}

beforeEach(async () => {
  mocks.role = "manager";
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (request: SupervisorActivityRequest) => response(request));
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

describe("Supervisor activity", () => {
  it("shows authenticated audit evidence and submits account, action, date and search filters before paging", async () => {
    renderPage();
    expect(await screen.findByText("vehicle-photo.jpg")).toBeVisible();
    expect(screen.getByText("File uploaded")).toBeVisible();
    expect(screen.getByRole("link", { name: "Open record" })).toHaveAttribute("href", `/vehicle-entry/${visitId}`);
    fireEvent.change(screen.getByRole("combobox", { name: "Supervisor" }), { target: { value: supervisorId } });
    fireEvent.change(screen.getByRole("combobox", { name: "Action type" }), { target: { value: "upload" } });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search activity" }), { target: { value: "  2988  " } });
    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2026-12-01" } });
    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2026-12-08" } });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Search and apply filters" }));
    await waitFor(() => expect(mocks.fetch).toHaveBeenLastCalledWith({
      tenantId, userId: supervisorId, category: "upload", search: "2988", from: "2026-12-01", to: "2026-12-08", page: 1,
    }));
    fireEvent.click(await screen.findByRole("button", { name: "Next page" }));
    await screen.findByText("Page 2 of 2");
    expect(mocks.fetch).toHaveBeenLastCalledWith(expect.objectContaining({ userId: supervisorId, search: "2988", page: 2 }));
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByText("Page 1 of 2")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Supervisor" })).toHaveValue("");
  });

  it("localizes the page and stage in Arabic and avoids linking an invalid record identifier", async () => {
    await i18n.changeLanguage("ar");
    mocks.fetch.mockImplementation(async (request: SupervisorActivityRequest) => response(request, {
      ...item, category: "stage", action: "stage_changed", details: "in_progress", subjectId: "../../private",
    }));
    renderPage();
    expect((await screen.findByRole("heading", { name: "سجل نشاط المشرفين" })).closest("main")).toHaveAttribute("dir", "rtl");
    expect(await screen.findByText("قيد الإصلاح")).toBeVisible();
    expect(screen.queryByText("in_progress")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "فتح السجل" })).not.toBeInTheDocument();
  });

  it("distinguishes a query failure from an empty response and lets the manager retry", async () => {
    mocks.fetch.mockRejectedValueOnce(new Error("Server error")).mockRejectedValueOnce(new Error("Server error"));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("The activity log could not be loaded.");
    expect(screen.queryByText("No recorded actions match these filters.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("vehicle-photo.jpg")).toBeVisible();
  });

  it("localizes message channel codes and blocks more than 366 inclusive days", async () => {
    await i18n.changeLanguage("ar");
    mocks.fetch.mockImplementation(async (request: SupervisorActivityRequest) => response(request, {
      ...item, category: "message", action: "message_prepared", details: "email",
    }));
    renderPage();
    expect(await screen.findByText("البريد الإلكتروني")).toBeVisible();
    fireEvent.change(screen.getByLabelText("إلى تاريخ"), { target: { value: "2026-12-08" } });
    fireEvent.change(screen.getByLabelText("من تاريخ"), { target: { value: "2025-12-07" } });
    expect(screen.getByRole("alert")).toHaveTextContent("اختر فترة لا تتجاوز 366 يومًا.");
    expect(screen.getByRole("button", { name: "بحث وتطبيق الفلاتر" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("من تاريخ"), { target: { value: "2025-12-08" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "بحث وتطبيق الفلاتر" })).toBeEnabled();
  });

  it("never queries the activity log for a supervisor account", () => {
    mocks.role = "supervisor";
    renderPage();
    expect(screen.getByRole("alert")).toHaveTextContent("Supervisor activity is available to administrators and managers.");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});
