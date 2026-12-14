// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useEstimateOutput } from "@/pages/estimates/useEstimateOutput";

const io = vi.hoisted(() => ({ print: vi.fn(), pdf: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/safePdfWindow", () => ({ openAndPrintWindow: io.print }));
vi.mock("@/lib/htmlToPdf", () => ({ generatePdfFromHtml: io.pdf }));
vi.mock("sonner", () => ({ toast: { loading: vi.fn(), success: io.success, error: io.error } }));

beforeEach(() => { vi.resetAllMocks(); });

describe("estimate print and download", () => {
  it("waits for capture, coalesces a repeated click, surfaces asynchronous errors and permits retry", async () => {
    let rejectCapture!: (err: Error) => void;
    io.print.mockReturnValueOnce(new Promise<void>((_, reject) => { rejectCapture = reject; }));
    const { result } = renderHook(() => useEstimateOutput("en"));
    const print = () => result.current("print", "EST-1", () => "same html");
    const pending = print();
    await print();
    expect(io.print).toHaveBeenCalledTimes(1);
    expect(io.success).not.toHaveBeenCalled();
    rejectCapture(new Error("Capture failed"));
    await pending;
    expect(io.error).toHaveBeenCalledWith(expect.stringContaining("printing"), expect.anything());
    expect(io.success).not.toHaveBeenCalled();
    await print();
    expect(io.print).toHaveBeenCalledTimes(2);
    expect(io.success).toHaveBeenCalledOnce();
    expect(io.pdf).not.toHaveBeenCalled();
  });

  it("sends the same rendered content and stable number to PDF and handles failures in Arabic", async () => {
    io.pdf.mockRejectedValueOnce(new Error("Failed"));
    const { result } = renderHook(() => useEstimateOutput("ar"));
    await result.current("download", "EST-1", () => "same html");
    expect(io.pdf).toHaveBeenCalledWith({ htmlContent: "same html", fileName: "Estimate-EST-1" });
    expect(io.error).toHaveBeenCalledWith(expect.stringContaining("تعذّر تنزيل التقدير"), expect.anything());
    expect(io.success).not.toHaveBeenCalled();
  });
});
