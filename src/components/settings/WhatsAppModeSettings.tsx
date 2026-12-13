import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Cloud, ExternalLink, Loader2, MessageCircle, RefreshCw, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useAuth, type UserProfile } from "@/contexts/AuthContext";
import { useFeatures } from "@/contexts/featureContextState";
import {
  readWhatsAppModeSetting, saveWhatsAppMode, type WhatsAppMode, type WhatsAppModeSetting,
} from "@/lib/messaging/whatsappMode";

export default function WhatsAppModeSettings() {
  const { profile } = useAuth();
  if (!profile?.tenant_id || !profile.user_id || !["admin", "manager"].includes(profile.role)) return null;
  return <ModeEditor key={[profile.tenant_id, profile.user_id, profile.role].join("|")} actor={profile} />;
}

function ModeEditor({ actor }: { actor: UserProfile }) {
  const { i18n } = useTranslation();
  const en = i18n.language.startsWith("en");
  const t = (arabic: string, english: string) => en ? english : arabic;
  const { refresh } = useFeatures();
  const [setting, setSetting] = useState<WhatsAppModeSetting | null>(null);
  const [choice, setChoice] = useState<WhatsAppMode>("manual");
  const [status, setStatus] = useState<"loading" | "ready" | "saving" | "saved" | "stale" | "error">("loading");
  const [retry, setRetry] = useState(0);
  const version = useRef<symbol | null>(null);
  const saving = useRef(false);

  useEffect(() => {
    const request = Symbol();
    version.current = request;
    setStatus("loading");
    setSetting(null);
    void readWhatsAppModeSetting(actor.tenant_id).then(result => {
      if (version.current !== request) return;
      setSetting(result);
      setChoice(result.mode);
      setStatus("ready");
    }).catch(() => {
      if (version.current === request) setStatus("error");
    });
    return () => { version.current = null; };
  }, [actor.tenant_id, retry]);

  const failed = status === "error" || status === "stale";
  const changed = !!setting && setting.settings.sendMode !== choice;

  async function save() {
    if (!setting || !changed || failed || saving.current) return;
    const request = Symbol();
    version.current = request;
    const current = () => version.current === request;
    saving.current = true;
    setStatus("saving");
    try {
      const confirmed = await saveWhatsAppMode(setting, choice, actor, current);
      if (!current()) return;
      setSetting(confirmed);
      setStatus("saved");
      void refresh();
    } catch (cause) {
      if (current()) setStatus(cause instanceof Error && cause.message === "WHATSAPP_MODE_STALE" ? "stale" : "error");
    } finally {
      saving.current = false;
    }
  }

  const choices = [
    { mode: "manual", icon: ExternalLink,
      title: t("فتح واتساب والتأكيد يدويًا", "Open WhatsApp and confirm"),
      description: t("يفتح محادثة العميل بالرقم والرسالة المعبأة. راجع النص واضغط «إرسال» داخل واتساب.",
        "Open the customer's chat with the number and message filled in. Review the text and tap Send in WhatsApp.") },
    { mode: "provider", icon: Cloud,
      title: t("الإرسال المباشر عبر المزود", "Send directly via provider"),
      description: t("عند الضغط على «إرسال» يرسل النظام الرسالة عبر مزود واتساب المفعّل دون فتح المحادثة.",
        "Press Send to use the configured WhatsApp provider directly, without opening a chat.") },
  ] as const;

  return <Card className="space-y-4 border-primary/30 p-4" dir={en ? "ltr" : "rtl"}>
    <div className="space-y-1">
      <h2 className="flex items-center gap-2 font-semibold"><MessageCircle className="size-5 text-emerald-600" />
        {t("طريقة إرسال واتساب", "WhatsApp sending method")}</h2>
      <p className="text-sm text-muted-foreground">{t("يخص هذا الاختيار الرسائل التي يرسلها فريق الورشة يدويًا. تبقى التنبيهات التلقائية كما هي.",
        "Applies to messages initiated by workshop staff. Automatic notifications are unchanged.")}</p>
    </div>
    {status === "loading" && <p role="status" className="text-sm">{t("جارٍ تحميل طريقة الإرسال…", "Loading sending method…")}</p>}
    {failed && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span>{status === "stale"
        ? t("تغيّرت إعدادات واتساب. أعد تحميلها قبل المتابعة.", "WhatsApp settings changed. Reload before continuing.")
        : t("تعذّر التحقق من طريقة الإرسال. أعد تحميلها قبل المتابعة.", "Could not verify the sending method. Reload before continuing.")}</span>
      <Button type="button" variant="outline" className="min-h-11 gap-2" onClick={() => setRetry(value => value + 1)}>
        <RefreshCw className="size-4" />{t("إعادة تحميل طريقة الإرسال", "Reload sending method")}
      </Button>
    </div>}
    {setting && !failed && <>
      {!setting.enabled && <p role="status" className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
        {t("خدمة واتساب متوقفة لهذه الورشة. حفظ طريقة الإرسال لن يفعّلها.", "WhatsApp is disabled for this workshop. Saving this choice will not enable it.")}
      </p>}
      <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2" disabled={status === "saving"}>
        <legend className="sr-only">{t("اختر طريقة الإرسال", "Choose a sending method")}</legend>
        {choices.map(({ mode, icon: Icon, title, description }) =>
          <label key={mode} className={`flex min-w-0 cursor-pointer items-start gap-3 rounded-lg border p-3 focus-within:ring-2 focus-within:ring-ring ${choice === mode ? "border-primary bg-primary/5" : "hover:bg-muted/50"}`}>
            <input type="radio" name="whatsapp-mode" value={mode} checked={choice === mode} aria-label={title}
              className="mt-1 size-4 shrink-0 accent-primary" onChange={() => { setChoice(mode); setStatus("ready"); }} />
            <span className="space-y-1">
              <span className="flex items-center gap-2 font-medium"><Icon className="size-4 shrink-0" />{title}</span>
              <span className="block text-sm leading-6 text-muted-foreground">{description}</span>
            </span>
          </label>)}
      </fieldset>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="flex items-center gap-1.5 text-sm text-muted-foreground">
          {status === "saved" && <Check className="size-4 text-emerald-600" />}
          {status === "saved" ? t("تم حفظ طريقة الإرسال للورشة.", "Sending method saved for this workshop.")
            : setting.mode === "manual" ? t("الطريقة الحالية هي التأكيد داخل واتساب", "Current method is confirmation in WhatsApp")
              : t("الطريقة الحالية هي الإرسال المباشر", "Current method is direct sending")}
        </p>
        <Button type="button" className="min-h-11 w-full gap-2 sm:w-auto" disabled={!changed || status === "saving"} onClick={() => void save()}>
          {status === "saving" ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
          {status === "saving" ? t("جارٍ التحقق من الحفظ…", "Verifying save…") : t("حفظ طريقة الإرسال", "Save sending method")}
        </Button>
      </div>
    </>}
  </Card>;
}
