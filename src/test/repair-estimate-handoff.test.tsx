// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SendInsuranceEmailDialog from "@/components/insurance/SendInsuranceEmailDialog";
import i18n from "@/i18n";

const saved = { id: "file", file_path: "claim/claim_estimate/working-old.pdf", category: "claim_estimate", created_at: "2026-12-14" };
const current = { url: "https://storage.invalid/estimate.pdf", path: "claim/claim_estimate/working-new.pdf", revision: 4 };
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("manual estimate sharing", () => {
  it.each(["en", "ar"])("copies one link, freezes the exact revision and waits for explicit confirmation in %s", async lng => {
    await i18n.changeLanguage(lng);
    const clipboard = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: clipboard }, configurable: true });
    const prepare = vi.fn().mockResolvedValue(current);
    const confirm = vi.fn().mockResolvedValue(undefined);
    render(<SendInsuranceEmailDialog open onOpenChange={vi.fn()} defaultEmail="demo@example.invalid"
      claimNumber="C-DEMO" insuranceCompany="Test Insurance" damagePhotos={[]} savedDocs={[saved]}
      buildAndSaveEstimatePdf={prepare} onEstimateSent={confirm} />);
    fireEvent.click(screen.getByRole("button", { name: lng === "en" ? "Copy message" : "نسخ النص" }));
    const sent = await screen.findByRole("button", { name: lng === "en" ? /Confirm sent/ : /أؤكد إرسال/ });
    expect(prepare).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(clipboard).toHaveBeenCalledOnce();
    const body = clipboard.mock.calls[0][0];
    expect(body.split(current.url)).toHaveLength(2);
    expect(body).not.toContain("working-old.pdf");
    if (lng === "en") expect(body).not.toMatch(/[\u0600-\u06ff]/u);
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.click(sent);
    await waitFor(() => expect(confirm).toHaveBeenCalledExactlyOnceWith(current));
  });
});
