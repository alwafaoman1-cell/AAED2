// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { WorkshopMonthlyActivity, WorkshopStageSummary } from "@/components/vehicle-entry/VehicleWorkshopOverview";

const counts = [1, 2, 3, 0, 1, 7, 0, 8, 1, 2, 3, 4];
const originalLanguage = i18n.language;

beforeEach(async () => { await i18n.changeLanguage("en"); });
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage(originalLanguage);
});

describe("workshop overview", () => {
  it("keeps the chart choices and active month while its controls are collapsed", () => {
    function WorkshopRegister() {
      const [year, setYear] = useState(2026);
      const [metric, setMetric] = useState<"arrival" | "delivered">("arrival");
      const [month, setMonth] = useState<number | null>(null);

      return (
        <>
          <WorkshopMonthlyActivity
            year={year}
            years={[2026, 2025]}
            metric={metric}
            month={month}
            counts={counts}
            isLoading={false}
            isError={false}
            onYearChange={setYear}
            onMetricChange={setMetric}
            onMonthChange={setMonth}
            onRetry={() => {}}
          />
          <span>{month ? `Active month ${month}` : "No active month"}</span>
        </>
      );
    }

    render(<WorkshopRegister />);
    const heading = screen.getByRole("button", { name: "Monthly vehicle activity" });
    const chart = document.getElementById(heading.getAttribute("aria-controls")!);
    expect(heading).toHaveAttribute("aria-expanded", "true");
    expect(chart).not.toHaveAttribute("hidden");

    fireEvent.change(screen.getByRole("combobox", { name: "Year" }), { target: { value: "2025" } });
    fireEvent.click(screen.getByRole("button", { name: "Deliveries" }));
    fireEvent.click(screen.getByRole("button", { name: "June, 7" }));
    fireEvent.click(heading);

    expect(heading).toHaveAttribute("aria-expanded", "false");
    expect(chart).toHaveAttribute("hidden");
    expect(screen.queryByRole("combobox", { name: "Year" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Deliveries" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "June, 7" })).not.toBeInTheDocument();
    expect(screen.getByText("Active month 6")).toBeVisible();

    fireEvent.click(heading);

    expect(screen.getByRole("combobox", { name: "Year" })).toHaveValue("2025");
    expect(screen.getByRole("button", { name: "Deliveries" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "June, 7" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Older deliveries without a dated final handover/)).toBeVisible();
  });

  it("localizes chart controls and reports a failed load without displaying stale counts", async () => {
    const retry = vi.fn();
    render(<WorkshopMonthlyActivity
      year={2026}
      years={[2026]}
      metric="arrival"
      month={null}
      counts={counts}
      isLoading={false}
      isError
      onYearChange={() => {}}
      onMetricChange={() => {}}
      onMonthChange={() => {}}
      onRetry={retry}
    />);
    await act(async () => { await i18n.changeLanguage("ar"); });

    expect(screen.getByRole("button", { name: "حركة المركبات الشهرية" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "السنة" })).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("تعذّر تحميل الحركة الشهرية.");
    expect(screen.queryByRole("group", { name: "عدد الزيارات حسب الشهر" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "إعادة المحاولة" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("filters with the existing stage values and keeps the active card selected", () => {
    const onStageChange = vi.fn();
    const { rerender } = render(<WorkshopStageSummary stageFilter="all" stageLabel={stage => stage} onStageChange={onStageChange} />);
    fireEvent.click(screen.getByRole("button", { name: /ready/ }));
    expect(onStageChange).toHaveBeenLastCalledWith("ready");

    rerender(<WorkshopStageSummary stageFilter="ready" stageLabel={stage => stage} onStageChange={onStageChange} />);
    const ready = screen.getByRole("button", { name: /ready/ });
    expect(ready).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(ready);
    expect(onStageChange).toHaveBeenLastCalledWith("ready");
  });

  it("distinguishes year discovery failure from the current year's loaded counts", () => {
    const retryYears = vi.fn();
    render(<WorkshopMonthlyActivity
      year={2026}
      years={[2026]}
      metric="arrival"
      month={null}
      counts={counts}
      isLoading={false}
      isError={false}
      yearsUnavailable
      onYearChange={() => {}}
      onMetricChange={() => {}}
      onMonthChange={() => {}}
      onRetry={() => {}}
      onRetryYears={retryYears}
    />);

    expect(screen.getByRole("alert")).toHaveTextContent("Available years could not be loaded.");
    expect(screen.getByRole("combobox", { name: "Year" })).toHaveValue("2026");
    expect(screen.getByRole("button", { name: "June, 7" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Reload years" }));
    expect(retryYears).toHaveBeenCalledOnce();
  });
});
