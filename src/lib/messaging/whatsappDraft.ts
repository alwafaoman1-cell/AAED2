import { toast } from "sonner";
import i18n from "i18next";
import type { WhatsAppMode } from "./whatsappMode";

export interface WhatsAppIntent {
  expectedMode?: WhatsAppMode;
  tenantId?: string;
  userId?: string;
  isCurrent?: () => boolean;
  tab?: Window | null;
  inlineFeedback?: boolean;
}

export function isWhatsAppDraft(result?: { status?: string } | null) {
  return result?.status === "draft_opened" || result?.status === "draft_ready";
}

export function whatsAppText(ar: string, en: string) {
  return i18n.language?.startsWith("en") ? en : ar;
}

export function buildWhatsAppDraftUrl(phone: string, text: string) {
  if (!/^[1-9]\d{7,14}$/.test(phone) || !text.trim()) {
    throw new Error(whatsAppText("راجع رقم الهاتف ونص الرسالة.", "Check the phone number and message."));
  }
  return "https://wa.me/" + phone + "?text=" + encodeURIComponent(text);
}

function reserveTab() {
  let tab: Window | null = null;
  try {
    tab = window.open("about:blank", "_blank");
    if (!tab) return null;
    tab.opener = null;
    const doc = tab.document;
    const referrer = doc.createElement("meta");
    referrer.name = "referrer";
    referrer.content = "no-referrer";
    doc.head.appendChild(referrer);
    doc.title = "WhatsApp";
    doc.body.dir = "auto";
    doc.body.textContent = whatsAppText("جارٍ التحقق من الرسالة قبل فتح واتساب…", "Checking the message before opening WhatsApp…");
    return tab;
  } catch {
    tab?.close();
    return null;
  }
}

// Reserve the window in the click handler, before asynchronous visit and
// permission checks consume user activation. Never navigate on a failed check.
export async function withWhatsAppWindow<T>(
  expectedMode: WhatsAppMode,
  action: (intent: WhatsAppIntent) => Promise<T>,
): Promise<T> {
  const intent: WhatsAppIntent = { expectedMode, tab: expectedMode === "manual" ? reserveTab() : null };
  try {
    return await action(intent);
  } finally {
    // Only a successful handoff clears the tab reference.
    if (intent.tab && !intent.tab.closed) intent.tab.close();
  }
}

export interface ManualWhatsAppDraft {
  tenantId: string;
  userId: string;
  phone: string;
  text: string;
  url: string;
  expires: number;
}

type FallbackHandler = (draft: ManualWhatsAppDraft) => boolean;
let fallback: FallbackHandler | undefined;

export function registerWhatsAppFallback(handler: FallbackHandler) {
  fallback = handler;
  return () => { if (fallback === handler) fallback = undefined; };
}

export function handOffWhatsAppDraft(
  draft: Pick<ManualWhatsAppDraft, "phone" | "text" | "tenantId" | "userId">,
  intent: WhatsAppIntent = {},
) {
  const url = buildWhatsAppDraftUrl(draft.phone, draft.text);
  const tab = intent.tab === undefined ? (navigator.userActivation?.isActive === false ? null : reserveTab()) : intent.tab;
  if (tab) {
    if (tab.closed) throw new Error(whatsAppText("أغلقت نافذة واتساب قبل إكمال التحقق.", "The WhatsApp window was closed before verification finished."));
    try {
      const link = tab.document.createElement("a");
      link.href = url;
      link.target = "_self";
      link.rel = "noopener noreferrer";
      link.referrerPolicy = "no-referrer";
      link.click();
      intent.tab = null;
      if (!intent.inlineFeedback) toast.info(whatsAppText("راجع المسودة واضغط إرسال داخل واتساب.", "Review the draft and press Send in WhatsApp."));
      return { ok: true, status: "draft_opened" } as const;
    } catch {
      tab.close();
    }
  }
  // Popup blocking and batch actions need an explicit gesture for each chat.
  if (!fallback?.({ ...draft, url, expires: Date.now() + 120_000 })) {
    throw new Error(whatsAppText("تعذّر فتح واتساب. اسمح بالنوافذ المنبثقة وأعد المحاولة.", "Allow pop-ups and try opening WhatsApp again."));
  }
  return { ok: true, status: "draft_ready" } as const;
}
