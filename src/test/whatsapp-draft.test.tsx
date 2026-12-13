// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ scope: vi.fn(), provider: vi.fn(), from: vi.fn(), message: vi.fn() }));
vi.mock("@/lib/messaging/whatsappMode", () => ({ readWhatsAppDispatchScope: api.scope }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: api.provider }, from: api.from } }));
vi.mock("@/lib/systemPreferences", () => ({ readSystemPreferences: async () => ({ defaultCountryCode: "968" }) }));
vi.mock("@/lib/htmlToPdf", () => ({ generatePdfFromHtml: vi.fn(), DEFAULT_MARGINS: {} }));
vi.mock("@/contexts/useAuth", () => ({ useAuth: () => ({ profile: { tenant_id: "shop", user_id: "user" } }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "en" }, t: (key: string) => key }) }));
vi.mock("sonner", () => ({ toast: { info: api.message } }));

import { buildWhatsAppDraftUrl, withWhatsAppWindow } from "@/lib/messaging/whatsappDraft";
import { sendUnifiedMessage } from "@/lib/messaging/messagingService";
import { dispatchSavedNotification } from "@/lib/messaging/customerNotification";
import WhatsAppDraftDialog from "@/components/whatsapp/WhatsAppDraftDialog";
import { openWhatsAppShareLink, sendPdfViaMetaCloud } from "@/lib/whatsappShare";

const scope = { tenantId: "shop", userId: "user", mode: "manual" };
const text = "مرحبًا 👋\nA+B & 50%\nhttps://example.invalid/customer/vehicle/check#delivery=abc";
const message = { channel: "whatsapp" as const, body: text, recipientPhone: "٩٨٧٦٥٤٣٢", idempotencyKey: "visit:abc" };
function fakeTab() {
  const doc = document.implementation.createHTMLDocument();
  const tab = { opener: window, closed: false, close: vi.fn(), document: doc };
  const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
  return { tab, clicked };
}
beforeEach(() => {
  vi.clearAllMocks();
  api.scope.mockResolvedValue(scope);
  api.provider.mockResolvedValue({ data: { ok: true, status: "sent" } });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("interactive WhatsApp delivery", () => {
  it("prepares a blank tab on the gesture and hands off exactly one verified draft without consuming a provider key", async () => {
    const { tab, clicked } = fakeTab();
    const result = withWhatsAppWindow("manual", whatsapp => sendUnifiedMessage({ ...message, whatsapp }));
    expect(window.open).toHaveBeenCalledWith("about:blank", "_blank");
    expect(clicked).not.toHaveBeenCalled();
    await expect(result).resolves.toEqual({ ok: true, status: "draft_opened" });
    expect(tab.opener).toBeNull(); expect(tab.close).not.toHaveBeenCalled();
    expect(clicked).toHaveBeenCalledOnce();
    const link = clicked.mock.instances[0] as unknown as HTMLAnchorElement;
    expect(link.referrerPolicy).toBe("no-referrer");
    const url = new URL(link.href);
    expect(url.origin).toBe("https://wa.me"); expect(url.pathname).toBe("/96898765432");
    expect(url.searchParams.get("text")).toBe(text); expect(url.hash).toBe("");
    expect(api.provider).not.toHaveBeenCalled(); expect(api.from).not.toHaveBeenCalled();
  });
  it.each(["", "0", "011", "1234567891234567"])("never builds an unaddressed chat for %s", phone => {
    expect(() => buildWhatsAppDraftUrl(phone, text)).toThrow();
  });
  it.each(["mode", "user", "stale", "disabled", "failed"])("closes the blank tab without sending on %s", async failure => {
    const { tab, clicked } = fakeTab();
    if (failure === "mode") api.scope.mockResolvedValueOnce({ ...scope, mode: "provider" });
    if (failure === "disabled" || failure === "failed") api.scope.mockRejectedValueOnce(new Error(failure === "disabled" ? "WHATSAPP_DISABLED" : "offline"));
    await expect(withWhatsAppWindow("manual", whatsapp => {
      whatsapp.userId = failure === "user" ? "other" : "user";
      whatsapp.isCurrent = () => failure !== "stale";
      return sendUnifiedMessage({ ...message, whatsapp });
    })).rejects.toThrow();
    expect(tab.close).toHaveBeenCalledOnce(); expect(clicked).not.toHaveBeenCalled(); expect(api.provider).not.toHaveBeenCalled();
  });
  it("lets staff launch each blocked chat manually and discards drafts on cancel", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    render(<WhatsAppDraftDialog />);
    await act(async () => {
      for (const phone of ["98765431", "98765432", "98765431"]) {
        const result = await withWhatsAppWindow("manual", whatsapp => sendUnifiedMessage({ ...message, whatsapp, recipientPhone: phone }));
        expect(result.status).toBe("draft_ready");
      }
    });
    const links = screen.getAllByRole("link", { name: "Open WhatsApp" });
    expect(links).toHaveLength(2);
    for (const item of links) {
      expect(item).toHaveAttribute("rel", "noopener noreferrer");
      expect(new URL(item.getAttribute("href")!).searchParams.get("text")).toBe(text);
    }
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.provider).not.toHaveBeenCalled();
  });
  it("keeps a stale actor out of the fallback", async () => {
    render(<WhatsAppDraftDialog />);
    vi.spyOn(window, "open").mockReturnValue(null);
    api.scope.mockResolvedValueOnce({ ...scope, userId: "other" });
    await expect(withWhatsAppWindow("manual", whatsapp => sendUnifiedMessage({ ...message, whatsapp }))).rejects.toThrow();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("uses the existing provider only when selected, with no draft tab or UI objects in the payload", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    api.scope.mockResolvedValueOnce({ ...scope, mode: "provider" });
    await withWhatsAppWindow("provider", whatsapp => sendUnifiedMessage({ ...message, whatsapp }));
    expect(window.open).not.toHaveBeenCalled();
    expect(api.provider).toHaveBeenCalledExactlyOnceWith("unified-message-send", expect.objectContaining({
      body: expect.objectContaining({ recipient_phone: "96898765432", body: text, idempotency_key: message.idempotencyKey }),
    }));
    expect(api.provider.mock.calls[0][1].body).not.toHaveProperty("whatsapp");
  });
  it("keeps provider dry runs and unrelated email outside the manual path", async () => {
    await sendUnifiedMessage({ ...message, dryRun: true });
    await sendUnifiedMessage({ channel: "email", recipientEmail: "test@example.invalid", body: "test" });
    expect(api.scope).not.toHaveBeenCalled();
    expect(api.provider).toHaveBeenCalledTimes(2);
  });
  it("shares a signed document link in manual mode and never silently uses a provider attachment", async () => {
    const { clicked } = fakeTab();
    const pdfUrl = "https://example.invalid/signed.pdf?part=1&token=A%2B";
    await withWhatsAppWindow("manual", intent => openWhatsAppShareLink({ phone: "+96898765432", caption: "PDF", pdfUrl }, intent));
    const link = clicked.mock.instances[0] as unknown as HTMLAnchorElement;
    expect(new URL(link.href).searchParams.get("text")).toBe("PDF\n" + pdfUrl);
    const result = await sendPdfViaMetaCloud({ to: "+96898765432", pdfUrl, fileName: "document.pdf" });
    expect(result.ok).toBe(false); expect(api.provider).not.toHaveBeenCalled();
  });
  it("does not mark a legacy notification sent merely for opening a draft", async () => {
    fakeTab();
    const row = { id: "event", channel: "whatsapp", body: text, recipient: "98765432", job_order_id: "order", tenant_id: "shop" };
    const read = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: async () => ({ data: row }), update: vi.fn() };
    api.from.mockReturnValue(read);
    await expect(withWhatsAppWindow("manual", intent => dispatchSavedNotification("event", "shop", "manual", row, intent))).resolves.toMatchObject({ status: "draft_opened" });
    await expect(dispatchSavedNotification("event", "shop", "manual", { ...row, recipient: "98765430" })).rejects.toThrow();
    expect(read.update).not.toHaveBeenCalled(); expect(api.provider).not.toHaveBeenCalled();
  });
});
